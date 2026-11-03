@echo off
REM Bam dup file nay: app mo, khong hien cua so cmd nao.
REM Muon xem log/loi trong cmd: start.bat --console
cd /d "%~dp0"
if /i "%~1"=="--console" goto console
where node >nul 2>&1
if errorlevel 1 (
  echo Loi: khong thay node trong PATH. Cai Node.js roi chay lai.
  pause
  exit /b 1
)
if not exist "node_modules\electron\cli.js" (
  echo Loi: chua cai dependency. Chay: npm install
  pause
  exit /b 1
)
REM Neu co muse2api local thi khoi dong API truoc, WhisMuse uu tien API va fallback browser.
if exist "D:\AI_TOOL\muse2api\app.py" (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$p=Get-NetTCPConnection -LocalPort 18610 -State Listen -ErrorAction SilentlyContinue; if (-not $p) { Start-Process -WindowStyle Hidden -FilePath 'python' -ArgumentList '-m','uvicorn','app:app','--host','127.0.0.1','--port','18610' -WorkingDirectory 'D:\AI_TOOL\muse2api' }"
  timeout /t 3 /nobreak >nul
  set "MUSE_API_BASE=http://127.0.0.1:18610"
  for /f "tokens=1,* delims==" %%A in ('findstr /b "MUSE2API_KEY=" "D:\AI_TOOL\muse2api\.env" 2^>nul') do set "MUSE_API_KEY=%%B"
)
REM Khoi dong an: powershell an mo node, node mo Electron (Electron la app GUI nen khong co console)
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Process -WindowStyle Hidden -FilePath 'node' -ArgumentList '%~dp0node_modules\electron\cli.js','.' -WorkingDirectory '%~dp0'"
exit /b
:console
chcp 65001 >nul
title WhisMuse
if exist "D:\AI_TOOL\muse2api\app.py" (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "$p=Get-NetTCPConnection -LocalPort 18610 -State Listen -ErrorAction SilentlyContinue; if (-not $p) { Start-Process -WindowStyle Hidden -FilePath 'python' -ArgumentList '-m','uvicorn','app:app','--host','127.0.0.1','--port','18610' -WorkingDirectory 'D:\AI_TOOL\muse2api' }"
  timeout /t 3 /nobreak >nul
  set "MUSE_API_BASE=http://127.0.0.1:18610"
  for /f "tokens=1,* delims==" %%A in ('findstr /b "MUSE2API_KEY=" "D:\AI_TOOL\muse2api\.env" 2^>nul') do set "MUSE_API_KEY=%%B"
)
node node_modules\electron\cli.js . %*
