import {
  Prec,
  Range,
  StateEffect,
  StateField,
  type EditorState,
  type Extension,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  keymap,
  type ViewUpdate,
} from '@codemirror/view';
import {
  collectTextMatches,
  scanLivePreviewDocument,
  selectionOverlapsRange,
  type LiveFindMatch,
  type LivePreviewBlock,
} from './blockScanner';

export { collectTextMatches, type LiveFindMatch };
import { scanInlineLine } from './inlineScanner';
import {
  BulletDotWidget,
  InlineImageWidget,
  InlineMathWidget,
  TaskCheckboxWidget,
  createBlockWidget,
  type LivePreviewWidgetCallbacks,
} from './widgets';
import type { Language, ThemeId } from '../../types';

export interface LivePreviewConfig {
  dirPath: string | null;
  language: Language;
  mermaidTheme: ThemeId;
  findQuery: string;
  findIndex: number;
  callbacks: LivePreviewWidgetCallbacks;
}

export const setLivePreviewConfig = StateEffect.define<Partial<LivePreviewConfig>>();

export const livePreviewConfigField = StateField.define<LivePreviewConfig>({
  create: () => ({
    dirPath: null,
    language: 'en',
    mermaidTheme: 'claude-light',
    findQuery: '',
    findIndex: 0,
    callbacks: {},
  }),
  update(value, tr) {
    let next = value;
    for (const effect of tr.effects) {
      if (effect.is(setLivePreviewConfig)) {
        next = { ...next, ...effect.value };
      }
    }
    return next;
  },
});

interface LiveFindState {
  matches: LiveFindMatch[];
  activeMatch: LiveFindMatch | null;
  decos: DecorationSet;
}

function buildFindState(state: EditorState, config: LivePreviewConfig): LiveFindState {
  const q = config.findQuery.trim();
  if (!q) {
    return { matches: [], activeMatch: null, decos: Decoration.none };
  }
  const matches = collectTextMatches(state.doc.toString(), q);
  if (matches.length === 0) {
    return { matches: [], activeMatch: null, decos: Decoration.none };
  }
  const activeIdx = Math.max(0, Math.min(config.findIndex, matches.length - 1));
  const activeMatch = matches[activeIdx];
  const ranges: Range<Decoration>[] = matches.map((m, i) =>
    Decoration.mark({
      class: i === activeIdx ? 'folio-find-hit current' : 'folio-find-hit',
    }).range(m.from, m.to)
  );
  return {
    matches,
    activeMatch,
    decos: Decoration.set(ranges, true),
  };
}

export const liveFindField = StateField.define<LiveFindState>({
  create(state) {
    return buildFindState(state, state.field(livePreviewConfigField));
  },
  update(prev, tr) {
    const prevCfg = tr.startState.field(livePreviewConfigField);
    const nextCfg = tr.state.field(livePreviewConfigField);
    const findChanged =
      tr.docChanged ||
      prevCfg.findQuery !== nextCfg.findQuery ||
      prevCfg.findIndex !== nextCfg.findIndex;
    if (!findChanged) return prev;
    return buildFindState(tr.state, nextCfg);
  },
  provide: (field) => EditorView.decorations.from(field, (s) => s.decos),
});

interface LiveBlocksState {
  blocks: LivePreviewBlock[];
  collapsedBlocks: LivePreviewBlock[];
  unclosedFenceFrom: number | null;
  decos: DecorationSet;
}

