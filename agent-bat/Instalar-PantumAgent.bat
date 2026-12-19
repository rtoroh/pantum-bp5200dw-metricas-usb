@echo off
setlocal
title Instalador Pantum BP5200DW Agent
echo ============================================================
echo   Instalando Pantum BP5200DW Agent (sin .exe, modo oculto)
echo ============================================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$self = '%~f0';" ^
  "$raw = [System.IO.File]::ReadAllText($self, [System.Text.Encoding]::UTF8);" ^
  "$marker = '#===PANTUM_PS1_START===';" ^
  "$idx = $raw.LastIndexOf($marker);" ^
  "if ($idx -lt 0) { throw 'No se encontro el bloque PowerShell embebido.' };" ^
  "$psCode = $raw.Substring($idx + $marker.Length).TrimStart();" ^
  "$dir = Join-Path $env:LOCALAPPDATA 'PantumAgent';" ^
  "New-Item -ItemType Directory -Path $dir -Force | Out-Null;" ^
  "$psPath = Join-Path $dir 'Pantum-Agent.ps1';" ^
  "$vbsPath = Join-Path $dir 'launch-hidden.vbs';" ^
  "[System.IO.File]::WriteAllText($psPath, $psCode, [System.Text.Encoding]::UTF8);" ^
  "$vbs = 'Set sh = CreateObject(\"WScript.Shell\")' + [Environment]::NewLine + 'sh.Run \"powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"\"' + $psPath + '\"\"\", 0, False';" ^
  "[System.IO.File]::WriteAllText($vbsPath, $vbs, [System.Text.Encoding]::ASCII);" ^
  "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*Pantum-Agent.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue };" ^
  "Get-Process PantumAgent -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue;" ^
  "$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run';" ^
  "$cmd = 'wscript.exe \"' + $vbsPath + '\"';" ^
  "Set-ItemProperty -Path $runKey -Name 'PantumBP5200MetricsAgent' -Value $cmd;" ^
  "Start-Process -FilePath 'wscript.exe' -ArgumentList ('\"' + $vbsPath + '\"');" ^
  "Write-Host 'Instalado correctamente en:' $dir;" ^
  "Write-Host 'Registrado en Aplicaciones de arranque: PantumBP5200MetricsAgent';" ^
  "Write-Host 'El agente ya esta corriendo en segundo plano.'"

if %ERRORLEVEL% NEQ 0 (
    echo.
    echo [ERROR] Ocurrio un problema durante la instalacion.
) else (
    echo.
    echo Listo! Ya puedes cerrar esta ventana.
)
echo.
pause
exit /b %ERRORLEVEL%

#===PANTUM_PS1_START===
#Requires -Version 5.1
[CmdletBinding()]
param(
    [string]$ServerUrl = 'wss://umkt75n6060z2tku210s9r4q.sirdseaflower.com/ws/agent',
    [string]$Token     = 'bgLqOo9bjk0YlxfTg1KfN10lmjVJqLz9',
    [string]$Device    = 'AUTO',
    [string]$DriverDir = 'C:\Windows\System32\systemmonitor\bp5200',
    [uint32]$TimeoutMs = 3000,
    [int]$Retries      = 2,
    [switch]$NoTray
)

$ErrorActionPreference = 'Stop'
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12

$agentId = $env:COMPUTERNAME
$logFile = Join-Path $env:TEMP 'pantum_agent.log'

function Write-AgentLog {
    param([string]$Message)
    try {
        $ts = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
        Add-Content -LiteralPath $logFile -Value "[$ts] $Message" -Encoding UTF8
    } catch {}
}

