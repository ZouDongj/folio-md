!include "nsDialogs.nsh"
!include "LogicLib.nsh"

!ifndef BUILD_UNINSTALLER
  Var FolioAssocDialog
  Var ChkAssocMd
  Var ChkAssocTxt
  Var OptAssocMd
  Var OptAssocTxt
  Var ExistingFolio
  Var FolioZhSidebarHandle

  ; Bilingual installer strings (1033 = English, 2052 = Simplified Chinese)
  LangString FOLIO_WELCOME_TITLE 1033 "Welcome to Folio Setup"
  LangString FOLIO_WELCOME_TITLE 2052 "欢迎安装 Folio"

  LangString FOLIO_WELCOME_TEXT 1033 "Folio is a local-first desktop Markdown reader and editor.$\r$\n$\r$\n• Paper-inspired typography with 4 warm light & dark themes$\r$\n• Read, Split, WYSIWYG Visual, and raw Source editing modes$\r$\n• Smart adaptive tables, KaTeX math, Mermaid diagrams & PDF export$\r$\n$\r$\nClick Next to choose your installation path and file associations."
  LangString FOLIO_WELCOME_TEXT 2052 "Folio 是一款本地优先的 Markdown 桌面阅读与编辑工具。$\r$\n$\r$\n• 纸张质感排版与 4 套暖白 / 深色主题$\r$\n• 支持阅读、分屏、所见即所得排版与源码编辑$\r$\n• 支持智能表格、LaTeX 公式、Mermaid 图表与 PDF 导出$\r$\n$\r$\n点击「下一步」选择安装路径与文件关联设置。"

  LangString FOLIO_FINISH_TITLE 1033 "Folio Setup Complete"
  LangString FOLIO_FINISH_TITLE 2052 "Folio 安装完成"

  LangString FOLIO_FINISH_TEXT 1033 "Folio has been installed on your computer."
  LangString FOLIO_FINISH_TEXT 2052 "Folio 已成功安装到你的电脑。"

  LangString FOLIO_FINISH_RUN 1033 "Launch Folio now"
  LangString FOLIO_FINISH_RUN 2052 "立即启动 Folio"

  LangString FOLIO_ASSOC_HEADER_TITLE 1033 "File Associations"
  LangString FOLIO_ASSOC_HEADER_TITLE 2052 "文件关联设置"

  LangString FOLIO_ASSOC_HEADER_SUB 1033 "Choose document types to open with Folio (changeable anytime in Windows Settings)"
  LangString FOLIO_ASSOC_HEADER_SUB 2052 "选择希望使用 Folio 打开的文档类型（安装后可随时在系统设置中更改）"

  LangString FOLIO_ASSOC_PROMPT 1033 "Select the file types you want to associate with Folio:"
  LangString FOLIO_ASSOC_PROMPT 2052 "请勾选需要关联的文件类型："

  LangString FOLIO_ASSOC_MD 1033 "Associate Markdown files (.md, .markdown, .mdown, .mkd, .mdx)"
  LangString FOLIO_ASSOC_MD 2052 "关联 Markdown 文档（.md、.markdown、.mdown、.mkd、.mdx）"

  LangString FOLIO_ASSOC_TXT 1033 "Associate Plain Text files (.txt) with custom T bookmark icon"
  LangString FOLIO_ASSOC_TXT 2052 "关联纯文本文档（.txt），使用专属 T 书签图标"

  LangString FOLIO_ASSOC_TIP 1033 "Note: If Windows 10/11 locks .txt to Notepad by default, selecting this option registers Folio and its T icon in Open With and Default Apps without forcibly overriding Notepad."
  LangString FOLIO_ASSOC_TIP 2052 "提示：Windows 10/11 若已将 .txt 默认锁定给记事本，勾选后会将 Folio 与 T 图标注册进右键「打开方式」及「系统默认应用」，不会强行覆盖记事本。"

  LangString FOLIO_APP_DESC 1033 "Local-first Markdown desktop reader & editor"
  LangString FOLIO_APP_DESC 2052 "本地优先的 Markdown 桌面阅读与编辑工具"

  LangString FOLIO_MD_DESC 1033 "Markdown Document (Folio)"
  LangString FOLIO_MD_DESC 2052 "Markdown 文档 (Folio)"

  LangString FOLIO_TXT_DESC 1033 "Text Document (Folio)"
  LangString FOLIO_TXT_DESC 2052 "文本文档 (Folio)"

  LangString FOLIO_OPEN_WITH 1033 "Open with Folio"
  LangString FOLIO_OPEN_WITH 2052 "使用 Folio 打开"
