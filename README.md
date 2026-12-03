

https://github.com/user-attachments/assets/562fb90f-17a2-400f-8406-01e130229f8c


# Folio

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

> Quiet reading, focused writing.

**Folio** is a local-first, minimalist desktop Markdown reader and editor for Windows (Electron + React + TypeScript). Inspired by editorial paper typography, it works completely offline out of the box while keeping every document strictly on your local disk.

<p align="center">
  <img src="./docs/screenshots/en/hero-light.png" alt="Folio Editorial Reading Mode" width="100%" />
</p>

## Preview Gallery

| Charcoal Theme, Typography & Bilingual Switch | Smart Adaptive Wide Tables (`1340px`) |
| :---: | :---: |
| ![Dark Theme and Appearance Settings](./docs/screenshots/en/dark-appearance.png) | ![Smart Adaptive Wide Table](./docs/screenshots/en/smart-table.png) |
| **WYSIWYG Visual Editor (`Visual \| Source`)** | **Real-Time Side-by-Side Split Preview** |
| ![WYSIWYG Visual Editor](./docs/screenshots/en/visual-editor.png) | ![Real-Time Split Preview](./docs/screenshots/en/split-preview.png) |

<p align="center">
  <img src="./docs/screenshots/en/math-mermaid.png" alt="Offline KaTeX Math and Mermaid Diagram Rendering" width="88%" />
  <br />
  <sub>Offline KaTeX math equations, syntax highlighting, and interactive Mermaid diagrams with full-screen zoom.</sub>
</p>

## Highlights

- **Three Views + Dual Editing Modes**:
  - **Read Mode** offers four paper-inspired themes (*Warm Ivory*, *Charcoal*, *Warm Paper*, *Deep Ink*) with adjustable font size and reading width.
  - **Split Mode**: Live side-by-side raw Markdown editing with synchronized scroll preview.
  - **Edit Mode**: Opens directly into **WYSIWYG Visual editing** (powered by TipTap — edit tables, insert/remove rows & columns, check off tasks, and type Markdown shortcuts directly), with a one-click switch to raw **Source** mode on the toolbar.
- **Smart Adaptive Tables**:
  - In *Normal* reading width (`760px`), Folio inspects each table after real DOM layout: concise tables (≤ 3 lines per cell and no horizontal overflow) stay cleanly aligned with prose, while dense or wide tables automatically expand up to `1340px`.
  - Document-wide visual consistency ensures uniform reading cadence across multi-table documents, with a hover button on every wide table to toggle **Expand / Compact** manually at any time.
- **Complete Offline Rendering**:
  - Bundled `Source Serif 4`, `Figtree`, and `JetBrains Mono` fonts — zero network dependencies.
  - In **Aa → Typography**, choose a built-in pairing, follow the system font, or select a font installed on Windows. Folio remembers your choice between sessions.
  - Syntax highlighting, KaTeX math formulas, lazy-loaded Mermaid diagrams with full-screen lightbox zoom, GitHub Callout alerts, footnotes, interactive task lists, and local relative images.
- **Bilingual Interface (English & 简体中文)**:
  - Automatically matches your system language on first launch, with instant one-click switching inside the **Aa** appearance menu and a bilingual Windows installer.
- **Local Workspace & Live Reload**:
  - Multi-tab workspace, drag-and-drop files or folders, nested sidebar file tree, scroll-synced borderless outline rail, and automatic external file-change detection.
- **Publication-Grade Export & OS Integration**:
  - One-click export to high-fidelity **PDF** or self-contained single-file **HTML** preserving equations and diagrams.
  - Offline Windows installer supporting custom install paths and optional `.md` / `.markdown` / `.txt` file associations with custom bookmark icons.

## Download & Install (Windows)

Download the latest `Folio-Setup-*.exe` offline installer from **[GitHub Releases](https://github.com/amber616314-byte/folio-md/releases)**.

> **Windows SmartScreen Notice**: Because this open-source project does not use a paid commercial code-signing certificate, Windows may display *"Windows protected your PC"* on first launch. Click **More info → Run anyway**, or build directly from source below.

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl + O` | Open Markdown file |
| `Ctrl + Shift + O` | Open workspace folder |
| `Ctrl + S` / `Ctrl + Shift + S` | Save / Save As |
| `Ctrl + N` / `Ctrl + W` | New tab / Close active tab |
| `Ctrl + E` | Cycle Read / Split / Edit mode |
| `Ctrl + Shift + F` | Toggle Focus Mode |
| `Ctrl + \` | Toggle left sidebar |
| `Ctrl + F` | Find in document |
| `Ctrl + +` / `Ctrl + -` | Increase / Decrease font size |

## Development & Building

Requires Node.js 20+.

```bash
# Install dependencies
npm install

# Start Vite dev server
npm run dev:web

# Launch Electron dev window (in a second terminal)
npm run dev:electron

# Typecheck & build frontend bundle
npm run typecheck
npm run build:web

# Package unpacked Windows directory (release/win-unpacked/Folio.exe)
npm run pack:win

# Build Windows NSIS offline installer (release/Folio-Setup-1.1.0.exe)
npm run dist:setup
```

## Tech Stack

- **Desktop Shell**: Electron + Vite + TypeScript + React 19
- **Markdown Pipeline**: `markdown-it` + `highlight.js` + `KaTeX` + `Mermaid` + `DOMPurify`
- **WYSIWYG Editor**: `TipTap` (ProseMirror) + `Turndown`

## License

Released under the [MIT License](./LICENSE).