function Detect-PantumUsbPort {
    param([string]$Configured)
    if (-not [string]::IsNullOrWhiteSpace($Configured) -and $Configured -ine 'AUTO') {
        return $Configured
    }
    try {
        $regPath = 'HKLM:\SYSTEM\CurrentControlSet\Control\Print\Printers'
        if (Test-Path $regPath) {
            foreach ($k in (Get-ChildItem $regPath -ErrorAction SilentlyContinue)) {
                $props = Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue
                $name = $k.PSChildName
                $drv  = [string]$props.'Printer Driver'
                $port = ([string]$props.Port).Trim()
                $isPantum = ($name -match 'Pantum|BP5200') -or ($drv -match 'Pantum|BP5200')
                if ($isPantum -and $port -match '^USB') {
                    Write-AgentLog "Puerto Pantum autodetectado: $port ($name)"
                    return $port
                }
            }
        }
    } catch {
        Write-AgentLog "Error autodetectando puerto USB: $($_.Exception.Message)"
    }
    return 'USB001'
}

# Evitar instancias duplicadas
$mutexName = 'Global\PantumBP5200MetricsAgent_' + ($agentId -replace '[^a-zA-Z0-9_-]', '_')
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, $mutexName, [ref]$createdNew)
if (-not $createdNew) {
    exit 0
}

if (-not ('PantumNativeClient' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PantumNativeClient
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadLibraryExW(string lpFileName, IntPtr hFile, uint dwFlags);

    [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true)]
    private static extern IntPtr GetProcAddress(IntPtr hModule, string lpProcName);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool FreeLibrary(IntPtr hModule);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    private struct UsbDeviceName
    {
        public int Size;
        [MarshalAs(UnmanagedType.U1)] public bool Monopolize;
        public int Timeout;
        public int Type;
        public uint LocationID;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct InfoPkt
    {
        public int iSize;
        public IntPtr pData;
    }

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int FilterGetStatusInfo(
        ref UsbDeviceName dev, int statusType, int checkSize, int parseFormat,
        uint timeout, ref InfoPkt pkt, int structSize);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int LoadCfg(
        [MarshalAs(UnmanagedType.LPStr)] string cfgPath,
        [MarshalAs(UnmanagedType.LPStr)] string modulePath);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int SetLog(
        [MarshalAs(UnmanagedType.LPStr)] string path, uint a2, int a3);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void FreePtr(IntPtr p);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate IntPtr GetErrorStr(int errorCode);

    private static string FormatError(GetErrorStr getErrorStr, int code)
    {
        if (getErrorStr != null)
        {
            try
            {
                IntPtr ptr = getErrorStr(code);
                if (ptr != IntPtr.Zero)
                {
                    string desc = Marshal.PtrToStringAnsi(ptr);
                    if (!string.IsNullOrEmpty(desc)) return code + " (" + desc + ")";
                }
            }
            catch { }
        }
        return code.ToString();
    }

    private static string ExecuteSingle(
        FilterGetStatusInfo query, FreePtr freePtr, GetErrorStr getErrorStr,
        string deviceName, int statusType, uint timeoutMs, int maxRetries)
    {
        int attempt = 0;
        while (true)
        {
            var dev = new UsbDeviceName();
            dev.Size = Marshal.SizeOf(typeof(UsbDeviceName));
            dev.Name = deviceName;

            var pkt = new InfoPkt();
            int ret = query(ref dev, statusType, 0, 1, timeoutMs, ref pkt, dev.Size);
            if (ret == 0)
            {
                try
                {
                    if (pkt.pData == IntPtr.Zero || pkt.iSize <= 0) return "";
                    byte[] buf = new byte[pkt.iSize];
                    Marshal.Copy(pkt.pData, buf, 0, pkt.iSize);
                    return Encoding.UTF8.GetString(buf).TrimEnd('\0');
                }
                finally
                {
                    if (freePtr != null && pkt.pData != IntPtr.Zero) freePtr(pkt.pData);
                }
            }

            if ((ret == 23 || ret == 33) && attempt < maxRetries)
            {
                attempt++;
                Thread.Sleep(250);
                continue;
            }

            throw new Exception(
                "TL_USB_Filter_GetStatusInfo devolvio " + FormatError(getErrorStr, ret) +
                " (statusType=" + statusType + ", intentos=" + (attempt + 1) + ")");
        }
    }

    public static string[] QueryBoth(string driverDir, string deviceName, uint timeoutMs, int maxRetries)
    {
        string libPath = Path.Combine(driverDir, "libptcom.dll");
        if (!File.Exists(libPath))
            throw new FileNotFoundException("No se encontro libptcom.dll en " + driverDir);

        IntPtr h = LoadLibraryExW(libPath, IntPtr.Zero, 0x8);
        if (h == IntPtr.Zero)
            throw new Exception("LoadLibraryEx fallo, error Win32 " + Marshal.GetLastWin32Error());

        try
        {
            IntPtr pe = GetProcAddress(h, "PTCOM_GetErrorStr");
            GetErrorStr getErrorStr = pe == IntPtr.Zero
                ? null
                : (GetErrorStr)Marshal.GetDelegateForFunctionPointer(pe, typeof(GetErrorStr));

            IntPtr ps = GetProcAddress(h, "TL_SetLogFile");
            if (ps != IntPtr.Zero)
            {
                var setLog = (SetLog)Marshal.GetDelegateForFunctionPointer(ps, typeof(SetLog));
                setLog(Path.Combine(Path.GetTempPath(), "pantum_bp5200_metrics.log"), 1, 1);
            }

            IntPtr pc = GetProcAddress(h, "TL_LoadProductCfgFile");
            if (pc == IntPtr.Zero) throw new Exception("No se encontro TL_LoadProductCfgFile");
            var loadCfg = (LoadCfg)Marshal.GetDelegateForFunctionPointer(pc, typeof(LoadCfg));
            int cfgRet = loadCfg(
                Path.Combine(driverDir, "product.cfg"),
                Path.Combine(driverDir, "product_modules"));
            if (cfgRet != 0) throw new Exception("TL_LoadProductCfgFile devolvio " + FormatError(getErrorStr, cfgRet));

            IntPtr p = GetProcAddress(h, "TL_USB_Filter_GetStatusInfo");
            if (p == IntPtr.Zero) throw new Exception("No se encontro TL_USB_Filter_GetStatusInfo");
            var query = (FilterGetStatusInfo)Marshal.GetDelegateForFunctionPointer(p, typeof(FilterGetStatusInfo));

            IntPtr pf = GetProcAddress(h, "PTCOM_Free");
            FreePtr freePtr = pf == IntPtr.Zero
                ? null
                : (FreePtr)Marshal.GetDelegateForFunctionPointer(pf, typeof(FreePtr));

            string rawDynamic = ExecuteSingle(query, freePtr, getErrorStr, deviceName, 1, timeoutMs, maxRetries);
            string rawStatic  = ExecuteSingle(query, freePtr, getErrorStr, deviceName, 0, timeoutMs, maxRetries);
            return new[] { rawDynamic, rawStatic };
        }
        finally
        {
            FreeLibrary(h);
        }
    }
}
'@
}

