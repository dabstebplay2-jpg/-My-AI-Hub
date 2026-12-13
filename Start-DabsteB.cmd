@echo off
title DabsteB launcher
cd /d "%~dp0"
where node.exe >nul 2>&1
if errorlevel 1 goto missing
node.exe "%~dp0scripts\start-desktop.mjs"
if errorlevel 1 goto failed
exit /b 0
:missing
echo Node.js is missing. Install Node.js and reopen the launcher.
:failed
echo Startup failed. Read the error above. Press any key to close.
pause
exit /b 1
