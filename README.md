https://github.com/user-attachments/assets/562fb90f-17a2-400f-8406-01e130229f8c

# Folio

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

> Quiet reading, focused writing.

**Folio** is a local-first, minimalist desktop Markdown reader and editor for Windows and macOS (Electron + React + TypeScript). Inspired by editorial paper typography, it reads and edits local documents offline, without an account. Update checks and explicitly loaded remote content may require a network connection.

<p align="center">
  <img src="./docs/screenshots/en/hero-light.png" alt="Folio Editorial Reading Mode" width="100%" />
</p>

## What's new in v1.4.0

- **Custom themes you can create with AI.** Import a declarative `.folio-theme` JSON file or `.folio-theme.zip` bundle by dragging it into Folio. Create your own colors, paper textures, animated backgrounds or local image/video wallpapers, or start with one of the four bundled themes. See the [theme package specification](./docs/THEME-SPEC.md) and [JSON Schema](./docs/folio-theme.schema.json).
- **Desktop Reference.** Pin code, tables, equations, diagrams, callouts or selected text into a floating reference window. Adjust its opacity, collapse it, toggle it with `Alt+Shift+P`, or jump back to the source.
- **Folder full-text search.** Find text across Markdown and TXT files, including UTF-8 and GBK/GB18030, and jump to the matching block or source line.
- **Command palette.** Quickly find documents, tabs, themes, views and actions using `Ctrl+Shift+P` / `⌘⇧P`, or `Ctrl+K` / `⌘K` outside text inputs.
- **Paper-style PNG export.** Export a long image using the current typography, theme colors and static wallpaper. Up to 2× resolution (1520 px wide); capture is limited to 16,000 CSS px in height. Keep the window in the foreground on Windows.
- **Reading session restore.** Reopen up to 15 file-backed tabs and restore reading positions; missing files are skipped.
- **Unified settings.** Appearance, typography and general settings, with a shortcut reference.

[Full v1.4.0 release notes](https://github.com/amber616314-byte/folio-md/releases/tag/v1.4.0)

## Preview Gallery

The following gallery illustrates the core reading and editing experience; screenshots predate v1.4.0.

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
  - **Read Mode**: Calm, book-grade typography with 4 paper-inspired light & dark themes (*Warm Ivory*, *Charcoal*, *Warm Paper*, *Deep Ink*), 3 font pairings, font size, and reading width controls.
  - **Split Mode**: Live side-by-side raw Markdown editing with synchronized scroll preview.
  - **Edit Mode**: Opens directly into **WYSIWYG Visual editing** (powered by TipTap — edit tables, insert/remove rows & columns, check off tasks, and type Markdown shortcuts directly), with a one-click switch to raw **Source** mode on the toolbar.
- **Smart Adaptive Tables**:
  - In *Normal* reading width (`760px`), Folio inspects each table after real DOM layout: concise tables (≤ 3 lines per cell and no horizontal overflow) stay cleanly aligned with prose, while dense or wide tables automatically expand up to `1340px`.
  - Document-wide visual consistency ensures uniform reading cadence across multi-table documents, with a hover button on every wide table to toggle **Expand / Compact** manually at any time.
- **Complete Offline Rendering**:
  - Bundled `Source Serif 4`, `Figtree`, and `JetBrains Mono` fonts — zero network dependencies.
  - Syntax highlighting, KaTeX math formulas, lazy-loaded Mermaid diagrams with full-screen lightbox zoom, GitHub Callout alerts, footnotes, interactive task lists, and local relative images.
- **Bilingual Interface (English & 简体中文)**:
  - Automatically matches your system language on first launch, with instant one-click switching inside **Settings → General** and a bilingual Windows installer.
- **Local Workspace & Live Reload**:
  - Multi-tab workspace, drag-and-drop files or folders, nested sidebar file tree, scroll-synced borderless outline rail, and automatic external file-change detection.
- **Publication-Grade Export & OS Integration**:
  - One-click export to high-fidelity **PDF** or self-contained single-file **HTML** preserving equations and diagrams.
  - Offline Windows installer supporting custom install paths and optional `.md` / `.markdown` / `.txt` file associations with custom bookmark icons.

## Download & Install

[**Download the latest release**](https://github.com/amber616314-byte/folio-md/releases/latest)

| Platform | Package | Notes |
| :--- | :--- | :--- |
| Windows x64 | `Folio-Setup-*.exe` | Recommended installer; supports in-app updates |
| Windows x64 | `Folio-Portable-*.exe` | Single-file portable executable |
| Windows x64 | `Folio-*-win-x64.zip` | Extract, then open Folio.exe |
| macOS Apple Silicon | `Folio-*-arm64.dmg` | M-series Macs |
| macOS Intel | `Folio-*-x64.dmg` | Intel Macs |

Choose the platform package, not the source archive or `.blockmap` update files. Releases are unsigned; Windows SmartScreen or macOS Gatekeeper may display a warning. Verify that you downloaded from this repository and compare the published SHA-256 digest when provided. See [Windows upgrade verification](./docs/UPGRADE-TEST.md) for the installed-build update checklist.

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
| `Ctrl + ,` / `⌘,` | Settings |
| `Ctrl + Shift + P` / `⌘⇧P` | Command palette |
| `Alt + Shift + P` | Toggle desktop reference window |

## Development & Building

Use Node.js 22 (the version used by the release workflow).

```bash
# Install dependencies
npm ci

# Start Vite dev server
npm run dev:web

# Launch Electron dev window (in a second terminal)
npm run dev:electron

# Run schema, typecheck, build and Electron regression tests
npm test

# Package unpacked Windows directory (release/win-unpacked/Folio.exe)
npm run pack:win

# Build Windows NSIS offline installer (release/Folio-Setup-<version>.exe)
npm run dist:setup

# Build macOS DMG packages on macOS
npm run dist:mac
```

## Tech Stack

- **Desktop Shell**: Electron + Vite + TypeScript + React 19
- **Markdown Pipeline**: `markdown-it` + `highlight.js` + `KaTeX` + `Mermaid` + `DOMPurify`
- **WYSIWYG Editor**: `TipTap` (ProseMirror) + `Turndown`

## License

Released under the [MIT License](./LICENSE).
