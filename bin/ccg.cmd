@echo off
setlocal
set "NODE_EXE=node"
where node >nul 2>nul
if errorlevel 1 set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
"%NODE_EXE%" "%~dp0..\cli.mjs" %*
