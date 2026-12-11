; Tauri's installer only closes the main app (dipper.exe), not the bundled backend
; sidecar. A still-running dipper-backend.exe is locked by Windows, so the installer
; fails with "Error opening file for writing" and (if the user chooses Ignore) leaves
; a new app on top of an old backend. Stop the backend and its child processes first.
!macro DIPPER_STOP_BACKEND
  nsExec::Exec 'taskkill /F /T /IM dipper-backend.exe'
  Pop $0
  ; give Windows a moment to release the file handles
  Sleep 1000
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro DIPPER_STOP_BACKEND
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro DIPPER_STOP_BACKEND
!macroend
