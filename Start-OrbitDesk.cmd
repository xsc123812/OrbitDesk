@echo off
setlocal
cd /d "%~dp0"
set "NEXT_TELEMETRY_DISABLED=1"
set "ORBIT_WRITE=0"
if /i "%~1"=="write" set "ORBIT_WRITE=1"
set "ORBIT_CODEX="
set "ORBIT_NODE="
if not defined ORBIT_DSH_EXE for /f "delims=" %%A in ('powershell.exe -NoProfile -Command "$s=Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'DeepSeek Harness.lnk'; if(Test-Path -LiteralPath $s){(New-Object -ComObject WScript.Shell).CreateShortcut($s).TargetPath}"') do set "ORBIT_DSH_EXE=%%A"
if not defined ORBIT_DSH_EXE if exist ".orbit-dsh" set /p ORBIT_DSH_EXE=<.orbit-dsh
for /f "delims=" %%A in ('powershell.exe -NoProfile -Command "$p=Get-Command node.exe -ErrorAction SilentlyContinue; if($p){$p.Source}else{Get-AppxPackage 'OpenAI.CodexPrimaryRuntime*' | ForEach-Object {Join-Path $_.InstallLocation 'dependencies\node\bin\node.exe'} | Where-Object {Test-Path $_} | Select-Object -First 1}"') do set "ORBIT_NODE=%%A"
for /f "delims=" %%A in ('powershell.exe -NoProfile -Command "$p=Get-Command codex.exe,codex.cmd -ErrorAction SilentlyContinue | Select-Object -First 1; if($p){$p.Source}else{Get-AppxPackage OpenAI.Codex | ForEach-Object {Join-Path $_.InstallLocation 'app\resources\codex.exe'} | Where-Object {Test-Path $_} | Select-Object -First 1}"') do set "ORBIT_CODEX=%%A"
if not defined ORBIT_NODE if exist ".orbit-node" set /p ORBIT_NODE=<.orbit-node
if not defined ORBIT_CODEX if exist ".orbit-codex" set /p ORBIT_CODEX=<.orbit-codex
if not exist "%ORBIT_NODE%" (
  echo Node.js 24 is required.
  pause
  exit /b 1
)
if not exist ".next\BUILD_ID" (
  echo Build OrbitDesk first. See README.md
  pause
  exit /b 1
)
echo OrbitDesk - http://127.0.0.1:3217   Ctrl+C to stop
echo Codex: %ORBIT_CODEX%
echo Workspace write for Codex and DeepSeek: %ORBIT_WRITE%
"%ORBIT_NODE%" scripts/orbit-start.mjs
if errorlevel 1 pause
