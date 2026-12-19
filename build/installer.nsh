; 自定义 NSIS 安装脚本
; 目的：让桌面/开始菜单快捷方式(.lnk)使用独立的 app.ico 作为图标，
;       而不是默认从 exe 的资源里取（Windows 对 exe 内嵌 PNG 图标缓存有兼容性问题，
;       会显示成默认空白图标）。customInstall 在 addDesktopLink 之后执行，可安全覆盖。

!macro customInstall
  ; INSTALL_REGISTRY_KEY / SHORTCUT_NAME 由 electron-builder 定义
  ; ${APP_EXECUTABLE_FILENAME} 是主程序 exe 名

  ; 桌面快捷方式：显式指定图标文件 $INSTDIR\app.ico
  CreateShortCut "$DESKTOP\${SHORTCUT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\app.ico" 0 "" "" "${APP_DESCRIPTION}"
  ClearErrors

  ; 开始菜单快捷方式：同样指定独立图标
  !ifdef MENU_FILENAME
    CreateShortCut "$SMPROGRAMS\${MENU_FILENAME}\${SHORTCUT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\app.ico" 0 "" "" "${APP_DESCRIPTION}"
  !else
    CreateShortCut "$SMPROGRAMS\${SHORTCUT_NAME}.lnk" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "" "$INSTDIR\app.ico" 0 "" "" "${APP_DESCRIPTION}"
  !endif
  ClearErrors

  ; 通知 Shell 刷新图标缓存，让新 .lnk 图标立即生效
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend

; 卸载时删除额外创建的快捷方式（electron-builder 自身也会清理，这里兜底）
!macro customUnInstall
  Delete "$DESKTOP\${SHORTCUT_NAME}.lnk"
  !ifdef MENU_FILENAME
    Delete "$SMPROGRAMS\${MENU_FILENAME}\${SHORTCUT_NAME}.lnk"
  !else
    Delete "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
  !endif
!macroend
