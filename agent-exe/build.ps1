#Requires -Version 5.1
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
    throw "No se encontro csc.exe en $csc"
}

$src = Join-Path $PSScriptRoot 'PantumAgent.cs'
$out = Join-Path $PSScriptRoot 'PantumAgent.exe'

& $csc `
    /nologo `
    /target:winexe `
    /platform:x64 `
    /optimize+ `
    /out:$out `
    /r:System.dll `
    /r:System.Core.dll `
    /r:System.Drawing.dll `
    /r:System.Windows.Forms.dll `
    /r:System.Web.Extensions.dll `
    $src

if ($LASTEXITCODE -ne 0) {
    throw "Fallo la compilacion de PantumAgent.exe"
}

Write-Host "Compilado correctamente: $out"