!endif

!macro customInit
  !ifndef BUILD_UNINSTALLER
    StrCpy $OptAssocMd "1"
    StrCpy $OptAssocTxt "0"
    ReadRegStr $ExistingFolio HKCU "Software\Folio\Capabilities" "ApplicationName"
    ${If} $ExistingFolio == "Folio"
      ReadRegStr $0 HKCU "Software\Folio\Capabilities\FileAssociations" ".md"
      ${If} $0 != "Folio.Markdown"
        StrCpy $OptAssocMd "0"
      ${EndIf}
      ReadRegStr $0 HKCU "Software\Folio\Capabilities\FileAssociations" ".txt"
      ${If} $0 == "Folio.Text"
        StrCpy $OptAssocTxt "1"
      ${EndIf}
    ${EndIf}
    StrCpy $FolioZhSidebarHandle "0"
    InitPluginsDir
    File "/oname=$PLUGINSDIR\sidebar-zh.bmp" "${BUILD_RESOURCES_DIR}\installerSidebar-zh.bmp"
  !endif
!macroend

!macro customWelcomePage
  !ifndef BUILD_UNINSTALLER
    !define MUI_PAGE_CUSTOMFUNCTION_SHOW FolioShowWelcomeSidebar
    !define MUI_WELCOMEPAGE_TITLE "$(FOLIO_WELCOME_TITLE)"
    !define MUI_WELCOMEPAGE_TEXT "$(FOLIO_WELCOME_TEXT)"
    !insertmacro MUI_PAGE_WELCOME

    Function FolioShowWelcomeSidebar
      ${If} $LANGUAGE == 2052
        ${If} $FolioZhSidebarHandle == 0
          System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\sidebar-zh.bmp", i 0, i 0, i 0, i 0x0010) p.s'
          Pop $FolioZhSidebarHandle
        ${EndIf}
        ${If} $FolioZhSidebarHandle != 0
          SendMessage $mui.WelcomePage.Image 0x0172 0 $FolioZhSidebarHandle
        ${EndIf}
      ${EndIf}
    FunctionEnd
  !endif
!macroend

!macro customFinishPage
  !ifndef BUILD_UNINSTALLER
    !ifndef HIDE_RUN_AFTER_FINISH
      Function StartApp
        ${if} ${isUpdated}
          StrCpy $1 "--updated"
        ${else}
          StrCpy $1 ""
        ${endif}
        ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
      FunctionEnd

      !define MUI_FINISHPAGE_RUN
      !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
    !endif

    !define MUI_PAGE_CUSTOMFUNCTION_SHOW FolioShowFinishSidebar
    !define MUI_FINISHPAGE_TITLE "$(FOLIO_FINISH_TITLE)"
    !define MUI_FINISHPAGE_TEXT "$(FOLIO_FINISH_TEXT)"
    !define MUI_FINISHPAGE_RUN_TEXT "$(FOLIO_FINISH_RUN)"
    !insertmacro MUI_PAGE_FINISH

    Function FolioShowFinishSidebar
      ${If} $LANGUAGE == 2052
        ${If} $FolioZhSidebarHandle == 0
          System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\sidebar-zh.bmp", i 0, i 0, i 0, i 0x0010) p.s'
          Pop $FolioZhSidebarHandle
        ${EndIf}
        ${If} $FolioZhSidebarHandle != 0
          SendMessage $mui.FinishPage.Image 0x0172 0 $FolioZhSidebarHandle
        ${EndIf}
      ${EndIf}
    FunctionEnd
  !endif
