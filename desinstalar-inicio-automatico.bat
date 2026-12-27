@echo off
title Remover Inicio Automatico - MediaGrab
set "STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "SHORTCUT=%STARTUP_DIR%\MediaGrabServer.lnk"

if exist "%SHORTCUT%" (
  del /f /q "%SHORTCUT%"
  echo [MediaGrab] Inicio automatico removido com sucesso.
) else (
  echo [MediaGrab] Atalho de inicio automatico nao estava instalado.
)

echo [MediaGrab] Encerrando servidor em segundo plano (se estiver rodando)...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*src\index.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"

echo.
echo Concluido!
pause
