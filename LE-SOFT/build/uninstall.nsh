; ─────────────────────────────────────────────────────────────────────────────
;  LESOFT Custom Uninstall Script
;  Runs during NSIS uninstall/upgrade after application binaries are removed.
;  Preserves customer offline databases, encrypted workstation credentials, and
;  Ed25519 V2 hardware-bound license files across both upgrades and uninstalls.
; ─────────────────────────────────────────────────────────────────────────────

!macro customUnInstall
  ; Preserve customer data (%APPDATA%\LESOFT and legacy %APPDATA%\le-soft)
  ; across both in-place upgrades and clean uninstalls.
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\le-soft"
    DeleteRegKey HKCU "Software\LESOFT"
  ${endIf}
!macroend
