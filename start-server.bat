@echo off
title MediaGrab & Transcribe Server
cd /d "%~dp0server"

if not exist "node_modules" (
  echo [MediaGrab] Instalando dependencias do servidor...
  call npm install --omit=optional
  if errorlevel 1 (
    echo [ERRO] Falha ao instalar dependencias. Verifique se o Node.js esta instalado.
    pause
    exit /b 1
  )
)

echo [MediaGrab] Iniciando servidor local em http://127.0.0.1:8765 ...
node src\index.js
pause
