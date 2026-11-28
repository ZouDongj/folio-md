import tokensCss from '../styles/tokens.css?inline';
import markdownCss from '../styles/markdown.css?inline';
import katexCss from 'katex/dist/katex.min.css?inline';
import type { AppSettings } from '../types';

function escapeTitle(str: string): string {
  return str.replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Build a complete, self-contained HTML document from the rendered preview DOM
 * (preserving rendered KaTeX and inline Mermaid SVGs) for HTML or PDF export.
 */
export function buildStandaloneHtml(
  previewElement: HTMLElement | null,
  fallbackHtml: string,
  title: string,
  settings: AppSettings,
  forPdf: boolean
): string {
  let bodyHtml = fallbackHtml;

  if (previewElement) {
    const clone = previewElement.cloneNode(true) as HTMLElement;
    // Strip interactive copy/zoom/width controls for clean publication export
    clone
      .querySelectorAll('.code-copy-btn, .mermaid-zoom-btn, .table-width-btn')
      .forEach((el) => el.remove());
    // Strip find highlights if any
    clone.querySelectorAll('mark.folio-find-hit').forEach((mark) => {
      const parent = mark.parentNode;
      if (parent) {
        parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
      }
    });
    // Rewrite folio-file:// URLs to file:/// so standalone HTML / PDF print window can load local images
    clone.querySelectorAll('img').forEach((img) => {
      const src = img.getAttribute('src') || '';
      if (src.startsWith('folio-file://local?path=')) {
        const decoded = decodeURIComponent(src.slice('folio-file://local?path='.length));
        const normalized = decoded.replace(/\\/g, '/');
        img.setAttribute('src', normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`);
      }
    });
    bodyHtml = clone.innerHTML;
  }

  // For PDF, default to light print-friendly Claude Light unless user explicitly wants dark;
  // keeping current theme with printBackground:true looks faithful to what the user sees!
  const exportTheme = forPdf && (settings.theme === 'claude-dark' || settings.theme === 'midnight')
    ? 'claude-light'
    : settings.theme;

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
    .md-body .katex-block,
    .md-body table {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .md-body h1, .md-body h2, .md-body h3 {
      break-after: avoid;
      page-break-after: avoid;
    }
    @media print {
      body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  `;

  return `<!DOCTYPE html>
<html lang="${settings.language || 'en'}" data-theme="${exportTheme}" data-font="${settings.fontStyle}" data-width="comfortable">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeTitle(title)}</title>
  <style>${katexCss}</style>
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
