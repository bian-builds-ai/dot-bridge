@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
if /i "%~1"=="--check" goto check
call sites\start.cmd --root
exit /b %errorlevel%
:check
call sites\start.cmd --check
exit /b %errorlevel%
