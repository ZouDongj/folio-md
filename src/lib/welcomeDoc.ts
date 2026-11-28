export const WELCOME_MARKDOWN = `# Folio

> 安静阅读，专注书写。

Folio 是一款本地优先的 Markdown 桌面阅读与编辑工具。界面克制、留白充分，打开任意 \`.md\` 文档或工作目录即可直接开始。

> [!TIP]
> 将本地 \`.md\` 文件或文件夹直接拖入窗口即可打开；按 <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>F</kbd> 可切换专注阅读模式，隐藏所有侧栏。

## 主要能力

- [x] **阅读、分屏与源码**：在纯阅读、左右实时分屏和纯编辑模式之间自由切换，直接保存回本地文件
- [x] **本地目录与热监听**：侧边栏管理文件夹文档树，文件被其他编辑器改动时自动同步
- [x] **无边框大纲标尺**：右侧目录随阅读进度自动追踪当前章节，点击平滑定位
- [x] **完整离线排版**：支持代码高亮、LaTeX 数学公式、Mermaid 图表与本地相对路径图片
- [x] **印刷级排版控制**：内置 \`Source Serif 4\` 与 \`Figtree\` 字体，提供 4 套暖色纸张与深炭主题
- [x] **高保真导出**：导出保留完整排版与公式图表的 PDF 或独立单文件 HTML

## 代码排版

悬停在代码块右上角即可一键复制内容：

\`\`\`typescript
interface ReadingMetrics {
  words: number;
  minutes: number;
}

export function estimateReading(text: string, wpm = 320): ReadingMetrics {
  const cjk = (text.match(/[\\u4e00-\\u9fff]/g) || []).length;
  const latin = (text.replace(/[\\u4e00-\\u9fff]/g, ' ').match(/[a-zA-Z0-9]+/g) || []).length;
  const words = cjk + latin;
  return { words, minutes: Math.max(1, Math.ceil(words / wpm)) };
}
\`\`\`

## 数学公式

行内公式自然贴合基线，如欧拉恒等式 $e^{i\\pi} + 1 = 0$ 或缩放点积因子 $\\frac{1}{\\sqrt{d_k}}$。

$$
\\operatorname{Attention}(Q, K, V) = \\operatorname{softmax}\\!\\left(\\frac{Q K^{\\top}}{\\sqrt{d_k}}\\right) V
$$

## 图表渲染

悬停图表右上角可全屏放大检视，切换主题时配色自动适配：

\`\`\`mermaid
flowchart LR
    A[打开本地文档] --> B[阅读与大纲导航]
    A --> C[分屏编辑与保存]
    B --> D[导出 PDF / HTML]
    C --> D
\`\`\`

## 常用快捷键

| 快捷键 | 操作 |
| :--- | :--- |
| <kbd>Ctrl</kbd> + <kbd>O</kbd> | 打开 Markdown 文件 |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>O</kbd> | 打开工作文件夹 |
| <kbd>Ctrl</kbd> + <kbd>S</kbd> | 保存当前文档 |
| <kbd>Ctrl</kbd> + <kbd>E</kbd> | 切换阅读 / 分屏 / 编辑模式 |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>F</kbd> | 切换专注模式 |
| <kbd>Ctrl</kbd> + <kbd>\\</kbd> | 展开或收起左侧目录 |
| <kbd>Ctrl</kbd> + <kbd>F</kbd> | 文内搜索 |

> [!NOTE]
> 所有文档均保留在你的本地磁盘，Folio 不会向外部发送任何内容[^1]。

[^1]: 你可以切换至「分屏」模式直接编辑本页，体验实时渲染与勾选任务清单。
`;
