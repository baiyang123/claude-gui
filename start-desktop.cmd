@echo off
setlocal
set NODE="C:\Users\baiyang\AppData\Local\Programs\nodejs\node.exe"
if not exist %NODE% set NODE=node

cd /d "%~dp0"
start "claude-gui" /min %NODE% server.mjs
timeout /t 2 >nul

set EDGE="C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if exist %EDGE% (
  start "" %EDGE% --app=http://127.0.0.1:7788 --window-size=1440,920 --user-data-dir="%LOCALAPPDATA%\claude-gui\edge-profile"
) else (
  start "" http://127.0.0.1:7788
)
