@echo off
setlocal
cd /d "%~dp0"

if exist "node\node.exe" (
  set "NODE_EXE=node\node.exe"
) else (
  where node >nul 2>nul
  if errorlevel 1 (
    echo [ERROR] Node.js was not found.
    echo Put portable Node.js into the "node" folder, or install Node.js 18+.
    pause
    exit /b 1
  )
  set "NODE_EXE=node"
)

if not exist "node_modules\chrome-remote-interface" (
  echo [ERROR] node_modules is missing.
  echo Run "npm install" on a machine with network access, then copy node_modules here.
  pause
  exit /b 1
)

echo Starting Autoplay console...
echo Open http://127.0.0.1:3000 after the server starts.
"%NODE_EXE%" server.js

if errorlevel 1 (
  echo.
  echo Server stopped with an error.
  pause
)
