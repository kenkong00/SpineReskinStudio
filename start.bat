@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "PY=I:\TREA work\rea\ComfyUI-aki-v3\python\python.exe"
if not exist "%PY%" set "PY=python"

echo.
echo   Spine Reskin Studio
echo   Python: %PY%
echo.

"%PY%" server.py

if errorlevel 1 (
  echo.
  echo 启动失败，按任意键关闭。
  pause >nul
)
