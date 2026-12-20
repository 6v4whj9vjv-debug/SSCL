; SSCL 一键安装包的自定义步骤
;  - 默认安装到 D:\SSCL（可在安装界面改）
;  - 安装前填一个离线昵称，写进启动器配置
;  - 安装完由启动器首次启动补 libraries / assets

!include "nsDialogs.nsh"

Var SSCL_NICK
Var SSCL_NICK_CTL

; 让"安装目录"默认就是 D:\SSCL
!macro preInit
  StrCpy $SSCL_NICK "Steve"
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "D:\SSCL"
!macroend

Page custom ssclNickCreate ssclNickLeave

Function ssclNickCreate
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 24u "给自己起个游戏昵称（离线账户用，进游戏显示这个名字，默认 Steve）"
  Pop $0
  ${NSD_CreateText} 0 32u 100% 14u "Steve"
  Pop $SSCL_NICK_CTL
  ${NSD_CreateLabel} 0 56u 100% 40u "点「下一步」后会把启动器、Java 21 和整合包装到上面的目录。$\r$\n第一次打开启动器时会自动补下游戏资源（材质、音效、语言），大约 800 MB。"
  Pop $0
  nsDialogs::Show
FunctionEnd

Function ssclNickLeave
  ${NSD_GetText} $SSCL_NICK_CTL $SSCL_NICK
  ${If} $SSCL_NICK == ""
    StrCpy $SSCL_NICK "Steve"
  ${EndIf}
FunctionEnd

; 文件复制完成后写配置：昵称 + 首次启动向导标记（升级安装不覆盖已有配置）
!macro customInstall
  CreateDirectory "$INSTDIR\data"
  IfFileExists "$INSTDIR\data\sscl.json" ssclCfgDone 0
    FileOpen $0 "$INSTDIR\data\sscl.json" w
    FileWrite $0 '{"setupDone":false,"account":{"name":"$SSCL_NICK","type":"offline"}}'
    FileClose $0
  ssclCfgDone:
!macroend

; 卸载时保留游戏目录和数据（存档在里面），只清启动器本体
!macro customRemoveFiles
  RMDir /r "$INSTDIR\jre21"
!macroend
