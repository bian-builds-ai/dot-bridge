@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
set "errorlevel="
set "oldCP="
for /f "tokens=2 delims=:" %%C in ('chcp') do set "oldCP=%%C"
chcp 65001 >nul
call :say title
rem Resolve once from PATH. Never pick up a node.cmd in the extracted folder.
for %%N in (node.exe) do set "nodeExe=%%~$PATH:N"
if not defined nodeExe goto missing
rem A distinct success code prevents an unrelated executable returning 0 from passing.
"%nodeExe%" -e "var v=process.versions.node; console.log('Node.js v'+v); process.exit(Number(v.split('.')[0])>=24?24:23)"
if "%errorlevel%"=="23" goto outdated
if not "%errorlevel%"=="24" goto broken
if /i "%~1"=="--check" goto demo
if not defined LOCALAPPDATA goto profile
if exist "%LOCALAPPDATA%\Bridge-C14\device.dpapi" goto panel
if exist "%LOCALAPPDATA%\Bridge-C14\pending.id" goto pending
if /i not "%~1"=="--root" goto prepare
:demo
call :say demo
"%nodeExe%" "..\examples\sites-adapter.mjs"
if not "%errorlevel%"=="0" goto failed
:prepare
call :say prepare
if not exist "guide.html" goto failed
"%nodeExe%" prepare.mjs
if not "%errorlevel%"=="0" goto failed
call :say ready
if /i "%~1"=="--check" goto success
call :say guide
start "" "guide.html" || goto failed
goto success
:panel
call :say panel
"%nodeExe%" panel.mjs
if not "%errorlevel%"=="0" goto panelFailed
:success
if defined oldCP chcp %oldCP% >nul
exit /b 0

:missing
call :say missing
goto install
:outdated
call :say outdated
:install
call :say install
goto fail
:broken
call :say broken
goto fail
:profile
call :say profile
goto fail
:pending
call :say pending
goto fail
:panelFailed
call :say panelFailed
goto fail
:failed
call :say failed
:fail
if /i not "%~1"=="--check" if /i not "%~2"=="--quiet" (
  call :say close
  pause >nul
)
if defined oldCP chcp %oldCP% >nul
exit /b 1

rem Keep UTF-8 text out of the command parser, including when stdin is redirected.
:say
for /f "usebackq tokens=1,* delims=|" %%A in ("startup.txt") do if "%%A"=="%~1" echo %%B
exit /b 0