function buildBlockDecorations(
  state: EditorState,
  blocks: LivePreviewBlock[],
  config: LivePreviewConfig,
  activeFindMatch: LiveFindMatch | null
): { collapsedBlocks: LivePreviewBlock[]; decos: DecorationSet } {
  const ranges: Range<Decoration>[] = [];
  const collapsedBlocks: LivePreviewBlock[] = [];
  const selRanges = state.selection.ranges;
  const docLen = state.doc.length;

  for (const block of blocks) {
    if (block.from > docLen || block.to > docLen) continue;
    const cursorInside = selectionOverlapsRange(selRanges, block.from, block.to);
    const findInside =
      activeFindMatch !== null &&
      activeFindMatch.from <= block.to &&
      activeFindMatch.to >= block.from;

    if (cursorInside || findInside) {
      // Unfolded raw source block: apply subtle active-block line background
      const firstLineNo = block.startLine + 1;
      const lastLineNo = Math.min(state.doc.lines, block.endLine + 1);
      for (let ln = firstLineNo; ln <= lastLineNo; ln++) {
        const line = state.doc.line(ln);
        const cls =
          ln === firstLineNo && ln === lastLineNo
            ? 'cm-lp-active-block-line is-first is-last'
            : ln === firstLineNo
              ? 'cm-lp-active-block-line is-first'
              : ln === lastLineNo
                ? 'cm-lp-active-block-line is-last'
                : 'cm-lp-active-block-line';
        ranges.push(Decoration.line({ class: cls }).range(line.from));
      }
      continue;
    }

    collapsedBlocks.push(block);
    const widget = createBlockWidget(
      block,
      config.dirPath,
      config.language,
      config.mermaidTheme,
      config.callbacks
    );
    ranges.push(
      Decoration.replace({
        widget,
        block: true,
      }).range(block.from, block.to)
    );
  }

  return {
    collapsedBlocks,
    decos: Decoration.set(ranges, true),
  };
}

export const liveBlocksField = StateField.define<LiveBlocksState>({
  create(state) {
    const scan = scanLivePreviewDocument(state.doc.toString());
    const config = state.field(livePreviewConfigField);
    const findState = state.field(liveFindField);
    const built = buildBlockDecorations(state, scan.blocks, config, findState.activeMatch);
    return { blocks: scan.blocks, unclosedFenceFrom: scan.unclosedFenceFrom, ...built };
  },
  update(prev, tr) {
    const prevCfg = tr.startState.field(livePreviewConfigField);
    const nextCfg = tr.state.field(livePreviewConfigField);
    const configChanged =
      prevCfg.dirPath !== nextCfg.dirPath ||
      prevCfg.language !== nextCfg.language ||
      prevCfg.mermaidTheme !== nextCfg.mermaidTheme ||
      prevCfg.findQuery !== nextCfg.findQuery ||
      prevCfg.findIndex !== nextCfg.findIndex ||
      prevCfg.callbacks !== nextCfg.callbacks;

    if (!tr.docChanged && !tr.selection && !configChanged) {
      return prev;
    }
    const scan = tr.docChanged
      ? scanLivePreviewDocument(tr.state.doc.toString())
      : { blocks: prev.blocks, unclosedFenceFrom: prev.unclosedFenceFrom };
    const findState = tr.state.field(liveFindField);
    const built = buildBlockDecorations(tr.state, scan.blocks, nextCfg, findState.activeMatch);
    return { blocks: scan.blocks, unclosedFenceFrom: scan.unclosedFenceFrom, ...built };
  },
  provide: (field) => EditorView.decorations.from(field, (s) => s.decos),
});

function findBlockContainingOffset(
  blocks: readonly LivePreviewBlock[],
  offset: number
): LivePreviewBlock | null {
  // Binary search since blocks are non-overlapping and sorted by `from`
  let lo = 0;
  let hi = blocks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = blocks[mid];
    if (offset < b.from) hi = mid - 1;
    else if (offset > b.to) lo = mid + 1;
    else return b;
  }
  return null;
}

function isOffsetInsideAnyBlock(blocks: readonly LivePreviewBlock[], offset: number): boolean {
  return findBlockContainingOffset(blocks, offset) !== null;
}

/**
 * Allows ArrowDown / ArrowUp to step cleanly into adjacent collapsed block widgets
 * instead of skipping over them (CM6 vertical motion skips non-text block widgets).
 */
function moveIntoAdjacentCollapsedBlock(view: EditorView, direction: 1 | -1): boolean {
  const { state } = view;
  if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;

  const main = state.selection.main;
  const curLine = state.doc.lineAt(main.head);

  // If the current line wraps visually and another visual line exists inside it, let CM6 handle it
  try {
    const verticalNext = view.moveVertically(main, direction > 0);
    if (
      verticalNext.head !== main.head &&
      state.doc.lineAt(verticalNext.head).number === curLine.number
    ) {
      return false;
    }
  } catch {
    // Fall through to logical line check
  }

  const nextLineNo = curLine.number + direction;
  if (nextLineNo < 1 || nextLineNo > state.doc.lines) return false;

  const adjLine = state.doc.line(nextLineNo);
  const collapsed = state.field(liveBlocksField).collapsedBlocks;
  const targetBlock = findBlockContainingOffset(collapsed, adjLine.from);
  if (!targetBlock) return false;

  const targetPos = direction > 0 ? targetBlock.from : targetBlock.to;
  view.dispatch({
    selection: { anchor: targetPos },
    scrollIntoView: true,
  });
  return true;
}

