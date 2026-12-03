@echo off
setlocal
pushd "%~dp0" || exit /b 1
where py >nul 2>nul
if errorlevel 1 goto use_path_python
py -3.13 -c "import sys" >nul 2>nul
if errorlevel 1 goto use_path_python
py -3.13 launcher.py %*
goto done
:use_path_python
where python >nul 2>nul
if errorlevel 1 goto python_missing
python -c "import sys; sys.exit(0 if sys.version_info[:2] == (3, 13) else 1)" >nul 2>nul
if errorlevel 1 goto python_missing
python launcher.py %*
:done
set "RESULT=%ERRORLEVEL%"
popd
if not "%RESULT%"=="0" if /I not "%~1"=="--prepare-only" pause
exit /b %RESULT%
:python_missing
echo Install Python 3.13 with the Windows Python launcher.
popd
if /I not "%~1"=="--prepare-only" pause
exit /b 1
