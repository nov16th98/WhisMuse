' Mở WhisMuse KHÔNG hiện cửa sổ cmd. Double-click file này thay cho start.bat.
Option Explicit
Dim fso, sh, root
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = root
If Not fso.FileExists(root & "\start.bat") Then
  MsgBox "Không thấy start.bat cạnh file này.", 48, "WhisMuse"
  WScript.Quit 1
End If
' 0 = cửa sổ ẩn, False = không chờ (app chạy nền)
sh.Run "cmd /c """ & root & "\start.bat""", 0, False
