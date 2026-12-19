; 自定义 NSIS 安装脚本
; 目的：让桌面/开始菜单快捷方式(.lnk)使用独立的 app.ico 作为图标。
;
; 【关键】app.ico 由 electron-builder.yml 的 extraResources 打包，
; extraResources 一律落到安装目录的 resources\ 子目录下，
; 所以安装后的真实路径是 $INSTDIR\resources\app.ico（不是 $INSTDIR\app.ico）。
; 之前写成 $INSTDIR\app.ico 时，.lnk 的图标位置指向不存在的文件，
; Windows 只能显示默认图标——这是桌面图标一直是默认图标的真正原因。

!macro customInstall
  ; 优先用独立 ico；文件缺失时兜底退回 exe 内嵌图标（electron-builder 默认行为）
  StrCpy $1 "$appExe"
  IfFileExists "$INSTDIR\resources\app.ico" 0 +2
    StrCpy $1 "$INSTDIR\resources\app.ico"

  ; 桌面快捷方式
  CreateShortCut "$DESKTOP\${SHORTCUT_NAME}.lnk" "$appExe" "" "$1" 0 "" "" "${APP_DESCRIPTION}"
  ClearErrors

  ; 开始菜单快捷方式
  !ifdef MENU_FILENAME
    CreateShortCut "$SMPROGRAMS\${MENU_FILENAME}\${SHORTCUT_NAME}.lnk" "$appExe" "" "$1" 0 "" "" "${APP_DESCRIPTION}"
  !else
    CreateShortCut "$SMPROGRAMS\${SHORTCUT_NAME}.lnk" "$appExe" "" "$1" 0 "" "" "${APP_DESCRIPTION}"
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
