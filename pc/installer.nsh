; Additions to the installer of electron-builder.

; Only for the current user: no administrator password, and the program can update itself later.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!ifndef nsProcess::FindProcess
  !include "nsProcess.nsh"
!endif
!include "getProcessInfo.nsh"
Var pid

; An update or an uninstall removes the whole folder of the program. If the chosen folder already has something
; of the owner in it, the program goes to its own folder inside.
!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    ${ifNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      Push $0
      Push $1
      Push $2
      StrCpy $2 "0"
      FindFirst $0 $1 "$INSTDIR\*.*"
      ${DoWhile} $1 != ""
        ${if} $1 != "."
        ${andIf} $1 != ".."
          StrCpy $2 "1"
        ${endIf}
        FindNext $0 $1
      ${Loop}
      FindClose $0
      ${if} $2 == "1"
        StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
        StrCpy $appExe "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ${endIf}
      Pop $2
      Pop $1
      Pop $0
    ${endIf}
  !endif
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
!macroend
