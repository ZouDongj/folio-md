import MarkdownIt from 'markdown-it';
import taskLists from 'markdown-it-task-lists';
import DOMPurify from 'dompurify';
import TurndownService from 'turndown';
import { SAFE_URI_REGEXP, resolveLocalPath } from './markdown';

interface EditorParseEnv {
  [key: string]: unknown;
  [key: symbol]: unknown;
  dirPath: string | null;
}

function createEditorMarkdownParser(): InstanceType<typeof MarkdownIt> {
  // Keep typographer=false so quotes/dashes stay untouched during WYSIWYG round-trips
  const md = new MarkdownIt({
    html: true,
    linkify: true,
    typographer: false,
    breaks: false,
  });

  md.use(taskLists, { enabled: true, label: false });

  const defaultImage =
    md.renderer.rules.image ||
    ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

  md.renderer.rules.image = (tokens, idx, options, env, self) => {
    const parseEnv = env as EditorParseEnv | undefined;
    const token = tokens[idx];
    const rawSrc = token.attrGet('src');
    const src = rawSrc != null ? String(rawSrc) : null;
    if (
      src &&
      parseEnv?.dirPath &&
      !/^(https?:|data:|blob:|folio-file:|file:)/i.test(src)
    ) {
      token.attrSet('data-orig-src', src);
      const abs = resolveLocalPath(parseEnv.dirPath, src);
      token.attrSet('src', `folio-file://local?path=${encodeURIComponent(abs)}`);
    }
    return defaultImage(tokens, idx, options, env, self);
  };

  return md;
}

const editorMdParser = createEditorMarkdownParser();

/**
 * Converts markdown-it task lists (`ul.contains-task-list > li.task-list-item`)
 * into TipTap's native `ul[data-type="taskList"] > li[data-type="taskItem"][data-checked]` HTML.
 */
function normalizeTaskListsForTipTap(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');

  // Split mixed lists (containing both plain <li> and li.task-list-item) into contiguous
  // plain <ul> and task <ul data-type="taskList"> segments so TipTap never adds fake checkboxes.
  Array.from(doc.querySelectorAll('ul.contains-task-list')).forEach((ul) => {
    const directItems = Array.from(ul.children).filter((child) => child.tagName === 'LI');
    const hasTask = directItems.some((li) => li.classList.contains('task-list-item'));
    const hasPlain = directItems.some((li) => !li.classList.contains('task-list-item'));

    if (hasTask && hasPlain && ul.parentNode) {
      let currentList: HTMLUListElement | null = null;
      let currentIsTask: boolean | null = null;

      for (const li of directItems) {
        const isTask = li.classList.contains('task-list-item');
        if (!currentList || currentIsTask !== isTask) {
          currentList = doc.createElement('ul');
          if (isTask) {
            currentList.setAttribute('data-type', 'taskList');
          }
          ul.parentNode.insertBefore(currentList, ul);
          currentIsTask = isTask;
        }
        currentList.appendChild(li);
      }
      ul.remove();
    } else if (hasTask) {
      ul.setAttribute('data-type', 'taskList');
      ul.removeAttribute('class');
    } else {
      ul.removeAttribute('class');
    }
  });

  doc.querySelectorAll('li.task-list-item').forEach((li) => {
    const cb = li.querySelector<HTMLInputElement>(':scope > input.task-list-item-checkbox, :scope > p > input.task-list-item-checkbox');
    const checked = Boolean(cb && (cb.checked || cb.hasAttribute('checked')));
    cb?.remove();

    // Trim leading whitespace left after removing the checkbox input
    const firstChild = li.firstChild;
    if (firstChild && firstChild.nodeType === Node.TEXT_NODE && firstChild.nodeValue) {
      firstChild.nodeValue = firstChild.nodeValue.replace(/^\s+/, '');
    } else if (
      firstChild &&
      firstChild.nodeType === Node.ELEMENT_NODE &&
      (firstChild as HTMLElement).tagName === 'P'
    ) {
      const pFirst = firstChild.firstChild;
      if (pFirst && pFirst.nodeType === Node.TEXT_NODE && pFirst.nodeValue) {
        pFirst.nodeValue = pFirst.nodeValue.replace(/^\s+/, '');
      }
    }

    li.setAttribute('data-type', 'taskItem');
    li.setAttribute('data-checked', checked ? 'true' : 'false');
    li.removeAttribute('class');
  });

  return doc.body.innerHTML;
}

/**
 * Parses Markdown into clean, sanitized HTML ready for TipTap WYSIWYG editing.
 */
export function markdownToEditorHtml(source: string, dirPath: string | null = null): string {
  if (!source) return '';
  const rawHtml = editorMdParser.render(source, { dirPath });
  const normalized = normalizeTaskListsForTipTap(rawHtml);

  return DOMPurify.sanitize(normalized, {
    ADD_ATTR: ['data-type', 'data-checked', 'data-orig-src', 'colspan', 'rowspan', 'style'],
    ALLOWED_URI_REGEXP: SAFE_URI_REGEXP,
  });
}

