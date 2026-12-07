@echo off
setlocal DisableDelayedExpansion
set "manifest=%~dp0com.ethan.quickfill.json"
if not exist "%manifest%" goto error
if not exist "%~dp0quickfill-host.exe" goto error
if not exist "%~dp0extension\manifest.json" goto error
for %%B in (Google\Chrome Microsoft\Edge) do (
  reg add "HKCU\Software\%%B\NativeMessagingHosts\com.ethan.quickfill" /ve /t REG_SZ /d "%manifest%" /f >nul || goto error
)
"%~dp0quickfill-host.exe" --remove-legacy-connections || goto cleanup_error
echo Registered Quick Fill for this Windows user.
echo Keep this folder in place. In Chrome or Edge, open Extensions.
echo Turn on Developer mode, choose Load unpacked, and select:
echo "%~dp0extension"
if not "%~1"=="--quiet" pause
exit /b 0
:cleanup_error
echo Close Chrome and Edge and retry. Quick Fill could not remove old mailbox connections.
if not "%~1"=="--quiet" pause
exit /b 1
:error
echo Could not register Quick Fill. Extract the entire ZIP and retry.
if not "%~1"=="--quiet" pause
exit /b 1
