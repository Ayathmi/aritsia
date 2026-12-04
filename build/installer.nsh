!macro customInstall
  DetailPrint "Extracting bundled offline Python runtime..."
  CreateDirectory "$INSTDIR\python-runtime"
  nsExec::ExecToLog '"$SYSDIR\tar.exe" -xf "$INSTDIR\resources\python-runtime.zip" -C "$INSTDIR\python-runtime"'
  Pop $0
  ${If} $0 == 0
    DetailPrint "Offline Python runtime extracted successfully."
    Delete "$INSTDIR\resources\python-runtime.zip"
  ${Else}
    DetailPrint "Deferred Python runtime extraction to first launch (code $0)."
  ${EndIf}
!macroend

!macro customUnInstall
  RMDir /r "$INSTDIR\python-runtime"
!macroend
