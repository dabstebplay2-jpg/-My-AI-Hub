; Keep an existing desktop shortcut, but give its icon a new cache identity.
; Do not create a shortcut when the user opted out of one.
!macro NSIS_HOOK_POSTINSTALL
  IfFileExists "$DESKTOP\DabsteB (DB AI).lnk" 0 +2
    CreateShortCut "$DESKTOP\DabsteB (DB AI).lnk" "$INSTDIR\DabsteB.exe" "" "$INSTDIR\icons\preparation.ico" 0
!macroend
