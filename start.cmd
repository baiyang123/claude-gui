@echo off
setlocal
set NODE="C:\Users\baiyang\AppData\Local\Programs\nodejs\node.exe"
if not exist %NODE% set NODE=node

cd /d "%~dp0"
echo Starting claude-gui on http://127.0.0.1:7788 ...
start "" http://127.0.0.1:7788
%NODE% server.mjs
pause