$script:StopRequested = $false
$trayIcon = $null

if (-not $NoTray) {
    try {
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing

        $trayIcon = New-Object System.Windows.Forms.NotifyIcon
        $trayIcon.Icon = [System.Drawing.SystemIcons]::Application
        $trayIcon.Text = "Pantum Agent ($agentId)"
        $trayIcon.Visible = $true

        $menu = New-Object System.Windows.Forms.ContextMenuStrip
        $itemInfo = $menu.Items.Add("Equipo: $agentId")
        $itemInfo.Enabled = $false
        [void]$menu.Items.Add("-")
        $itemExit = $menu.Items.Add("Detener agente")
        $itemExit.Add_Click({ $script:StopRequested = $true })
        $trayIcon.ContextMenuStrip = $menu
    } catch {
        $trayIcon = $null
    }
}

function Pump-TrayEvents {
    if ($trayIcon) {
        try { [System.Windows.Forms.Application]::DoEvents() } catch {}
    }
}

function Send-WsJson {
    param([System.Net.WebSockets.ClientWebSocket]$Socket, [object]$Payload)
    $json = $Payload | ConvertTo-Json -Depth 8 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    $seg = New-Object System.ArraySegment[byte]($bytes, 0, $bytes.Length)
    $cts = New-Object System.Threading.CancellationTokenSource(10000)
    try {
        $Socket.SendAsync($seg, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, $cts.Token).GetAwaiter().GetResult()
    } finally {
        $cts.Dispose()
    }
}

