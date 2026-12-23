@echo off
rem crft Play on made-up data (two months of a DEMO Lounge). It never opens your own data.
title crft Play demo
cd /d "%~dp0"
set "KUR_DATA=%APPDATA%\PlayStation Cyber\demo-data"
if not exist "node_modules\electron\dist\electron.exe" (
  echo Installing first-time files, please wait...
  call npm install
)
if not exist "%KUR_DATA%\play.db" (
  echo Making two months of demo data. This takes a minute or two, please wait...
  set ELECTRON_RUN_AS_NODE=1
  "node_modules\electron\dist\electron.exe" "tests\demo-data.js"
  if errorlevel 1 pause
)
if not exist "%KUR_DATA%\play.db" exit /b 1
set ELECTRON_RUN_AS_NODE=
start "" "node_modules\electron\dist\electron.exe" .