!macroend

!macro customPageAfterChangeDir
  !ifndef BUILD_UNINSTALLER
    Page custom FolioAssocPageCreate FolioAssocPageLeave

    Function FolioAssocPageCreate
      !insertmacro MUI_HEADER_TEXT "$(FOLIO_ASSOC_HEADER_TITLE)" "$(FOLIO_ASSOC_HEADER_SUB)"
      nsDialogs::Create 1018
      Pop $FolioAssocDialog
      ${If} $FolioAssocDialog == error
        Abort
      ${EndIf}

      ${NSD_CreateLabel} 0 4u 100% 16u "$(FOLIO_ASSOC_PROMPT)"
      Pop $0

      ${NSD_CreateCheckbox} 8u 28u 94% 14u "$(FOLIO_ASSOC_MD)"
      Pop $ChkAssocMd
      ${If} $OptAssocMd == "1"
        ${NSD_Check} $ChkAssocMd
      ${EndIf}

      ${NSD_CreateCheckbox} 8u 48u 94% 14u "$(FOLIO_ASSOC_TXT)"
      Pop $ChkAssocTxt
      ${If} $OptAssocTxt == "1"
        ${NSD_Check} $ChkAssocTxt
      ${EndIf}

      ${NSD_CreateLabel} 8u 74u 94% 32u "$(FOLIO_ASSOC_TIP)"
      Pop $0

      nsDialogs::Show
    FunctionEnd

    Function FolioAssocPageLeave
      ${NSD_GetState} $ChkAssocMd $OptAssocMd
      ${NSD_GetState} $ChkAssocTxt $OptAssocTxt
    FunctionEnd
  !endif
!macroend

!macro forMarkdownExtensions ACTION PROGID
  !insertmacro ${ACTION} ".md" "${PROGID}"
  !insertmacro ${ACTION} ".markdown" "${PROGID}"
  !insertmacro ${ACTION} ".mdown" "${PROGID}"
  !insertmacro ${ACTION} ".mkd" "${PROGID}"
  !insertmacro ${ACTION} ".mdx" "${PROGID}"
!macroend

!macro registerAssociation EXT PROGID
  WriteRegStr HKCU "Software\Classes\Applications\Folio.exe\SupportedTypes" "${EXT}" ""
  WriteRegStr HKCU "Software\Classes\${EXT}\OpenWithProgids" "${PROGID}" ""
  WriteRegStr HKCU "Software\Folio\Capabilities\FileAssociations" "${EXT}" "${PROGID}"
  !if "${PROGID}" == "Folio.Markdown"
    ReadRegStr $0 HKCU "Software\Classes\${EXT}" ""
    ${If} $0 == ""
      WriteRegStr HKCU "Software\Classes\${EXT}" "" "${PROGID}"
    ${EndIf}
  !endif
!macroend

!macro removeAssociation EXT PROGID
  DeleteRegValue HKCU "Software\Classes\Applications\Folio.exe\SupportedTypes" "${EXT}"
  DeleteRegValue HKCU "Software\Classes\${EXT}\OpenWithProgids" "${PROGID}"
  DeleteRegValue HKCU "Software\Folio\Capabilities\FileAssociations" "${EXT}"
  ReadRegStr $0 HKCU "Software\Classes\${EXT}" ""
  ${If} $0 == "${PROGID}"
    ReadRegStr $1 HKCU "Software\Folio\AssociationDefaults" "${EXT}"
    ${If} $1 == ""
      DeleteRegValue HKCU "Software\Classes\${EXT}" ""
    ${Else}
      WriteRegStr HKCU "Software\Classes\${EXT}" "" "$1"
    ${EndIf}
  ${EndIf}
  DeleteRegValue HKCU "Software\Folio\AssociationDefaults" "${EXT}"
  DeleteRegKey /ifempty HKCU "Software\Folio\AssociationDefaults"
!macroend

