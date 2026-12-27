$ErrorActionPreference = 'Stop'
$ServerDir = Join-Path $PSScriptRoot 'server'
Set-Location $ServerDir

if (-not (Test-Path 'node_modules')) {
  Write-Host '[MediaGrab] Instalando dependencias do servidor...' -ForegroundColor Cyan
  npm.cmd install --omit=optional
}

Write-Host '[MediaGrab] Iniciando servidor local em http://127.0.0.1:8765 ...' -ForegroundColor Green
node src/index.js
