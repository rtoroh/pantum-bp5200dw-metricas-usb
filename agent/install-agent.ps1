#Requires -Version 5.1
<#
.SYNOPSIS
    Instala el agente de Pantum BP5200DW como Tarea Programada de Windows
    en segundo plano (sin ventanas ni avisos) y lo inicia de inmediato.
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\agent\install-agent.ps1 -ServerUrl "wss://impresoras.tudominio.com/ws/agent" -Token "mi-token-secreto"
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$ServerUrl,
    [string]$Token = '',
    [string]$Device = 'USB001',
    [string]$DriverDir = 'C:\Windows\System32\systemmonitor\bp5200',
    [bool]$ShowTrayIcon = $true,
    [string]$TaskName = 'PantumBP5200MetricsAgent'
)

$ErrorActionPreference = 'Stop'

$agentScript = Join-Path $PSScriptRoot 'Pantum-Agent.ps1'
$configPath  = Join-Path $PSScriptRoot 'config.json'

if (-not (Test-Path -LiteralPath $agentScript)) {
    throw "No se encontro $agentScript"
}

$cfg = [ordered]@{
    serverUrl        = $ServerUrl
    token            = $Token
    agentId          = $env:COMPUTERNAME
    device           = $Device
    driverDir        = $DriverDir
    showTrayIcon     = $ShowTrayIcon
    reconnectSeconds = 5
}

$cfg | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $configPath -Encoding UTF8

$argList = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$agentScript`" -ConfigPath `"$configPath`""
$action  = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argList
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $action `
    -Trigger $trigger `
    -Settings $settings `
    -Description 'Agente en segundo plano para consultar metricas USB de Pantum BP5200DW' `
    -Force | Out-Null

Start-ScheduledTask -TaskName $TaskName

Write-Host "Agente instalado e iniciado correctamente."
Write-Host "  Tarea programada : $TaskName"
Write-Host "  Configuracion    : $configPath"
Write-Host "  Servidor         : $ServerUrl"
Write-Host "  Puerto USB       : $Device"
