@echo off
setlocal enableextensions
cd /d "%~dp0"
title Song Snitch

set "PORT=5178"
set "URL=http://127.0.0.1:%PORT%"
set "TOTAL=3"

echo ============================================================
echo   Song Snitch
echo ============================================================
echo.

rem ------------------------------------------------------------
rem  Step 1: Node.js must be present (>= 22.12)
rem ------------------------------------------------------------
echo Step 1 of %TOTAL%: Checking Node.js...
where node >nul 2>&1
if errorlevel 1 (
    echo.
    echo Node.js was not found on PATH. Install Node 22.12 or newer from https://nodejs.org
    echo then run this file again.
    pause
    exit /b 1
)
rem  22.12 is "engines" in package.json.
call node -e "const [a,b]=process.versions.node.split('.'); if (a*1000+ +b<22012) process.exit(1); console.log('[ok] Using Node '+process.version)"
if errorlevel 1 (
    echo.
    echo This Node.js is too old. Install Node 22.12 or newer from https://nodejs.org
    echo then run this file again.
    pause
    exit /b 1
)
echo.

rem ------------------------------------------------------------
rem  Step 2: install dependencies (first run, after a failed install, or new package files)
rem ------------------------------------------------------------
echo Step 2 of %TOTAL%: Getting the app's building blocks ready...
rem  npm writes node_modules\.package-lock.json after each successful install, and only then.
call node -e "const t=(f)=>require('fs').statSync(f,{throwIfNoEntry:false})?.mtimeMs; process.exit(t('node_modules/.package-lock.json')>=Math.max(t('package.json'),t('package-lock.json'))?0:1)"
if errorlevel 1 (
    call npm install
    if errorlevel 1 goto :fail
)
echo.

rem ------------------------------------------------------------
rem  Step 3: single instance check, build, serve
rem ------------------------------------------------------------
echo Step 3 of %TOTAL%: Starting Song Snitch...
powershell -NoProfile -Command "try{ if((Invoke-WebRequest -UseBasicParsing '%URL%/api/health' -TimeoutSec 2).StatusCode -eq 200){exit 0} }catch{}; exit 1"
if not errorlevel 1 (
    echo Song Snitch is already running - opening the host screen.
    start "" "%URL%/host"
    exit /b 0
)

rem  node runs both tools itself: npm's .cmd files in node_modules\.bin break when the folder path has an "&".
call node node_modules\vite\bin\vite.js build
if errorlevel 1 goto :fail

echo.
echo Phones join over your home WiFi. If this is the first time this app has
echo reached the network, Windows Firewall will ask to allow it - choose
echo "Private networks" (never Public) and click Allow, or phones won't connect.
echo.

set "OPEN_BROWSER=1"
set "BIND_LAN=1"
call node --import tsx server\index.ts

exit /b 0

:fail
echo.
echo Setup failed. See the error above.
pause
exit /b 1
