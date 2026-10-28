@echo off
chcp 65001 >nul
title WhisMuse
cd /d "%~dp0"

REM HaoHao launcher - goi electron qua cli.js (.bin/electron khong chay duoc tren may nay)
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

node node_modules\electron\cli.js . %*
