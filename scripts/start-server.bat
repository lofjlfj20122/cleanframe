@echo off
chcp 65001 >nul
title 净帧 · 本地解析服务
cd /d "%~dp0..\server"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   没找到 Node.js。请先安装 Node.js 18 或更高版本：https://nodejs.org
  echo.
  pause
  exit /b 1
)

echo.
echo   正在启动净帧本地服务...
echo.
node server.mjs
pause
