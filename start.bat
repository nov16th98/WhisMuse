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
REM Khoi dong an: powershell an mo node, node mo Electron (Electron la app GUI nen khong co console)
start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Process -WindowStyle Hidden -FilePath 'node' -ArgumentList '%~dp0node_modules\electron\cli.js','.' -WorkingDirectory '%~dp0'"
exit /b
:console
chcp 65001 >nul
title WhisMuse
node node_modules\electron\cli.js . %*
