@echo off
title Instalar Inicio Automatico - MediaGrab
set "PROJECT_DIR=%~dp0"
set "VBS_PATH=%PROJECT_DIR%server\start-silent.vbs"
set "STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "SHORTCUT=%STARTUP_DIR%\MediaGrabServer.lnk"

echo [MediaGrab] Configurando inicio automatico no Windows (sem janela preta)...

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ws = New-Object -ComObject WScript.Shell; " ^
  "$s = $ws.CreateShortcut('%SHORTCUT%'); " ^
  "$s.TargetPath = 'wscript.exe'; " ^
  "$s.Arguments = '\"%VBS_PATH%\"'; " ^
  "$s.WorkingDirectory = '%PROJECT_DIR%server'; " ^
  "$s.Description = 'Servidor local MediaGrab & Transcribe (segundo plano)'; " ^
  "$s.Save()"

if errorlevel 1 (
  echo [ERRO] Nao foi possivel criar o atalho de inicializacao.
  pause
  exit /b 1
)

echo [MediaGrab] Iniciando servidor em segundo plano agora...
start "" wscript.exe "%VBS_PATH%"

echo.
echo ============================================================
echo  Pronto! O servidor MediaGrab agora inicia automaticamente
echo  com o Windows em segundo plano (sem janela de terminal).
echo  Log de execucao: %TEMP%\mediagrab-server.log
echo ============================================================
echo.
pause
