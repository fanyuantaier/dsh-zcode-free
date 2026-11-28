@echo off
rem zcode-free bridge hidden starter (invoked by bridge-autostart.vbs)
rem Single-instance: a stale listener on 11451 is killed before start, and the
rem log is rotated per start so a locked file cannot block startup.
setlocal
set "BRIDGE_DIR=D:\workplace\dsh-zcode-free"
cd /d "%BRIDGE_DIR%"

rem --- locate node.exe ---
set "NODE_EXE="
if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_EXE for /f "usebackq delims=" %%N in (`where node.exe 2^>nul`) do if not defined NODE_EXE set "NODE_EXE=%%N"
if not defined NODE_EXE (
  echo dsh-zcode-free: node.exe not found in the usual locations and not on PATH. 1>&2
  exit /b 2
)

rem --- drop a stale instance still holding port 11451 ---
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /r /c:":11451 .*LISTENING"') do (
  taskkill /F /PID %%P >nul 2>&1
)
timeout /t 1 /nobreak >nul 2>&1

rem --- rotate the log so a locked file cannot block startup ---
set "LOG=%BRIDGE_DIR%\bridge-autostart.log"
if exist "%LOG%" move /y "%LOG%" "%LOG%.old" >nul 2>&1

"%NODE_EXE%" "%BRIDGE_DIR%\bin\zcode-free-serve.mjs" --port 11451 >> "%LOG%" 2>&1
endlocal
