https://github.com/user-attachments/assets/2d5e17c1-1f58-48d8-9c45-6d31a0ffe6d8

# Folio

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

> 安静阅读，专注书写。

**Folio** 是一款本地优先、审美克制的 Markdown 桌面阅读与编辑工具（Windows / macOS，基于 Electron），灵感源自纸张编辑美学，开箱即用，无需账号，本地文档可离线阅读与编辑；检查更新或加载外部网络内容时需要联网。

<p align="center">
  <img src="./docs/screenshots/zh/hero-light.png" alt="Folio 暖白纸张阅读模式" width="100%" />
</p>

## v1.4.0 新功能

- **AI 自定义主题。** 支持拖入 `.folio-theme` JSON 文件或 `.folio-theme.zip` 主题包，定制配色、纸纹、动态粒子、图片或视频壁纸；内置浅绿护眼、纯净白纸、秋枫静枝和秋枫飘叶四套示例。参见[主题包规范](./docs/THEME-SPEC.md)和 [JSON Schema](./docs/folio-theme.schema.json)。
- **悬浮桌面参考窗。** 钉选代码、表格、公式、Mermaid 图表、提示块或选中文字，支持置顶、透明度、折叠、`Alt+Shift+P` 呼出/隐藏和返回原文。
- **目录全文检索。** 递归搜索 Markdown 和 TXT 文档，支持 UTF-8、GBK/GB18030，点击结果跳到对应源码行或阅读区高亮。
- **命令面板。** 通过 `Ctrl+Shift+P` / `⌘⇧P`，或非输入区域的 `Ctrl+K` / `⌘K`，快速查找文件、标签页、主题、视图和常用操作。
- **纸张风 PNG 长图导出。** 保留当前排版、配色及静态壁纸，最高 2×（1520 px 宽），最多截取 16000 个 CSS 像素高度。Windows 导出时请保持窗口在前台。
- **阅读会话恢复。** 重启后恢复最多 15 个已保存到磁盘的文档标签和阅读位置，自动跳过缺失文件。
- **统一设置面板。** 外观、排版、通用三类设置，附快捷键速查。