const blockNavigationKeymap = Prec.high(
  keymap.of([
    { key: 'ArrowDown', run: (view) => moveIntoAdjacentCollapsedBlock(view, 1) },
    { key: 'ArrowUp', run: (view) => moveIntoAdjacentCollapsedBlock(view, -1) },
  ])
);

const hiddenMark = Decoration.replace({});
const syntaxMark = Decoration.mark({ class: 'cm-lp-syntax' });
const boldMark = Decoration.mark({ class: 'cm-lp-bold' });
const italicMark = Decoration.mark({ class: 'cm-lp-italic' });
const boldItalicMark = Decoration.mark({ class: 'cm-lp-bold cm-lp-italic' });
const strikeMark = Decoration.mark({ class: 'cm-lp-strike' });
const codeMark = Decoration.mark({ class: 'cm-lp-inline-code' });
const orderedMark = Decoration.mark({ class: 'cm-lp-ordered-marker' });

function buildInlineDecorations(view: EditorView): DecorationSet {
  const { state } = view;
  const blocksState = state.field(liveBlocksField);
  const config = state.field(livePreviewConfigField);
  const findState = state.field(liveFindField);
  const selRanges = state.selection.ranges;
  const decos: Range<Decoration>[] = [];
  const visitedLines = new Set<number>();

  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = state.doc.lineAt(pos);
      if (visitedLines.has(line.number)) {
        pos = line.to + 1;
        continue;
      }
      visitedLines.add(line.number);

      // Skip lines owned by a collapsed/unfolded block region or an unclosed code fence
      if (
        (blocksState.unclosedFenceFrom !== null && line.from >= blocksState.unclosedFenceFrom) ||
        isOffsetInsideAnyBlock(blocksState.blocks, line.from)
      ) {
        pos = line.to + 1;
        continue;
      }

      const isActiveLine =
        selectionOverlapsRange(selRanges, line.from, line.to) ||
        (findState.activeMatch !== null &&
          findState.activeMatch.from <= line.to &&
          findState.activeMatch.to >= line.from);

      const scan = scanInlineLine(line.text, line.from);

      // 1. Line-level classes & prefix markers
      if (scan.lineKind === 'heading' && scan.headingLevel) {
        decos.push(
          Decoration.line({ class: `cm-lp-heading cm-lp-h${scan.headingLevel}` }).range(line.from)
        );
        if (scan.headingMarkerFrom !== undefined && scan.headingMarkerTo !== undefined) {
          decos.push(
            (isActiveLine ? syntaxMark : hiddenMark).range(
              scan.headingMarkerFrom,
              scan.headingMarkerTo
            )
          );
        }
      } else if (scan.lineKind === 'task' && scan.task) {
        if (scan.task.checked) {
          decos.push(Decoration.line({ class: 'cm-lp-task-line is-checked' }).range(line.from));
        } else {
          decos.push(Decoration.line({ class: 'cm-lp-task-line' }).range(line.from));
        }
        if (isActiveLine) {
          decos.push(syntaxMark.range(scan.task.markerFrom, scan.task.markerTo));
        } else {
          decos.push(
            Decoration.replace({
              widget: new TaskCheckboxWidget(scan.task.checked),
            }).range(scan.task.markerFrom, scan.task.markerTo)
          );
        }
      } else if (scan.lineKind === 'bullet' && scan.bullet) {
        decos.push(Decoration.line({ class: 'cm-lp-list-line' }).range(line.from));
        if (isActiveLine) {
          decos.push(syntaxMark.range(scan.bullet.markerFrom, scan.bullet.markerTo));
        } else {
          decos.push(
            Decoration.replace({
              widget: new BulletDotWidget(),
            }).range(scan.bullet.markerFrom, scan.bullet.markerTo)
          );
        }
      } else if (scan.lineKind === 'ordered' && scan.ordered) {
        decos.push(Decoration.line({ class: 'cm-lp-list-line' }).range(line.from));
        decos.push(orderedMark.range(scan.ordered.markerFrom, scan.ordered.markerTo));
      } else if (scan.lineKind === 'blockquote' && scan.blockquote) {
        decos.push(Decoration.line({ class: 'cm-lp-blockquote-line' }).range(line.from));
        decos.push(
          (isActiveLine ? syntaxMark : hiddenMark).range(
            scan.blockquote.markerFrom,
            scan.blockquote.markerTo
          )
        );
      }

      // 2. Inline spans
      for (const tok of scan.tokens) {
        if (tok.kind === 'math') {
          if (isActiveLine) {
            decos.push(syntaxMark.range(tok.from, tok.contentFrom));
            decos.push(codeMark.range(tok.contentFrom, tok.contentTo));
            decos.push(syntaxMark.range(tok.contentTo, tok.to));
          } else if (tok.formula) {
            decos.push(
              Decoration.replace({
                widget: new InlineMathWidget(tok.formula),
              }).range(tok.from, tok.to)
            );
          }
          continue;
        }

        if (tok.kind === 'image') {
          if (isActiveLine) {
            decos.push(syntaxMark.range(tok.from, tok.to));
          } else if (tok.url) {
            decos.push(
              Decoration.replace({
                widget: new InlineImageWidget(
                  tok.alt || '',
                  tok.url,
                  tok.title,
                  config.dirPath,
                  config.language,
                  config.callbacks
                ),
              }).range(tok.from, tok.to)
            );
          }
          continue;
        }

        if (tok.kind === 'link') {
          const linkMark = Decoration.mark({
            class: 'cm-lp-link',
            attributes: tok.url ? { 'data-lp-href': tok.url } : undefined,
          });
          if (isActiveLine) {
            decos.push(syntaxMark.range(tok.from, tok.contentFrom));
            decos.push(linkMark.range(tok.contentFrom, tok.contentTo));
            decos.push(syntaxMark.range(tok.contentTo, tok.to));
          } else {
            decos.push(hiddenMark.range(tok.from, tok.contentFrom));
            decos.push(linkMark.range(tok.contentFrom, tok.contentTo));
            decos.push(hiddenMark.range(tok.contentTo, tok.to));
          }
          continue;
        }

        const contentDeco =
          tok.kind === 'code'
            ? codeMark
            : tok.kind === 'bolditalic'
              ? boldItalicMark
              : tok.kind === 'bold'
                ? boldMark
                : tok.kind === 'italic'
                  ? italicMark
                  : strikeMark;

        const delimDeco = isActiveLine ? syntaxMark : hiddenMark;
        if (tok.contentFrom > tok.from) {
          decos.push(delimDeco.range(tok.from, tok.contentFrom));
        }
        if (tok.contentTo > tok.contentFrom) {
          decos.push(contentDeco.range(tok.contentFrom, tok.contentTo));
        }
        if (tok.to > tok.contentTo) {
          decos.push(delimDeco.range(tok.contentTo, tok.to));
        }
      }

      pos = line.to + 1;
    }
  }

  return Decoration.set(decos, true);
}

const inlineDecorationsPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildInlineDecorations(view);
    }

    update(update: ViewUpdate) {
      const prevCfg = update.startState.field(livePreviewConfigField);
      const nextCfg = update.state.field(livePreviewConfigField);
      const cfgChanged =
        prevCfg.dirPath !== nextCfg.dirPath ||
        prevCfg.language !== nextCfg.language ||
        prevCfg.findQuery !== nextCfg.findQuery ||
        prevCfg.findIndex !== nextCfg.findIndex ||
        prevCfg.callbacks !== nextCfg.callbacks;
      if (update.docChanged || update.selectionSet || update.viewportChanged || cfgChanged) {
        this.decorations = buildInlineDecorations(update.view);
      }
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
  }
);

export function createLivePreviewExtension(initialConfig?: Partial<LivePreviewConfig>): Extension {
  const configExt = initialConfig
    ? livePreviewConfigField.init(() => ({
        dirPath: initialConfig.dirPath ?? null,
        language: initialConfig.language ?? 'en',
        mermaidTheme: initialConfig.mermaidTheme ?? 'claude-light',
        findQuery: initialConfig.findQuery ?? '',
        findIndex: initialConfig.findIndex ?? 0,
        callbacks: initialConfig.callbacks ?? {},
      }))
    : livePreviewConfigField;
  return [configExt, liveFindField, liveBlocksField, blockNavigationKeymap, inlineDecorationsPlugin];
}
