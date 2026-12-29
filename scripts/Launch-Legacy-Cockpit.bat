@echo off
title LEGACY FIELD COCKPIT // PRE-ONE-EYE (:8787/legacy)
setlocal EnableExtensions
set "APP_DIR=%~dp0.."
set "PY=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
set "URL=http://127.0.0.1:8787/legacy"

powershell -NoProfile -Command "try { $r = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/api/health' -TimeoutSec 1; if ($r.status -eq 'ok') { exit 0 } else { exit 1 } } catch { exit 1 }"
if "%ERRORLEVEL%"=="0" (
  start "" "%URL%"
  exit /b 0
)

start "ONE-EYE DAEMON (:8787)" /min cmd /c "cd /d "%APP_DIR%" && set PYTHONPATH=%APP_DIR% && "%PY%" -c "import sys; sys.modules['_wmi']=None; import uvicorn; uvicorn.run('backend.app:app', host='127.0.0.1', port=8787, log_level='info')""
powershell -NoProfile -Command "for ($i=0; $i -lt 40; $i++) { try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/api/health' -TimeoutSec 1; if ($r.StatusCode -eq 200) { exit 0 } } catch {}; Start-Sleep -Milliseconds 250 }; exit 1"
start "" "%URL%"
exit /b 0
