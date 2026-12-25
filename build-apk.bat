@echo off
chcp 65001 >nul
echo ============================================
echo   ZotInk 文献阅读器 · 安卓 APK 一键打包工具
echo ============================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  if exist "D:\nodejs\node.exe" (
    set "PATH=D:\nodejs;%PATH%"
  ) else (
    echo [错误] 未检测到 Node.js，请先安装 Node.js 18+ 后重试。
    pause
    exit /b 1
  )
)
node "%~dp0scripts\build-android-apk.mjs"
if errorlevel 1 (
  echo.
  echo 打包过程中出现错误，请检查上方日志。
  pause
  exit /b 1
)
pause
