@echo off
setlocal enableextensions
cd /d "%~dp0"
title Song Snitch

rem ------------------------------------------------------------
rem  Values this file copies. Change the owner first, then here.
rem    port 5178           server\config.ts
rem    Node 22.12, 22012   package.json "engines"
rem    build               package.json "build"; scripts\build-if-changed.mjs runs that Vite build
rem    serve               package.json "serve", run as: node --import tsx server\index.ts
rem ------------------------------------------------------------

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

rem env-begin
rem  Without .env there is no Spotify client ID and the game cannot start. An existing .env is never
rem  touched or shown, and a client ID that is set another way needs no file.
if exist ".env" goto :envok
if defined SPOTIFY_CLIENT_ID goto :envok
copy ".env.example" ".env" >nul
if errorlevel 1 (
    echo The file .env could not be made. Copy .env.example to .env yourself, then run this file again.
    pause
    exit /b 1
)
echo First run: fill in SPOTIFY_CLIENT_ID in the file .env, which opens now in Notepad.
echo The steps to get one are at the top of that file. Save it, then run this file again.
start "" notepad ".env"
pause
exit /b 0
:envok
rem env-end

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
rem  Who holds the port? Only this app answers /api/host/status with "authed": exit 0. Nothing listens: exit 1.
rem  Anything else: exit 2. Windows lets this server start next to another program's loopback port without
rem  an error, and the browser would then open that program.
call node -e "fetch('%URL%/api/host/status',{signal:AbortSignal.timeout(2000)}).then(async r=>{process.exitCode='authed' in await r.json()?0:2}).catch(e=>{process.exitCode=e.cause?.code==='ECONNREFUSED'?1:2})"
if errorlevel 2 (
    echo.
    echo Another program uses port %PORT%. Close it, then run this file again.
    pause
    exit /b 1
)
if not errorlevel 1 (
    echo Song Snitch is already running - opening the host screen.
    start "" "%URL%/host"
    exit /b 0
)

rem  node runs both tools itself: npm's .cmd files in node_modules\.bin break when the folder path has an "&".
call node scripts\build-if-changed.mjs
if errorlevel 1 goto :fail

echo.
echo Phones join over your home WiFi. If this is the first time this app has
echo reached the network, Windows Firewall will ask to allow it - choose
echo "Private networks" (never Public) and click Allow, or phones won't connect.
echo.

set "OPEN_BROWSER=1"
set "BIND_LAN=1"
call node --import tsx server\index.ts
if errorlevel 1 goto :fail

exit /b 0

:fail
echo.
echo Song Snitch could not start, or it stopped with an error. See the error above.
pause
exit /b 1
