#Requires -Version 5.1
<#
.SYNOPSIS
    Agente en segundo plano para Windows que escucha comandos "scan" del servidor
    y devuelve las metricas reales de la impresora Pantum BP5200DW por USB.
.DESCRIPTION
    Se conecta mediante WebSocket saliente al servidor central, se reconecta
    automaticamente ante cortes de red y opcionalmente muestra un icono silencioso
    en la bandeja del sistema (sin avisos ni ventanas emergentes).
#>
[CmdletBinding()]
param(
    [string]$ConfigPath = (Join-Path $PSScriptRoot 'config.json'),
    [string]$ServerUrl,
    [string]$Token,
    [string]$Device,
    [string]$DriverDir,
    [switch]$NoTray
)

$ErrorActionPreference = 'Stop'

# Cargar configuracion desde JSON si existe
$cfg = [pscustomobject]@{
    serverUrl        = 'ws://localhost:3000/ws/agent'
    token            = ''
    agentId          = $env:COMPUTERNAME
    device           = 'USB001'
    driverDir        = 'C:\Windows\System32\systemmonitor\bp5200'
    showTrayIcon     = $true
    reconnectSeconds = 5
}

if (Test-Path -LiteralPath $ConfigPath) {
    $fileCfg = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
    if ($fileCfg.serverUrl)        { $cfg.serverUrl = [string]$fileCfg.serverUrl }
    if ($null -ne $fileCfg.token)  { $cfg.token = [string]$fileCfg.token }
    if ($fileCfg.agentId)          { $cfg.agentId = [string]$fileCfg.agentId }
    if ($fileCfg.device)           { $cfg.device = [string]$fileCfg.device }
    if ($fileCfg.driverDir)        { $cfg.driverDir = [string]$fileCfg.driverDir }
    if ($null -ne $fileCfg.showTrayIcon) { $cfg.showTrayIcon = [bool]$fileCfg.showTrayIcon }
    if ($fileCfg.reconnectSeconds) { $cfg.reconnectSeconds = [int]$fileCfg.reconnectSeconds }
}

if ($ServerUrl) { $cfg.serverUrl = $ServerUrl }
if ($Token)     { $cfg.token = $Token }
if ($Device)    { $cfg.device = $Device }
if ($DriverDir) { $cfg.driverDir = $DriverDir }
if ($NoTray)    { $cfg.showTrayIcon = $false }
if ([string]::IsNullOrWhiteSpace($cfg.agentId)) { $cfg.agentId = $env:COMPUTERNAME }

$metricsScript = Join-Path (Split-Path $PSScriptRoot -Parent) 'scripts\Pantum-BP5200-Metricas.ps1'
$logFile = Join-Path $env:TEMP 'pantum_agent.log'

function Write-AgentLog {
    param([string]$Message)
    try {
        $ts = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
        Add-Content -LiteralPath $logFile -Value "[$ts] $Message" -Encoding UTF8
    } catch {}
}

# Evitar instancias duplicadas del agente en la misma sesion
$mutexName = 'Global\PantumBP5200MetricsAgent_' + ($cfg.agentId -replace '[^a-zA-Z0-9_-]', '_')
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, $mutexName, [ref]$createdNew)
if (-not $createdNew) {
    Write-AgentLog "Otra instancia ya esta en ejecucion. Saliendo."
    exit 0
}

# Estado compartido para salida limpia
$script:StopRequested = $false
$trayIcon = $null

if ($cfg.showTrayIcon) {
    try {
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing

        $trayIcon = New-Object System.Windows.Forms.NotifyIcon
        $trayIcon.Icon = [System.Drawing.SystemIcons]::Application
        $trayIcon.Text = "Pantum Agent ($($cfg.agentId))"
        $trayIcon.Visible = $true

        $menu = New-Object System.Windows.Forms.ContextMenuStrip
        $itemInfo = $menu.Items.Add("Equipo: $($cfg.agentId) ($($cfg.device))")
        $itemInfo.Enabled = $false
        [void]$menu.Items.Add("-")
        $itemExit = $menu.Items.Add("Detener agente")
        $itemExit.Add_Click({
            $script:StopRequested = $true
        })
        $trayIcon.ContextMenuStrip = $menu
    } catch {
        Write-AgentLog "No se pudo iniciar el icono de bandeja (continuando en modo oculto): $($_.Exception.Message)"
        $trayIcon = $null
    }
}

function Pump-TrayEvents {
    if ($trayIcon) {
        try { [System.Windows.Forms.Application]::DoEvents() } catch {}
    }
}

function Send-WsJson {
    param(
        [System.Net.WebSockets.ClientWebSocket]$Socket,
        [object]$Payload
    )
    $json = $Payload | ConvertTo-Json -Depth 8 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    $segment = New-Object System.ArraySegment[byte]($bytes, 0, $bytes.Length)
    $cts = New-Object System.Threading.CancellationTokenSource(10000)
    try {
        $Socket.SendAsync($segment, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, $cts.Token).GetAwaiter().GetResult()
    } finally {
        $cts.Dispose()
    }
}

