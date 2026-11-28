' zcode-free bridge (:11451) hidden autostart launcher.
' Invoked by HKCU Run entry "ZCodeFreeBridge".
' Real work happens in bridge-autostart.cmd: it locates node.exe, kills a
' stale instance on port 11451, rotates the log and appends node output.
' NOTE: keep this file ASCII-only - ANSI codepage (GBK) parses VBS on this box.
Set sh = CreateObject("WScript.Shell")
sh.Run """D:\workplace\dsh-zcode-free\bridge-autostart.cmd""", 0, False
