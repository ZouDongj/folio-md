!include "nsDialogs.nsh"
!include "LogicLib.nsh"

!ifndef BUILD_UNINSTALLER
  Var FolioAssocDialog
  Var ChkAssocMd
  Var ChkAssocTxt
  Var OptAssocMd
  Var OptAssocTxt
!endif

!macro customInit
  !ifndef BUILD_UNINSTALLER
    StrCpy $OptAssocMd "1"
    StrCpy $OptAssocTxt "0"
  !endif
!macroend

!macro customWelcomePage
  !ifndef BUILD_UNINSTALLER
    !define MUI_WELCOMEPAGE_TITLE "欢迎安装 Folio"
    !define MUI_WELCOMEPAGE_TEXT "Folio 是一款本地优先的 Markdown 桌面阅读与编辑工具。$\r$\n$\r$\n• 纸张质感排版与 4 套暖白 / 深色主题$\r$\n• 支持阅读、分屏、所见即所得排版与源码编辑$\r$\n• 支持智能表格、LaTeX 公式、Mermaid 图表与 PDF 导出$\r$\n$\r$\n点击「下一步」选择安装路径与文件关联设置。"
    !insertmacro MUI_PAGE_WELCOME

    !define MUI_FINISHPAGE_TITLE "Folio 安装完成"
    !define MUI_FINISHPAGE_TEXT "Folio 已成功安装到你的电脑。$\r$\n$\r$\n现在可以直接双击本地 .md 文档使用 Folio 阅读与编辑，或勾选下方选项立即启动。"
    !define MUI_FINISHPAGE_RUN_TEXT "立即启动 Folio"
  !endif
!macroend

!macro customPageAfterChangeDir
  !ifndef BUILD_UNINSTALLER
    Page custom FolioAssocPageCreate FolioAssocPageLeave

    Function FolioAssocPageCreate
      !insertmacro MUI_HEADER_TEXT "文件关联设置" "选择希望使用 Folio 打开的文档类型（安装后可随时在系统设置中更改）"
      nsDialogs::Create 1018
      Pop $FolioAssocDialog
      ${If} $FolioAssocDialog == error
        Abort
      ${EndIf}

      ${NSD_CreateLabel} 0 4u 100% 16u "请勾选需要关联的文件类型："
      Pop $0

      ${NSD_CreateCheckbox} 8u 28u 94% 14u "关联 Markdown 文档（.md / .markdown），使用专属 M 书签图标"
      Pop $ChkAssocMd
      ${If} $OptAssocMd == "1"
        ${NSD_Check} $ChkAssocMd
      ${EndIf}

      ${NSD_CreateCheckbox} 8u 48u 94% 14u "关联纯文本文档（.txt），使用专属 T 书签图标"
      Pop $ChkAssocTxt
      ${If} $OptAssocTxt == "1"
        ${NSD_Check} $ChkAssocTxt
      ${EndIf}

      ${NSD_CreateLabel} 8u 74u 94% 32u "提示：Windows 10/11 若已将 .txt 默认锁定给记事本，勾选后会将 Folio 与 T 图标注册进右键「打开方式」及「系统默认应用」，不会强行覆盖记事本。"
      Pop $0

      nsDialogs::Show
    FunctionEnd

    Function FolioAssocPageLeave
      ${NSD_GetState} $ChkAssocMd $OptAssocMd
      ${NSD_GetState} $ChkAssocTxt $OptAssocTxt
    FunctionEnd
  !endif
!macroend

