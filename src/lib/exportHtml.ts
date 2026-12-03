import tokensCss from '../styles/tokens.css?inline';
import markdownCss from '../styles/markdown.css?inline';
import katexCss from 'katex/dist/katex.min.css?inline';
import { cssFontFamily } from './fonts';
import { fromBase64 } from './markdown';
import { renderMermaidSafe } from './mermaidRuntime';
import type { AppSettings, ThemeId } from '../types';

function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Safely encodes a local filesystem path into a standards-compliant file:/// URL,
 * properly percent-encoding special filename characters such as #, ?, %, and spaces.
 */
export function localPathToFileUrl(localPath: string): string {
  const normalized = localPath.replace(/\\/g, '/');
  const encoded = normalized
    .split('/')
    .map((seg, idx) => (idx === 0 && /^[a-zA-Z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join('/');
  return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
}

let exportMermaidCounter = 0;

/**
 * Render any Mermaid diagram blocks that have not yet been rendered to SVG
 * (e.g., when exporting directly from pure Edit mode where PreviewPane is unmounted).
 */
async function ensureMermaidRendered(root: HTMLElement, exportTheme: ThemeId): Promise<void> {
  const unrendered = Array.from(
    root.querySelectorAll<HTMLElement>('.mermaid-canvas[data-mermaid-b64]')
  ).filter((el) => !el.querySelector('svg'));

  if (unrendered.length === 0) return;

  const runId = ++exportMermaidCounter;
  for (let i = 0; i < unrendered.length; i++) {
    const el = unrendered[i];
    const b64 = el.getAttribute('data-mermaid-b64') || '';
    const code = fromBase64(b64);
    try {
      const svg = await renderMermaidSafe(`folio-export-mmd-${runId}-${i}`, code, exportTheme);
      el.innerHTML = svg;
    } catch {
      // Leave graceful fallback if user's diagram syntax is invalid
    }
  }
}

/**
 * Build a complete, self-contained HTML document regardless of the active view mode
 * (Read, Split, or pure Edit). Renders any pending Mermaid diagrams off-screen and
 * prepares local images (file:/// for Electron PDF print, folio-file:// for main-process
 * Base64 data-URI inlining in standalone HTML export).
 */
export async function buildStandaloneHtml(
  previewElement: HTMLElement | null,
  fallbackHtml: string,
  title: string,
  settings: AppSettings,
  forPdf: boolean
): Promise<string> {
  // For PDF, default to light print-friendly Claude Light unless user already chose a light theme
  const exportTheme: ThemeId =
    forPdf && (settings.theme === 'claude-dark' || settings.theme === 'midnight')
      ? 'claude-light'
      : settings.theme;

  let workingRoot: HTMLElement;
  if (previewElement) {
    workingRoot = previewElement.cloneNode(true) as HTMLElement;
  } else {
    workingRoot = document.createElement('article');
    workingRoot.innerHTML = fallbackHtml;
  }

  // Ensure task-list checkboxes carry clean checked attributes for static HTML / PDF rendering
  workingRoot.querySelectorAll<HTMLInputElement>('input.task-list-item-checkbox').forEach((cb) => {
    const isChecked = cb.checked || cb.getAttribute('data-checked') === 'true' || cb.hasAttribute('checked');
    cb.type = 'checkbox';
    if (isChecked) {
      cb.setAttribute('checked', 'checked');
      cb.classList.add('is-checked');
    } else {
      cb.removeAttribute('checked');
      cb.classList.remove('is-checked');
    }
  });

  // Render Mermaid diagrams if PreviewPane was unmounted (Edit mode) or still rendering
  await ensureMermaidRendered(workingRoot, exportTheme);

  // Strip interactive copy/zoom/width controls for clean publication export
  workingRoot
    .querySelectorAll('.code-copy-btn, .mermaid-zoom-btn, .table-width-btn')
    .forEach((el) => el.remove());

  // Strip find highlights if any
  workingRoot.querySelectorAll('mark.folio-find-hit').forEach((mark) => {
    const parent = mark.parentNode;
    if (parent) {
      parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
    }
  });

  // Rewrite folio-file:// URLs to properly percent-encoded file:/// URLs for PDF printing;
  // for standalone HTML, Electron main process replaces both folio-file:// and file:/// with embedded Base64 data URIs.
  let maxTableCols = 0;
  if (forPdf) {
    workingRoot.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src') || '';
      if (src.startsWith('folio-file://local?path=')) {
        const decoded = decodeURIComponent(src.slice('folio-file://local?path='.length));
        img.setAttribute('src', localPathToFileUrl(decoded));
      }
    });

    // Prepare tables for print: strip interactive scroll/sticky state and measure max columns
    // so wide tables (7+ cols) fit cleanly on paper with zero clipped columns and zero scrollbars.
    workingRoot.querySelectorAll<HTMLElement>('.table-scroll').forEach((wrap) => {
      wrap.classList.remove('has-hscroll', 'is-wide-table', 'is-compact-override', 'is-many-cols');
      const table = wrap.querySelector('table');
      if (!table) return;
      const colCount =
        table.querySelectorAll('thead th').length || table.rows[0]?.cells.length || 0;
      if (colCount > maxTableCols) maxTableCols = colCount;
      table.querySelectorAll<HTMLElement>('th, td').forEach((cell) => {
        cell.style.minWidth = '';
      });
      if (colCount >= 11) {
        wrap.classList.add('pdf-ultra-wide-table');
      } else if (colCount >= 7) {
        wrap.classList.add('pdf-wide-table');
      }
    });
  }

  const useLandscapePdf = forPdf && maxTableCols >= 9;
  const bodyHtml = workingRoot.innerHTML;
  const hasMath = bodyHtml.includes('katex');

  const pdfTableCss = forPdf
    ? `
    .md-body .table-scroll {
      overflow: visible !important;
      max-width: 100% !important;
      width: 100% !important;
    }
    .md-body table {
      width: 100% !important;
      max-width: 100% !important;
      border-collapse: collapse !important;
      break-inside: auto !important;
      page-break-inside: auto !important;
    }
    .md-body thead {
      display: table-header-group;
    }
    .md-body tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .md-body th,
    .md-body td {
      position: static !important;
      min-width: 0 !important;
      box-shadow: none !important;
    }
    .md-body .table-scroll.pdf-wide-table table {
      table-layout: fixed !important;
      font-size: 10.5px !important;
      line-height: 1.42 !important;
    }
    .md-body .table-scroll.pdf-wide-table th,
    .md-body .table-scroll.pdf-wide-table td {
      padding: 5px 6px !important;
      white-space: normal !important;
      word-break: break-word !important;
      overflow-wrap: anywhere !important;
    }
    .md-body .table-scroll.pdf-ultra-wide-table table {
      table-layout: fixed !important;
      font-size: 8.5px !important;
      line-height: 1.35 !important;
    }
    .md-body .table-scroll.pdf-ultra-wide-table th,
    .md-body .table-scroll.pdf-ultra-wide-table td {
      padding: 4px 4px !important;
      white-space: normal !important;
      word-break: break-word !important;
      overflow-wrap: anywhere !important;
    }
    `
    : '';

  const extraExportCss = `
    html, body {
      height: auto !important;
      overflow: visible !important;
      background: var(--bg-canvas) !important;
      color: var(--text-primary) !important;
      margin: 0;
      padding: 0;
    }
    .export-page {
      max-width: ${forPdf ? '100%' : '820px'};
      margin: 0 auto;
      padding: ${forPdf ? '10px 6px' : '48px 36px 80px'};
    }
    .md-body {
      font-size: ${forPdf ? Math.min(settings.fontSize, 15.5) : settings.fontSize}px;
    }
    .md-body .code-block-card,
    .md-body .mermaid-card,
    .md-body .folio-alert,
    .md-body blockquote,
    .md-body .katex-block {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .md-body h1, .md-body h2, .md-body h3 {
      break-after: avoid;
      page-break-after: avoid;
    }
    ${pdfTableCss}
    @media print {
      body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  `;

  const fontAttribute = settings.fontStyle === 'custom' && settings.customFontFamily
    ? ` style="--custom-font-family: ${escapeHtml(cssFontFamily(settings.customFontFamily))}"`
    : '';

  return `<!DOCTYPE html>
<html lang="${settings.language || 'en'}" data-theme="${exportTheme}" data-font="${settings.fontStyle}"${fontAttribute} data-width="comfortable"${useLandscapePdf ? ' data-pdf-landscape="true"' : ''}>
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  ${hasMath ? `<style>${katexCss}</style>` : ''}
  <style>${tokensCss}</style>
  <style>${markdownCss}</style>
  <style>${extraExportCss}</style>
</head>
<body>
  <main class="export-page">
    <article class="md-body">
      ${bodyHtml}
    </article>
  </main>
</body>
</html>`;
}
