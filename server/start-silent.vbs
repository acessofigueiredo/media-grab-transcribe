' Inicia o servidor MediaGrab silenciosamente (sem janela de terminal)
Option Explicit
Dim fso, shell, scriptDir, serverDir, nodeCmd, i, http

Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
serverDir = scriptDir

' Aguarda ate 60 segundos caso a unidade G:\ (Google Drive) ainda esteja montando no boot
For i = 1 To 30
  If fso.FileExists(serverDir & "\src\index.js") Then Exit For
  WScript.Sleep 2000
Next

If Not fso.FileExists(serverDir & "\src\index.js") Then
  WScript.Quit 1
End If

' Verifica se o servidor ja esta rodando na porta 8765 para evitar duplicatas
On Error Resume Next
Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
http.setTimeouts 500, 500, 500, 500
http.Open "GET", "http://127.0.0.1:8765/api/health", False
http.Send
If Err.Number = 0 And http.Status = 200 Then
  WScript.Quit 0
End If
On Error GoTo 0

' Inicia o servidor em segundo plano (0 = janela oculta)
shell.CurrentDirectory = serverDir
nodeCmd = "cmd /c node src\index.js >> ""%TEMP%\mediagrab-server.log"" 2>&1"
shell.Run nodeCmd, 0, False