!macro customInstall
  ; Register application entry for Open With
  WriteRegStr HKCU "Software\Classes\Applications\Folio.exe" "FriendlyAppName" "Folio"
  WriteRegStr HKCU "Software\Classes\Applications\Folio.exe\DefaultIcon" "" '"$INSTDIR\Folio.exe",0'
  WriteRegStr HKCU "Software\Classes\Applications\Folio.exe\shell\open\command" "" '"$INSTDIR\Folio.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\Applications\Folio.exe\SupportedTypes" ".md" ""
  WriteRegStr HKCU "Software\Classes\Applications\Folio.exe\SupportedTypes" ".markdown" ""
  WriteRegStr HKCU "Software\Classes\Applications\Folio.exe\SupportedTypes" ".txt" ""

  WriteRegStr HKCU "Software\Folio\Capabilities" "ApplicationName" "Folio"
  WriteRegStr HKCU "Software\Folio\Capabilities" "ApplicationDescription" "Claude 风格本地 Markdown 阅读与编辑工具"
  WriteRegStr HKCU "Software\RegisteredApplications" "Folio" "Software\Folio\Capabilities"

  ; Optional: Markdown (.md / .markdown) with M icon
  ${If} $OptAssocMd == "1"
    WriteRegStr HKCU "Software\Classes\Folio.Markdown" "" "Markdown 文档 (Folio)"
    WriteRegStr HKCU "Software\Classes\Folio.Markdown\DefaultIcon" "" '"$INSTDIR\resources\md-file.ico",0'
    WriteRegStr HKCU "Software\Classes\Folio.Markdown\shell\open" "" "使用 Folio 打开"
    WriteRegStr HKCU "Software\Classes\Folio.Markdown\shell\open" "Icon" '"$INSTDIR\Folio.exe",0'
    WriteRegStr HKCU "Software\Classes\Folio.Markdown\shell\open\command" "" '"$INSTDIR\Folio.exe" "%1"'

    WriteRegStr HKCU "Software\Classes\.md" "" "Folio.Markdown"
    WriteRegStr HKCU "Software\Classes\.md" "PerceivedType" "text"
    WriteRegStr HKCU "Software\Classes\.md" "Content Type" "text/markdown"
    WriteRegStr HKCU "Software\Classes\.md\OpenWithProgids" "Folio.Markdown" ""

    WriteRegStr HKCU "Software\Classes\.markdown" "" "Folio.Markdown"
    WriteRegStr HKCU "Software\Classes\.markdown" "PerceivedType" "text"
    WriteRegStr HKCU "Software\Classes\.markdown" "Content Type" "text/markdown"
    WriteRegStr HKCU "Software\Classes\.markdown\OpenWithProgids" "Folio.Markdown" ""

    WriteRegStr HKCU "Software\Folio\Capabilities\FileAssociations" ".md" "Folio.Markdown"
    WriteRegStr HKCU "Software\Folio\Capabilities\FileAssociations" ".markdown" "Folio.Markdown"
  ${EndIf}

  ; Optional: Plain Text (.txt) with T icon
  ${If} $OptAssocTxt == "1"
    WriteRegStr HKCU "Software\Classes\Folio.Text" "" "文本文档 (Folio)"
    WriteRegStr HKCU "Software\Classes\Folio.Text\DefaultIcon" "" '"$INSTDIR\resources\txt-file.ico",0'
    WriteRegStr HKCU "Software\Classes\Folio.Text\shell\open" "" "使用 Folio 打开"
    WriteRegStr HKCU "Software\Classes\Folio.Text\shell\open" "Icon" '"$INSTDIR\Folio.exe",0'
    WriteRegStr HKCU "Software\Classes\Folio.Text\shell\open\command" "" '"$INSTDIR\Folio.exe" "%1"'

    WriteRegStr HKCU "Software\Classes\.txt\OpenWithProgids" "Folio.Text" ""
    WriteRegStr HKCU "Software\Folio\Capabilities\FileAssociations" ".txt" "Folio.Text"
  ${EndIf}

  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\Folio.Markdown"
  DeleteRegKey HKCU "Software\Classes\Folio.Text"
  DeleteRegKey HKCU "Software\Classes\Applications\Folio.exe"
  DeleteRegKey HKCU "Software\Folio"
  DeleteRegValue HKCU "Software\RegisteredApplications" "Folio"
  DeleteRegValue HKCU "Software\Classes\.md\OpenWithProgids" "Folio.Markdown"
  DeleteRegValue HKCU "Software\Classes\.markdown\OpenWithProgids" "Folio.Markdown"
  DeleteRegValue HKCU "Software\Classes\.txt\OpenWithProgids" "Folio.Text"

  ReadRegStr $0 HKCU "Software\Classes\.md" ""
  ${If} $0 == "Folio.Markdown"
    DeleteRegValue HKCU "Software\Classes\.md" ""
  ${EndIf}

  ReadRegStr $0 HKCU "Software\Classes\.markdown" ""
  ${If} $0 == "Folio.Markdown"
    DeleteRegValue HKCU "Software\Classes\.markdown" ""
  ${EndIf}

  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend
