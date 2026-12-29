@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "NODE_EXE="
where node >nul 2>nul
if not errorlevel 1 set "NODE_EXE=node"
if not defined NODE_EXE if exist "D:\ComputerST\nodejs\node.exe" set "NODE_EXE=D:\ComputerST\nodejs\node.exe"
if not defined NODE_EXE (
  echo Node.js was not found. Install Node.js 20 or newer, or edit this script with your node.exe path.
  pause
  exit /b 1
)
echo Starting Stargate solo workbench...
"%NODE_EXE%" server.js --port 4310 --open
pause
