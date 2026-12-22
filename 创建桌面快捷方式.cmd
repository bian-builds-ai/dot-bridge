@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
set "oldCP="
for /f "tokens=2 delims=:" %%C in ('chcp') do set "oldCP=%%C"
chcp 65001 >nul
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command ^
 "$ErrorActionPreference='Stop'; try {" ^
 "$base=(Get-Location).ProviderPath; $target=Join-Path $env:SystemRoot 'System32\wscript.exe'; $script=Join-Path $base 'sites\desktop.wsf'; $icon=Join-Path $base 'sites\dot-bridge.ico';" ^
 "$desktop=[Environment]::GetFolderPath('DesktopDirectory'); if(!$desktop -or !(Test-Path -LiteralPath $script -PathType Leaf) -or !(Test-Path -LiteralPath $target -PathType Leaf) -or !(Test-Path -LiteralPath $icon -PathType Leaf)){throw 'missing'};" ^
 "$dest=Join-Path $desktop 'Dot Bridge.lnk'; if(Test-Path -LiteralPath $dest){Write-Host '桌面已有 Dot Bridge 快捷方式，未覆盖。如需更新，请先将旧快捷方式改名。';exit 2};" ^
 "$tmp=Join-Path $desktop ([guid]::NewGuid().ToString()+'.lnk');" ^
 "$link=(New-Object -ComObject WScript.Shell).CreateShortcut($tmp); $link.TargetPath=$target; $link.Arguments=([char]34).ToString()+$script+[char]34; $link.WorkingDirectory=$base; $link.IconLocation=$icon+',0'; $link.Description='Dot Bridge C17';" ^
 "try{$link.Save(); [IO.File]::Move($tmp,$dest)}finally{if([IO.File]::Exists($tmp)){[IO.File]::Delete($tmp)}};" ^
 "Write-Host '桌面快捷方式已创建。请保留本文件夹，移动后需重新创建。';exit 0" ^
 "}catch{Write-Host '无法创建快捷方式。请确认已完整解压，或直接双击 start.cmd。';exit 1}"
set "rc=%errorlevel%"
pause
if defined oldCP chcp %oldCP% >nul
exit /b %rc%