Write-AgentLog "Agente PS1 iniciado. ID=$agentId Device=$Device Server=$ServerUrl"

try {
    while (-not $script:StopRequested) {
        $ws = $null
        try {
            $ub = New-Object System.UriBuilder($ServerUrl)
            if (-not [string]::IsNullOrWhiteSpace($Token)) {
                $q = "token=" + [System.Uri]::EscapeDataString($Token)
                $ub.Query = if ([string]::IsNullOrWhiteSpace($ub.Query)) { $q } else { $ub.Query.TrimStart('?') + "&" + $q }
            }

            $ws = New-Object System.Net.WebSockets.ClientWebSocket
            $ws.Options.KeepAliveInterval = [TimeSpan]::FromSeconds(25)

            $cCts = New-Object System.Threading.CancellationTokenSource(15000)
            try {
                $ws.ConnectAsync($ub.Uri, $cCts.Token).GetAwaiter().GetResult()
            } finally {
                $cCts.Dispose()
            }

            $resolvedPort = Detect-PantumUsbPort -Configured $Device
            Write-AgentLog "Conectado al servidor. Puerto=$resolvedPort"

            Send-WsJson -Socket $ws -Payload @{
                type     = 'register'
                agentId  = $agentId
                hostname = $env:COMPUTERNAME
                user     = $env:USERNAME
                device   = $resolvedPort
            }

            $lastHeartbeat = Get-Date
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
                        if (((Get-Date) - $lastHeartbeat).TotalSeconds -ge 25) {
                            $lastHeartbeat = Get-Date
                            try { Send-WsJson -Socket $ws -Payload @{ type = 'heartbeat' } } catch {}
                        }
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

                $msg = $null
                try { $msg = $text | ConvertFrom-Json } catch { continue }
                if ($null -eq $msg -or $msg.type -ne 'scan') { continue }

                $reqId = [string]$msg.requestId
                $currentPort = Detect-PantumUsbPort -Configured $Device
                Write-AgentLog "Recibido scan (requestId=$reqId, port=$currentPort)"

                $reply = @{
                    type      = 'scan_result'
                    requestId = $reqId
                    device    = $currentPort
                }

                try {
                    $pair = [PantumNativeClient]::QueryBoth($DriverDir, $currentPort, $TimeoutMs, $Retries)
                    if ([string]::IsNullOrWhiteSpace($pair[0]) -or [string]::IsNullOrWhiteSpace($pair[1])) {
                        throw "La impresora no devolvio datos (revise que este encendida y en $currentPort)."
                    }
                    $reply.ok = $true
                    $reply.metrics = @{
                        dynamic = ($pair[0] | ConvertFrom-Json)
                        static  = ($pair[1] | ConvertFrom-Json)
                    }
                } catch {
                    $reply.ok = $false
                    $reply.error = $_.Exception.Message
                    Write-AgentLog "Error en scan: $($_.Exception.Message)"
                }

                Send-WsJson -Socket $ws -Payload $reply
            }
        } catch {
            Write-AgentLog "Conexion interrumpida: $($_.Exception.Message)"
        } finally {
            if ($ws) { try { $ws.Dispose() } catch {} }
        }

        if (-not $script:StopRequested) {
            $waitUntil = (Get-Date).AddSeconds(5)
            while (-not $script:StopRequested -and (Get-Date) -lt $waitUntil) {
                Pump-TrayEvents
                Start-Sleep -Milliseconds 200
            }
        }
    }
} finally {
    Write-AgentLog "Agente detenido."
    if ($trayIcon) {
        try { $trayIcon.Visible = $false; $trayIcon.Dispose() } catch {}
    }
    try { $mutex.ReleaseMutex() } catch {}
    $mutex.Dispose()
}
