@echo off
title NERV // MAGI-01 TACTICAL COCKPIT LAUNCHER
setlocal EnableExtensions
set "APP_DIR=%~dp0.."
set "PY=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
set "URL=http://127.0.0.1:8787/nerv"
set "WANT_BUILD=sprint27-oneeye"

powershell -NoProfile -Command "try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/api/health' -TimeoutSec 1; if ($r.status -eq 'ok' -and $r.build_id -eq '%WANT_BUILD%') { exit 0 } else { exit 2 } } catch { exit 1 }"
set "HC=%ERRORLEVEL%"
if "%HC%"=="0" (
  echo [OK] NERV // MAGI-01 %WANT_BUILD% already running at %URL% - opening browser...
  start "" "%URL%"
  exit /b 0
)
if "%HC%"=="2" (
  echo [UPDATE] Detected stale backend on :8787 - restarting with %WANT_BUILD%...
  powershell -NoProfile -Command "$c = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue; if ($c) { $c | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue } }; Start-Sleep -Milliseconds 600"
)

if not exist "%PY%" (
  echo [ERROR] Python 3.12 not found at "%PY%"
  pause
  exit /b 1
)

echo [IGNITE] Starting ONE-EYE / NERV %WANT_BUILD% daemon...
start "ONE-EYE DAEMON (:8787)" /min cmd /c "cd /d "%APP_DIR%" && set PYTHONPATH=%APP_DIR% && set FOR_DISABLE_CONSOLE_CTRL_HANDLER=1 && "%PY%" -c "import sys; sys.modules['_wmi']=None; import uvicorn; uvicorn.run('backend.app:app', host='127.0.0.1', port=8787, log_level='info')""

powershell -NoProfile -Command "for ($i=0; $i -lt 40; $i++) { try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/api/health' -TimeoutSec 1; if ($r.StatusCode -eq 200) { exit 0 } } catch {}; Start-Sleep -Milliseconds 250 }; exit 1"
start "" "%URL%"
exit /b 0
