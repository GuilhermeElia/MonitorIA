' Abre o widget flutuante dos chats do Claude Code sem janela de console.
' Com o MonitorClaude.exe compilado (exe\build.ps1), abre por ele: icone do claudezinho na barra de tarefas.
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
If fso.FileExists(dir & "\MonitorClaude.exe") Then
  CreateObject("WScript.Shell").Run """" & dir & "\MonitorClaude.exe""", 1, False
Else
  CreateObject("WScript.Shell").Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File """ & dir & "\widget.ps1""", 0, False
End If
