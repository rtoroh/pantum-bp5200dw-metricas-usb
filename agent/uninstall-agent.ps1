#Requires -Version 5.1
<#
.SYNOPSIS
    Detiene y elimina la Tarea Programada del agente de Pantum BP5200DW.
#>
[CmdletBinding()]
param(
    [string]$TaskName = 'PantumBP5200MetricsAgent'
)

$ErrorActionPreference = 'SilentlyContinue'

Stop-ScheduledTask -TaskName $TaskName
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false

# Detener cualquier instancia en ejecucion de Pantum-Agent.ps1
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
    Where-Object { $_.CommandLine -like '*Pantum-Agent.ps1*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }

Write-Host "Agente desinstalado y detenido ($TaskName)."
