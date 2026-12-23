@echo off
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
"%~dp0node_modules\electron\dist\electron.exe" .
if errorlevel 1 (
  echo.
  echo [OmniGrab] START FAILED - please capture the error above.
  pause
)