!macro clearOrphanedAssociation EXT PROGID
  ReadRegStr $0 HKCU "Software\Classes\${EXT}" ""
  ${If} $0 == "${PROGID}"
    ClearErrors
    EnumRegKey $1 HKCR "${PROGID}" 0
    ${If} ${Errors}
      DeleteRegValue HKCU "Software\Classes\${EXT}" ""
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstall
  ; Register application entry for Open With
  WriteRegStr HKCU "Software\Classes\Applications\Folio.exe" "FriendlyAppName" "Folio"
  WriteRegStr HKCU "Software\Classes\Applications\Folio.exe\DefaultIcon" "" '"$INSTDIR\Folio.exe",0'
  WriteRegStr HKCU "Software\Classes\Applications\Folio.exe\shell\open\command" "" '"$INSTDIR\Folio.exe" "%1"'

  WriteRegStr HKCU "Software\Folio\Capabilities" "ApplicationName" "Folio"
  WriteRegStr HKCU "Software\Folio\Capabilities" "ApplicationDescription" "$(FOLIO_APP_DESC)"
  WriteRegStr HKCU "Software\RegisteredApplications" "Folio" "Software\Folio\Capabilities"

  ${If} $ExistingFolio == "Folio"
    !insertmacro forMarkdownExtensions clearOrphanedAssociation "Markdown Document"
    !insertmacro clearOrphanedAssociation ".txt" "Text Document"
  ${EndIf}

  ${If} $OptAssocMd == "1"
    WriteRegStr HKCU "Software\Classes\Folio.Markdown" "" "$(FOLIO_MD_DESC)"
    WriteRegStr HKCU "Software\Classes\Folio.Markdown\DefaultIcon" "" '"$INSTDIR\resources\md-file.ico",0'
    WriteRegStr HKCU "Software\Classes\Folio.Markdown\shell\open" "" "$(FOLIO_OPEN_WITH)"
    WriteRegStr HKCU "Software\Classes\Folio.Markdown\shell\open" "Icon" '"$INSTDIR\Folio.exe",0'
    WriteRegStr HKCU "Software\Classes\Folio.Markdown\shell\open\command" "" '"$INSTDIR\Folio.exe" "%1"'

    !insertmacro forMarkdownExtensions registerAssociation "Folio.Markdown"
  ${Else}
    !insertmacro forMarkdownExtensions removeAssociation "Folio.Markdown"
    DeleteRegKey HKCU "Software\Classes\Folio.Markdown"
  ${EndIf}

  ; Optional: Plain Text (.txt) with T icon
  ${If} $OptAssocTxt == "1"
    WriteRegStr HKCU "Software\Classes\Folio.Text" "" "$(FOLIO_TXT_DESC)"
    WriteRegStr HKCU "Software\Classes\Folio.Text\DefaultIcon" "" '"$INSTDIR\resources\txt-file.ico",0'
    WriteRegStr HKCU "Software\Classes\Folio.Text\shell\open" "" "$(FOLIO_OPEN_WITH)"
    WriteRegStr HKCU "Software\Classes\Folio.Text\shell\open" "Icon" '"$INSTDIR\Folio.exe",0'
    WriteRegStr HKCU "Software\Classes\Folio.Text\shell\open\command" "" '"$INSTDIR\Folio.exe" "%1"'

    !insertmacro registerAssociation ".txt" "Folio.Text"
  ${Else}
    !insertmacro removeAssociation ".txt" "Folio.Text"
    DeleteRegKey HKCU "Software\Classes\Folio.Text"
  ${EndIf}

  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    !insertmacro forMarkdownExtensions removeAssociation "Folio.Markdown"
    !insertmacro removeAssociation ".txt" "Folio.Text"
    DeleteRegKey HKCU "Software\Classes\Folio.Markdown"
    DeleteRegKey HKCU "Software\Classes\Folio.Text"
    DeleteRegKey HKCU "Software\Classes\Applications\Folio.exe"
    DeleteRegKey HKCU "Software\Folio\Capabilities"
    DeleteRegKey /ifempty HKCU "Software\Folio"
    DeleteRegValue HKCU "Software\RegisteredApplications" "Folio"

    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
  ${EndIf}
!macroend