function createMarkdownSerializer(): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    fence: '```',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined',
  });

  // Keep normal prose, Chinese text, LaTeX backslashes (\pi, \frac), Windows paths,
  // identifiers (foo_bar), alerts ([!NOTE]), and footnotes ([^1]) untouched.
  td.escape = (str: string) => {
    return str.replace(/^\s*(#{1,6}\s)/gm, '\\$1');
  };

  // Strikethrough
  td.addRule('strikethrough', {
    filter: ['del', 's', 'strike' as keyof HTMLElementTagNameMap],
    replacement: (content) => (content ? `~~${content}~~` : ''),
  });

  // Preserve <kbd> inline tags as-is
  td.addRule('kbd', {
    filter: 'kbd',
    replacement: (content) => `<kbd>${content}</kbd>`,
  });

  // Restore original relative image paths (data-orig-src) instead of folio-file:// URLs
  td.addRule('folioImage', {
    filter: 'img',
    replacement: (_content, node) => {
      const el = node as HTMLImageElement;
      const alt = (el.getAttribute('alt') || '').replace(/\]/g, '\\]');
      const src = el.getAttribute('data-orig-src') || el.getAttribute('src') || '';
      const title = el.getAttribute('title');
      if (!src) return '';
      const formattedSrc = /[\s()]/.test(src) ? `<${src}>` : src;
      return title
        ? `![${alt}](${formattedSrc} "${title.replace(/"/g, '\\"')}")`
        : `![${alt}](${formattedSrc})`;
    },
  });

  // Fenced code blocks preserving language class (including mermaid)
  td.addRule('fencedCodeBlock', {
    filter: (node) =>
      node.nodeName === 'PRE' &&
      node.firstChild !== null &&
      node.firstChild.nodeName === 'CODE',
    replacement: (_content, node) => {
      const codeEl = node.firstChild as HTMLElement;
      const className = codeEl.getAttribute('class') || '';
      const langMatch = className.match(/(?:^|\s)language-([^\s]+)/);
      const lang = langMatch ? langMatch[1] : '';
      const rawCode = (codeEl.textContent || '').replace(/\n$/, '');
      // Pick a backtick fence strictly longer than any backtick run inside the code block
      // (CommonMark spec — safely wraps nested ``` AND ~~~~ markdown examples without splitting)
      let maxTicks = 0;
      const tickMatches = rawCode.match(/`+/g);
      if (tickMatches) {
        for (const run of tickMatches) {
          if (run.length > maxTicks) maxTicks = run.length;
        }
      }
      const fence = '`'.repeat(Math.max(3, maxTicks + 1));
      return `\n\n${fence}${lang}\n${rawCode}\n${fence}\n\n`;
    },
  });

  // TipTap TaskList container
  td.addRule('taskList', {
    filter: (node) =>
      node.nodeName === 'UL' &&
      (node as HTMLElement).getAttribute('data-type') === 'taskList',
    replacement: (content) => `\n\n${content.replace(/^\n+|\n+$/g, '')}\n\n`,
  });

  // TipTap TaskItem -> `- [x] ...` / `- [ ] ...`
  td.addRule('taskItem', {
    filter: (node) =>
      node.nodeName === 'LI' &&
      ((node as HTMLElement).getAttribute('data-type') === 'taskItem' ||
        (node as HTMLElement).hasAttribute('data-checked')),
    replacement: (content, node) => {
      const el = node as HTMLElement;
      const checked = el.getAttribute('data-checked') === 'true';
      const cleaned = content
        .replace(/^\n+/, '')
        .replace(/\n+$/, '')
        .replace(/\n/gm, '\n  ');
      return `- [${checked ? 'x' : ' '}] ${cleaned}\n`;
    },
  });

  // Crisp tight list items (`- item` / `1. item` instead of Turndown's default 3-space padding)
  td.addRule('tightListItem', {
    filter: (node) =>
      node.nodeName === 'LI' &&
      (node as HTMLElement).getAttribute('data-type') !== 'taskItem' &&
      !(node as HTMLElement).hasAttribute('data-checked'),
    replacement: (content, node) => {
      const cleaned = content
        .replace(/^\n+/, '')
        .replace(/\n+$/, '')
        .replace(/\n/gm, '\n  ');
      const parent = node.parentNode as HTMLElement | null;
      let prefix = '- ';
      if (parent && parent.nodeName === 'OL') {
        const start = Number(parent.getAttribute('start') || '1');
        const siblings = Array.from(parent.children).filter((c) => c.nodeName === 'LI');
        const index = siblings.indexOf(node as Element);
        prefix = `${start + Math.max(0, index)}. `;
      }
      return `${prefix}${cleaned}${node.nextSibling && !/\n$/.test(cleaned) ? '\n' : ''}`;
    },
  });

  // GFM Table serializer (handles TipTap's <p> inside <th>/<td> and preserves alignment)
  td.addRule('gfmTable', {
    filter: 'table',
    replacement: (_content, node) => {
      const table = node as HTMLTableElement;
      const rows = Array.from(table.querySelectorAll('tr'));
      if (rows.length === 0) return '';

      const serializeCell = (cell: Element): string => {
        // Convert cell innerHTML via turndown, collapsing block breaks inside a cell to <br>
        const inner = td
          .turndown(cell.innerHTML)
          .trim()
          .replace(/\n{2,}/g, '<br>')
          .replace(/\n/g, '<br>')
          .replace(/\|/g, '\\|');
        return inner;
      };

      const getAlignMarker = (cell: Element): string => {
        const align =
          (cell as HTMLElement).style?.textAlign || cell.getAttribute('align') || '';
        if (align === 'center') return ':---:';
        if (align === 'right') return '---:';
        if (align === 'left') return ':---';
        return '---';
      };

      const matrix: string[][] = [];
      const aligns: string[] = [];
      let colCount = 0;

      rows.forEach((tr, rowIdx) => {
        const cells = Array.from(tr.children).filter(
          (c) => c.nodeName === 'TH' || c.nodeName === 'TD'
        );
        if (cells.length === 0) return;
        colCount = Math.max(colCount, cells.length);
        const rowValues = cells.map(serializeCell);
        if (rowIdx === 0) {
          cells.forEach((cell) => aligns.push(getAlignMarker(cell)));
        }
        matrix.push(rowValues);
      });

      if (matrix.length === 0 || colCount === 0) return '';

      const padRow = (row: string[]) => {
        const padded = row.slice();
        while (padded.length < colCount) padded.push('');
        return `| ${padded.join(' | ')} |`;
      };

      while (aligns.length < colCount) aligns.push('---');
      const headerLine = padRow(matrix[0]);
      const sepLine = `| ${aligns.slice(0, colCount).join(' | ')} |`;
      const bodyLines = matrix.slice(1).map(padRow);

      return `\n\n${[headerLine, sepLine, ...bodyLines].join('\n')}\n\n`;
    },
  });

  // Ignore table sub-elements since gfmTable serializes the full table
  td.addRule('gfmTableParts', {
    filter: ['thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'colgroup', 'col'],
    replacement: (content) => content,
  });

  return td;
}

const markdownSerializer = createMarkdownSerializer();

/**
 * Extracts leading YAML frontmatter (`---\n...\n---`) so WYSIWYG editing only parses
 * the Markdown body and preserves the exact frontmatter bytes untouched on save.
 */
export function splitYamlFrontmatter(source: string): { frontmatter: string; body: string } {
  const match = source.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n)*/);
  if (!match) return { frontmatter: '', body: source };
  const inner = match[1];
  // Support ASCII, Unicode (e.g. Chinese 标题/标签), and quoted YAML keys while rejecting plain prose HRs
  const yamlKeyLine = /^[ \t]*(?:"[^"\r\n]+"|'[^'\r\n]+'|[^:\s#][^:\r\n]*?)[ \t]*:(?:[ \t]+.*|[ \t]*)$/m;
  if (!yamlKeyLine.test(inner)) {
    return { frontmatter: '', body: source };
  }
  return {
    frontmatter: match[0],
    body: source.slice(match[0].length),
  };
}