function Invoke-PrinterScan {
    if (-not (Test-Path -LiteralPath $metricsScript)) {
        return [pscustomobject]@{ ok = $false; error = "No se encontro el script de metricas: $metricsScript" }
    }
    try {
        $rawJson = & $metricsScript -Device $cfg.device -DriverDir $cfg.driverDir -Json
        $parsed = ($rawJson -join "`n") | ConvertFrom-Json
        return [pscustomobject]@{ ok = $true; metrics = $parsed }
    } catch {
        return [pscustomobject]@{ ok = $false; error = $_.Exception.Message }
    }
}

Write-AgentLog "Iniciando agente. ID=$($cfg.agentId) Device=$($cfg.device) Server=$($cfg.serverUrl)"

try {
    while (-not $script:StopRequested) {
        $ws = $null
        try {
            $uriBuilder = New-Object System.UriBuilder($cfg.serverUrl)
            if (-not [string]::IsNullOrWhiteSpace($cfg.token)) {
                $q = "token=" + [System.Uri]::EscapeDataString($cfg.token)
                if ([string]::IsNullOrWhiteSpace($uriBuilder.Query)) {
                    $uriBuilder.Query = $q
                } else {
                    $uriBuilder.Query = $uriBuilder.Query.TrimStart('?') + "&" + $q
                }
            }

            $ws = New-Object System.Net.WebSockets.ClientWebSocket
            $ws.Options.KeepAliveInterval = [TimeSpan]::FromSeconds(25)

            $connectCts = New-Object System.Threading.CancellationTokenSource(15000)
            try {
                $ws.ConnectAsync($uriBuilder.Uri, $connectCts.Token).GetAwaiter().GetResult()
            } finally {
                $connectCts.Dispose()
            }

            Write-AgentLog "Conectado al servidor."

            Send-WsJson -Socket $ws -Payload @{
                type     = 'register'
                agentId  = $cfg.agentId
                hostname = $env:COMPUTERNAME
                user     = $env:USERNAME
                device   = $cfg.device
            }

            $buffer = New-Object byte[] 8192
            while (-not $script:StopRequested -and $ws.State -eq [System.Net.WebSockets.WebSocketState]::Open) {
                $ms = New-Object System.IO.MemoryStream
                $closed = $false
                do {
                    $seg = New-Object System.ArraySegment[byte]($buffer, 0, $buffer.Length)
                    $recvTask = $ws.ReceiveAsync($seg, [System.Threading.CancellationToken]::None)
                    while (-not $recvTask.IsCompleted) {
                        Pump-TrayEvents
                        if ($script:StopRequested) { break }
                        Start-Sleep -Milliseconds 100
                    }
                    if ($script:StopRequested) { break }
                    $res = $recvTask.GetAwaiter().GetResult()
                    if ($res.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) {
                        $closed = $true
                        break
                    }
                    $ms.Write($buffer, 0, $res.Count)
                } while (-not $res.EndOfMessage)

                if ($script:StopRequested -or $closed) {
                    $ms.Dispose()
                    break
                }

                $text = [System.Text.Encoding]::UTF8.GetString($ms.ToArray())
                $ms.Dispose()

                if ([string]::IsNullOrWhiteSpace($text)) { continue }

                try {
                    $msg = $text | ConvertFrom-Json
                } catch {
                    continue
                }

                if ($msg.type -eq 'scan') {
                    Write-AgentLog "Recibido comando scan (requestId=$($msg.requestId))."
                    $scanResult = Invoke-PrinterScan
                    $reply = @{
                        type      = 'scan_result'
                        requestId = $msg.requestId
                        ok        = $scanResult.ok
                    }
                    if ($scanResult.ok) {
                        $reply.metrics = $scanResult.metrics
                    } else {
                        $reply.error = $scanResult.error
                    }
                    Send-WsJson -Socket $ws -Payload $reply
                    Write-AgentLog "Resultado scan enviado (ok=$($scanResult.ok))."
                }
            }
        } catch {
            Write-AgentLog "Conexion interrumpida: $($_.Exception.Message)"
        } finally {
            if ($ws) {
                try { $ws.Dispose() } catch {}
            }
        }

        if (-not $script:StopRequested) {
            $waitUntil = (Get-Date).AddSeconds($cfg.reconnectSeconds)
            while (-not $script:StopRequested -and (Get-Date) -lt $waitUntil) {
                Pump-TrayEvents
                Start-Sleep -Milliseconds 200
            }
        }
    }
} finally {
    Write-AgentLog "Agente detenido."
    if ($trayIcon) {
        try {
            $trayIcon.Visible = $false
            $trayIcon.Dispose()
        } catch {}
    }
    try { $mutex.ReleaseMutex() } catch {}
    $mutex.Dispose()
}
