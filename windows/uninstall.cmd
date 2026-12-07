@echo off
setlocal DisableDelayedExpansion
for %%B in (Google\Chrome Microsoft\Edge) do (
  reg query "HKCU\Software\%%B\NativeMessagingHosts\com.ethan.quickfill" /ve 2>nul | findstr /i /l /e /c:"%~dp0com.ethan.quickfill.json" >nul && reg delete "HKCU\Software\%%B\NativeMessagingHosts\com.ethan.quickfill" /f
)
echo Remove Quick Fill in Chrome and Edge and delete the extracted folder.
if not "%~1"=="--quiet" pause