/**
 * Collapses runs of 3+ consecutive newlines into 2 newlines ONLY outside fenced code blocks,
 * preserving intentional blank lines inside Python triple-quoted strings, heredocs, etc.
 */
function collapseBlankLinesOutsideFences(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let fenceChar = '';
  let fenceLen = 0;
  let blankRun = 0;

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!fenceChar) {
      const openMatch = trimmed.match(/^(`{3,}|~{3,})/);
      if (openMatch) {
        fenceChar = openMatch[1][0];
        fenceLen = openMatch[1].length;
        blankRun = 0;
        out.push(line);
        continue;
      }
      if (line.trim() === '') {
        blankRun += 1;
        if (blankRun <= 1) out.push('');
      } else {
        blankRun = 0;
        out.push(line);
      }
    } else {
      out.push(line);
      const closeMatch = trimmed.match(/^(`{3,}|~{3,})[ \t]*$/);
      if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
        fenceChar = '';
        fenceLen = 0;
      }
    }
  }
  return out.join('\n');
}

/**
 * Serializes TipTap's editor HTML cleanly back into standard GFM Markdown.
 */
export function editorHtmlToMarkdown(html: string): string {
  const md = markdownSerializer.turndown(html);
  const normalized = collapseBlankLinesOutsideFences(md).trimEnd();
  return normalized ? `${normalized}\n` : '';
}
