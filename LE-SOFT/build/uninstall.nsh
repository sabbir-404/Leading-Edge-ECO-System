; ─────────────────────────────────────────────────────────────────────────────
;  LESOFT Custom Uninstall Script
;  Runs after the main uninstaller has removed application files.
;  Wipes all stored license keys, service role keys, and user session data
;  so the same license CANNOT be reused on a fresh installation.
; ─────────────────────────────────────────────────────────────────────────────

!macro customUnInstall
  ; Preserve workstation license, JWT credentials, PostgREST config, and offline DB during in-place upgrades.
  ; Only wipe persistent AppData and registry entries on an explicit uninstallation.
  ${ifNot} ${isUpdated}
    RMDir /r "$APPDATA\le-soft"

    ; Also clean up any registry entries left by the app
    DeleteRegKey HKCU "Software\le-soft"
    DeleteRegKey HKCU "Software\LESOFT"
  ${endIf}
!macroend
