@echo off
setlocal
pushd "%~dp0" || exit /b 1
where py >nul 2>nul
if errorlevel 1 goto python_missing
if exist dist\index.html goto launch
where npm >nul 2>nul
if errorlevel 1 goto build_missing
call npm ci
if errorlevel 1 goto fail
call npm run build
if errorlevel 1 goto fail
:launch
if /I "%~1"=="--cloud" (
  py -3.13 server.py --open --cloud
) else (
  py -3.13 server.py --open
)
if errorlevel 1 goto fail
popd
exit /b 0
:python_missing
echo Install Python 3.13 with the Windows Python launcher.
goto fail
:build_missing
echo Install Node.js 24 LTS to build Tensaira once.
:fail
popd
pause
exit /b 1
