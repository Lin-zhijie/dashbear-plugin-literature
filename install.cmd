@echo off
setlocal
pushd "%~dp0" || exit /b 1
node scripts\setup.mjs %*
set "result=%errorlevel%"
popd
if not "%result%"=="0" (
  echo Setup failed. Check Node.js 24 and npm, then retry.
  pause
  exit /b %result%
)
echo DashBear Literature installed. Double-click start.cmd to open.