[完整 v1.4.0 更新日志](https://github.com/amber616314-byte/folio-md/releases/tag/v1.4.0)

## 界面预览

以下截图展示核心阅读与编辑体验，拍摄于 v1.4.0 之前。

| 深炭夜色、排版控制与中英双语切换 | 智能表格自适应宽屏展开（`1340px`） |
| :---: | :---: |
| ![深色主题与外观排版菜单](./docs/screenshots/zh/dark-appearance.png) | ![智能表格宽屏展开](./docs/screenshots/zh/smart-table.png) |
| **所见即所得「排版 \| 源码」编辑** | **左右实时分屏同步预览** |
| ![所见即所得排版编辑](./docs/screenshots/zh/visual-editor.png) | ![左右实时分屏预览](./docs/screenshots/zh/split-preview.png) |

<p align="center">
  <img src="./docs/screenshots/zh/math-mermaid.png" alt="全离线 KaTeX 数学公式与 Mermaid 图表渲染" width="88%" />
  <br />
  <sub>全离线 KaTeX 数学公式、代码语法高亮，以及支持全屏放大检视的 Mermaid 流程图。</sub>
</p>

## 核心特性

- **三种视图 + 双编辑模式**：
  - **阅读模式**：纯粹的印刷纸张排版体验，支持 4 套暖白/深色主题（暖白纸张、深炭夜色、羊皮古纸、石墨墨黑）、3 套字体方案、字号与版心宽度调节；
  - **分屏模式**：左侧 Markdown 源码编辑、右侧实时同步预览；
  - **编辑模式**：默认进入**所见即所得「排版」编辑**（基于 TipTap，支持直接修改表格单元格、增删行列、任务清单、快捷键与 Markdown 语法输入），工具栏右侧可一键切换回原始「源码」模式。
- **智能表格排版（舒适模式）**：
  - 按实际渲染结果智能判定是否宽屏展开：每格 ≤ 3 行且不出现横向滚动条时保持正文对齐，超 3 行或横向溢出时自动宽屏展开；
  - 支持整篇文档一致性规则（同篇存在无需展开的表格时，其余表格统一保持正文宽度，悬停右上角仍可随时手动展开/收窄）。
- **中英文双语界面**：
  - 首次启动自动匹配系统语言，支持在 **设置 → 通用** 中一键切换「简体中文 / English」，Windows 安装向导同步支持中英双语。
- **完整离线排版能力**：
  - 内置 `Source Serif 4`、`Figtree`、`JetBrains Mono` 离线字体；
  - 支持代码语法高亮、LaTeX 数学公式（KaTeX）、Mermaid 图表（按需懒加载 + 全屏放大检视）、GitHub Callout 提示块、脚注、任务清单与本地相对路径图片。
- **本地工作区与热监听**：
  - 支持多标签页、拖入 `.md` 文件或整个文件夹打开、侧边栏文件树与实时目录大纲、外部编辑器修改自动同步提醒。
- **高保真导出与系统集成**：
  - 一键导出完整保留排版、公式与图表的 **PDF** 或单文件 **HTML**；
  - Windows 离线安装包支持自定义安装路径与 `.md` / `.markdown` / `.txt` 专属图标关联。

## 下载与安装

[**下载最新版**](https://github.com/amber616314-byte/folio-md/releases/latest)

| 平台 | 安装包 | 说明 |
| :--- | :--- | :--- |
| Windows x64 | `Folio-Setup-*.exe` | 推荐安装版，支持应用内更新 |
| Windows x64 | `Folio-Portable-*.exe` | 单文件免安装版 |
| Windows x64 | `Folio-*-win-x64.zip` | 解压后运行 Folio.exe |
| macOS Apple Silicon | `Folio-*-arm64.dmg` | M 系列芯片 |
| macOS Intel | `Folio-*-x64.dmg` | Intel 芯片 |

请选择对应平台的软件包，不要误下载源码压缩包或 `.blockmap` 更新辅助文件。目前安装包未使用商业代码签名，Windows SmartScreen 或 macOS Gatekeeper 可能提示风险。请确认来自本仓库，并在发布页提供 SHA-256 时核对校验值。[Windows 升级验证清单](./docs/UPGRADE-TEST.md)。

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Ctrl + O` | 打开 Markdown 文件 |
| `Ctrl + Shift + O` | 打开工作文件夹 |
| `Ctrl + S` / `Ctrl + Shift + S` | 保存 / 另存为 |
| `Ctrl + N` / `Ctrl + W` | 新建标签页 / 关闭当前标签页 |
| `Ctrl + E` | 循环切换 阅读 / 分屏 / 编辑 模式 |
| `Ctrl + Shift + F` | 切换专注阅读模式 |
| `Ctrl + \` | 展开或收起左侧目录 |
| `Ctrl + F` | 文内查找 |
| `Ctrl + +` / `Ctrl + -` | 增大 / 减小正文字号 |
| `Ctrl + ,` / `⌘,` | 设置 |
| `Ctrl + Shift + P` / `⌘⇧P` | 命令面板 |
| `Alt + Shift + P` | 呼出或隐藏桌面参考窗 |

## 本地开发与打包

环境要求：Node.js 20+

```bash
# 安装依赖
npm ci

# 启动 Vite 开发服务
npm run dev:web

# 新开终端启动 Electron 开发窗口
npm run dev:electron

# 主题规范、类型检查、构建与 Electron 回归测试
npm test

# 打包 Windows 免安装目录 (release/win-unpacked/Folio.exe)
npm run pack:win

# 打包 Windows 离线安装包 (release/Folio-Setup-<version>.exe)
npm run dist:setup

# 在 macOS 上构建 DMG 安装包
npm run dist:mac
```

## 技术栈

- **桌面端**：Electron + Vite + TypeScript + React 19
- **Markdown 渲染**：`markdown-it` + `highlight.js` + `KaTeX` + `Mermaid` + `DOMPurify`
- **所见即所得排版编辑**：`TipTap` (ProseMirror) + `Turndown`

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
