@echo off
setlocal
title Desinstalar Pantum BP5200DW Agent
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'PantumBP5200MetricsAgent' -ErrorAction SilentlyContinue;" ^
  "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*Pantum-Agent.ps1*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue };" ^
  "Get-Process PantumAgent -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue;" ^
  "Remove-Item -Path (Join-Path $env:LOCALAPPDATA 'PantumAgent') -Recurse -Force -ErrorAction SilentlyContinue;" ^
  "Write-Host 'Agente desinstalado y eliminado de Aplicaciones de arranque.'"
pause
