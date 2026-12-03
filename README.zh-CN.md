

https://github.com/user-attachments/assets/2d5e17c1-1f58-48d8-9c45-6d31a0ffe6d8

# Folio

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

> 安静阅读，专注书写。

**Folio** 是一款本地优先、审美克制的 Markdown 桌面阅读与编辑工具（Windows / Electron），灵感源自纸张编辑美学，开箱即用，所有文档均保存在你的本地磁盘。

<p align="center">
  <img src="./docs/screenshots/zh/hero-light.png" alt="Folio 暖白纸张阅读模式" width="100%" />
</p>

## 界面预览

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
  - **阅读模式**支持暖白纸张、深炭夜色、羊皮古纸、石墨墨黑四套主题，可调节字号与版心宽度。
  - **分屏模式**：左侧 Markdown 源码编辑、右侧实时同步预览；
  - **编辑模式**：默认进入**所见即所得「排版」编辑**（基于 TipTap，支持直接修改表格单元格、增删行列、任务清单、快捷键与 Markdown 语法输入），工具栏右侧可一键切换回原始「源码」模式。
- **智能表格排版（舒适模式）**：
  - 按实际渲染结果智能判定是否宽屏展开：每格 ≤ 3 行且不出现横向滚动条时保持正文对齐，超 3 行或横向溢出时自动宽屏展开；
  - 支持整篇文档一致性规则（同篇存在无需展开的表格时，其余表格统一保持正文宽度，悬停右上角仍可随时手动展开/收窄）。
- **中英文双语界面**：
  - 首次启动自动匹配系统语言，支持在右上角 **Aa** 外观菜单内一键切换「简体中文 / English」，Windows 安装向导同步支持中英双语。
- **完整离线排版能力**：
  - 内置 `Source Serif 4`、`Figtree`、`JetBrains Mono` 离线字体；
  - 在 **Aa → 排版字体** 中可以选择内置方案、跟随系统字体，或选用 Windows 已安装的字体。重新打开 Folio 时会沿用上次的选择。
  - 支持代码语法高亮、LaTeX 数学公式（KaTeX）、Mermaid 图表（按需懒加载 + 全屏放大检视）、GitHub Callout 提示块、脚注、任务清单与本地相对路径图片。
- **本地工作区与热监听**：
  - 支持多标签页、拖入 `.md` 文件或整个文件夹打开、侧边栏文件树与实时目录大纲、外部编辑器修改自动同步提醒。
- **高保真导出与系统集成**：
  - 一键导出完整保留排版、公式与图表的 **PDF** 或单文件 **HTML**；
  - Windows 离线安装包支持自定义安装路径与 `.md` / `.markdown` / `.txt` 专属图标关联。

## 下载与安装（Windows）

前往本仓库的 **[Releases](https://github.com/amber616314-byte/folio-md/releases)** 页面下载最新的 `Folio-Setup-*.exe` 离线安装包。

> **关于 Windows SmartScreen 提示**：由于本开源项目未购买商业代码签名证书，首次运行安装包时 Windows 可能会弹出「Windows 已保护你的电脑」提示。点击 **「更多信息 → 仍要运行」** 即可，或者直接拉取本仓库源码在本地自行构建。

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

## 本地开发与打包

环境要求：Node.js 20+

```bash
# 安装依赖
npm install

# 启动 Vite 开发服务
npm run dev:web

# 新开终端启动 Electron 开发窗口
npm run dev:electron

# 类型检查与前端构建
npm run typecheck
npm run build:web

# 打包 Windows 免安装目录 (release/win-unpacked/Folio.exe)
npm run pack:win

# 打包 Windows 离线安装包 (release/Folio-Setup-1.1.0.exe)
npm run dist:setup
```

## 技术栈

- **桌面端**：Electron + Vite + TypeScript + React 19
- **Markdown 渲染**：`markdown-it` + `highlight.js` + `KaTeX` + `Mermaid` + `DOMPurify`
- **所见即所得排版编辑**：`TipTap` (ProseMirror) + `Turndown`

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
