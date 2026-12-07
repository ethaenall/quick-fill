Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma
AllowSkipFiles off
Name "Quick Fill"
OutFile "${OUTPUT}"
!ifdef SIGN_SCRIPT
  !uninstfinalize '"${SIGN_NODE}" "${SIGN_SCRIPT}" "%1"' = 0
!endif
InstallDir "$LOCALAPPDATA\Programs\Quick Fill"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"

!define HOST "NativeMessagingHosts\com.ethan.quickfill"
!define REMOVE "Software\Microsoft\Windows\CurrentVersion\Uninstall\QuickFill"
!define CHROME_URL "https://chromewebstore.google.com/detail/${CHROME_ID}"
!define EDGE_URL "https://microsoftedge.microsoft.com/addons/detail/${EDGE_ID}"
Var chromeButton
Var chromePath
Var browser
Page custom SelectBrowser BrowserSelected
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK "Quick Fill requires 64-bit Windows." /SD IDOK
    Abort
  ${EndIf}
  SetRegView 64
  SetShellVarContext current
  ReadRegStr $chromePath HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" ""
  ${If} $chromePath == ""
    ReadRegStr $chromePath HKLM "Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" ""
  ${EndIf}
  IfFileExists "$chromePath" found
  SetRegView 32
  ReadRegStr $chromePath HKLM "Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" ""
  SetRegView 64
  IfFileExists "$chromePath" found
  StrCpy $chromePath "$LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  IfFileExists "$chromePath" found
  StrCpy $chromePath "$PROGRAMFILES64\Google\Chrome\Application\chrome.exe"
  IfFileExists "$chromePath" found
  StrCpy $chromePath "$PROGRAMFILES32\Google\Chrome\Application\chrome.exe"
  found:
  StrCpy $browser "Edge"
FunctionEnd

Function SelectBrowser
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 5u 100% 30u "Install Quick Fill for your Windows account. Choose the browser where you want to add the extension."
  Pop $0
  ${NSD_CreateRadioButton} 0 42u 100% 14u "Google Chrome"
  Pop $chromeButton
  ${NSD_CreateRadioButton} 0 64u 100% 14u "Microsoft Edge"
  Pop $0
  IfFileExists "$chromePath" chromeFound
    EnableWindow $chromeButton 0
    ${NSD_Check} $0
    Goto show
  chromeFound:
    ${NSD_Check} $chromeButton
  show:
  nsDialogs::Show
FunctionEnd

Function BrowserSelected
  ${NSD_GetState} $chromeButton $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $browser "Chrome"
  ${EndIf}
FunctionEnd

Section
  ; Check for active legacy connections before replacing any installed files.
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "${PAYLOAD}quickfill-host.exe"
  ; Missing browser registry entries during discovery are normal on a fresh PC.
  ClearErrors
  ExecWait '"$PLUGINSDIR\quickfill-host.exe" --remove-legacy-connections' $0
  ${If} ${Errors}
  ${OrIf} $0 != 0
    MessageBox MB_OK "Close Chrome and Edge and run the installer again to clear older mailbox connections." /SD IDOK
    SetErrorLevel 10
    Abort
  ${EndIf}
  SetOutPath "$INSTDIR"
  ClearErrors
  File "${PAYLOAD}quickfill-host.exe"
  File "${PAYLOAD}com.ethan.quickfill.json"
  File "${PAYLOAD}LICENSE"
  File "${PAYLOAD}RUST-LICENSES.html"
  File "${PAYLOAD}THIRD-PARTY.txt"
  IfErrors failed
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  IfErrors failed
  WriteRegStr HKCU "Software\Google\Chrome\${HOST}" "" "$INSTDIR\com.ethan.quickfill.json"
  WriteRegStr HKCU "Software\Microsoft\Edge\${HOST}" "" "$INSTDIR\com.ethan.quickfill.json"
  WriteRegStr HKCU "${REMOVE}" "DisplayName" "Quick Fill"
  WriteRegStr HKCU "${REMOVE}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${REMOVE}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  IfErrors registrationFailed
  Goto done
  registrationFailed:
    MessageBox MB_OK "Quick Fill could not register the companion for this Windows account. Run setup again." /SD IDOK
    SetErrorLevel 12
    Abort
  failed:
    MessageBox MB_OK "Setup could not finish. Close Chrome and Edge, then run the installer again." /SD IDOK
    SetErrorLevel 11
    Abort
  done:
SectionEnd

Function .onInstSuccess
  IfSilent done
  ClearErrors
  ${If} $browser == "Chrome"
    Exec '"$chromePath" "${CHROME_URL}"'
  ${Else}
    ExecShell "open" "microsoft-edge:${EDGE_URL}"
  ${EndIf}
  IfErrors 0 done
  MessageBox MB_OK "Quick Fill is installed. Run setup again to open the browser store."
  done:
FunctionEnd

Section "Uninstall"
  SetRegView 64
  SetShellVarContext current
  ClearErrors
  Delete "$INSTDIR\quickfill-host.exe"
  IfErrors busy
  !macro RemoveHost key
    ReadRegStr $0 HKCU "${key}" ""
    ${If} $0 == "$INSTDIR\com.ethan.quickfill.json"
      DeleteRegKey HKCU "${key}"
    ${EndIf}
  !macroend
  !insertmacro RemoveHost "Software\Google\Chrome\${HOST}"
  !insertmacro RemoveHost "Software\Microsoft\Edge\${HOST}"
  ReadRegStr $0 HKCU "${REMOVE}" "UninstallString"
  ${If} $0 == '"$INSTDIR\Uninstall.exe"'
    DeleteRegKey HKCU "${REMOVE}"
  ${EndIf}
  Delete "$INSTDIR\com.ethan.quickfill.json"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\THIRD-PARTY.txt"
  Delete "$INSTDIR\RUST-LICENSES.html"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Goto done
  busy:
    MessageBox MB_OK "Close Chrome and Edge, then uninstall Quick Fill again." /SD IDOK
    SetErrorLevel 1
    Abort
  done:
SectionEnd
