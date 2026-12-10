'use strict';

const { BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

async function until(win, expr, timeoutMs = 10000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const val = await win.webContents.executeJavaScript(expr, true);
    if (val) return val;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`Timed out waiting for: ${expr}`);
}

function parseFontList(fontFamilyCss) {
  return String(fontFamilyCss || '')
    .split(',')
    .map((part) => part.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);
}

module.exports = async function testWp6FontChain({ url, tmpDir }) {
  const preloadPath = path.join(tmpDir, 'wp6-preload.cjs');
  const pinPreloadPath = path.join(tmpDir, 'wp6-pin-preload.cjs');

  fs.writeFileSync(
    preloadPath,
    `
    const { contextBridge } = require('electron');
    const state = {
      pinAppearances: [],
      exportedHtml: null,
      exportedPng: null,
    };
    contextBridge.exposeInMainWorld('__WP6__', {
      getState: () => JSON.parse(JSON.stringify(state)),
      resetExports: () => {
        state.exportedHtml = null;
        state.exportedPng = null;
      },
    });
    contextBridge.exposeInMainWorld('folioAPI', {
      platform: process.platform,
      getInitialPath: async () => null,
      readFile: async () => ({ ok: false }),
      writeFile: async () => ({ ok: true, mtimeMs: 2000 }),
      statPath: async () => ({ ok: false }),
      readFolderTree: async () => ({ ok: false }),
      openFolderDialog: async () => null,
      openFileDialog: async () => null,
      saveAsDialog: async () => ({ canceled: true }),
      onOpenPathFromOS: () => () => {},
      onFileExternalChange: () => () => {},
      onFolderChanged: () => () => {},
      onRequestClose: () => () => {},
      onUpdateProgress: () => () => {},
      onPinStateChanged: () => () => {},
      onJumpToSource: () => () => {},
      confirmClose: () => {},
      setLanguage: () => {},
      setThemeOverlay: () => {},
      watchFile: () => {},
      watchFolder: () => {},
      openExternal: async () => true,
      openLocalPath: async () => true,
      revealInExplorer: async () => true,
      getPathForFile: () => '',
      listCustomThemes: async () => [],
      getAttachmentDir: async () => null,
      pinGetState: async () => ({
        items: [],
        activeId: null,
        bounds: { width: 420, height: 340, expandedHeight: 340, collapsed: false, alwaysOnTop: true, opacity: 1 },
        visible: false,
      }),
      pinSyncAppearance: async (appearance) => {
        state.pinAppearances.push(appearance);
      },
      exportPdf: async () => ({ canceled: true }),
      exportHtml: async (html) => {
        state.exportedHtml = html;
        return { ok: true, filePath: 'mock-export.html' };
      },
      exportPng: async (html) => {
        state.exportedPng = html;
        return { ok: true, filePath: 'mock-export.png' };
      },
      checkForUpdate: async () => null,
    });
    `,
    'utf8'
  );

  const win = new BrowserWindow({
    show: false,
    width: 1180,
    height: 780,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: false,
      partition: 'wp6-font-chain-e2e',
    },
  });

  let pinWin = null;
  const evalJS = (code) => win.webContents.executeJavaScript(code, true);
  const setInputValue = (selector, value) =>
    evalJS(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Missing input: ' + ${JSON.stringify(selector)});
      el.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);

  const openTypographyTab = async () => {
    await evalJS(`(() => {
      if (!document.querySelector('[data-settings-tab="typography"]')) {
        document.querySelector('[data-action="appearance-menu"]')?.click();
      }
    })()`);
    await until(win, `Boolean(document.querySelector('[data-settings-tab="typography"]'))`);
    await evalJS(`document.querySelector('[data-settings-tab="typography"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-font-chain-section="prose"]'))`);
  };

  try {
    await win.loadURL(`${url}?lang=en`);
    await until(win, `Boolean(document.querySelector('.md-body h1') && document.querySelector('.md-body pre code'))`);
    await evalJS(`localStorage.clear()`);
    await win.loadURL(`${url}?lang=en`);
    await until(win, `Boolean(document.querySelector('.md-body h1') && document.querySelector('.md-body pre code'))`);

    // -----------------------------------------------------------------------
    // [WP6 1/3] Prose Fallback Chain: IME/Escape Guards, Duplicate Feedback,
    //           Presets (Editorial/System), Custom Mode, Reordering & Persistence
    // -----------------------------------------------------------------------
    await openTypographyTab();

    // IME composition Enter must NOT commit pre-edit text
    await evalJS(`(() => {
      const input = document.querySelector('[data-font-chain-input="prose"]');
      input.focus();
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'weiruan');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true }));
    })()`);
    const afterImeEnter = await evalJS(`({
      count: document.querySelectorAll('[data-font-chain="prose"] .font-chain-item').length,
      draft: document.querySelector('[data-font-chain-input="prose"]')?.value || '',
    })`);
    assert.equal(afterImeEnter.count, 0, 'IME composition Enter must not prematurely commit font chain draft');
    assert.equal(afterImeEnter.draft, 'weiruan');

    // Escape on dirty draft clears input WITHOUT closing Settings popover
    await evalJS(`(() => {
      const input = document.querySelector('[data-font-chain-input="prose"]');
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    })()`);
    await until(win, `(document.querySelector('[data-font-chain-input="prose"]')?.value || '') === ''`);
    assert.equal(
      await evalJS(`Boolean(document.querySelector('[data-font-chain-section="prose"]'))`),
      true,
      'Escape on non-empty font draft must clear draft without closing Settings popover'
    );

    // Add two fallbacks at once via comma-separated input + Enter
    await setInputValue('[data-font-chain-input="prose"]', '"LXGW WenKai", "Microsoft YaHei UI"');
    await evalJS(`(() => {
      const input = document.querySelector('[data-font-chain-input="prose"]');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })()`);
    await until(win, `document.querySelectorAll('[data-font-chain="prose"] .font-chain-item').length === 2`);

    // Adding a case-insensitive duplicate surfaces inline feedback instead of failing silently
    await setInputValue('[data-font-chain-input="prose"]', 'lxgw wenkai');
    await evalJS(`document.querySelector('[data-action="add-prose-fallback"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-font-chain-feedback="prose"]')?.textContent)`);
    assert.equal(
      await evalJS(`document.querySelectorAll('[data-font-chain="prose"] .font-chain-item').length`),
      2,
      'Duplicate entry must not be appended twice'
    );

    const presetFonts = await evalJS(`(() => ({
      items: Array.from(document.querySelectorAll('[data-font-chain="prose"] .font-chain-item')).map(el => el.getAttribute('data-font-chain-item')),
      h1: getComputedStyle(document.querySelector('.md-body h1')).fontFamily,
      p: getComputedStyle(document.querySelector('.md-body > p')).fontFamily,
      hasPreview: Boolean(document.querySelector('[data-font-preview="prose"]')),
      summary: document.querySelector('[data-font-preview="prose"] .font-chain-summary')?.textContent || '',
    }))()`);
    assert.deepEqual(presetFonts.items, ['LXGW WenKai', 'Microsoft YaHei UI']);
    assert.equal(presetFonts.hasPreview, true, 'Prose preview specimen must appear when fallbacks are set');
    assert.ok(presetFonts.summary.includes('LXGW WenKai → Microsoft YaHei UI'));

    const h1List = parseFontList(presetFonts.h1);
    const pList = parseFontList(presetFonts.p);
    assert.equal(h1List[0], 'Source Serif 4 Variable');
    assert.equal(h1List[1], 'LXGW WenKai');
    assert.equal(h1List[2], 'Microsoft YaHei UI');
    assert.equal(pList[0], 'Figtree Variable');
    assert.equal(pList[1], 'LXGW WenKai');
    assert.equal(pList[2], 'Microsoft YaHei UI');

    // System mode + fallback chain preserves system-ui primary followed by user fallback chain
    await evalJS(`document.querySelector('[data-font-id="system"]')?.click()`);
    await until(win, `document.documentElement.dataset.font === 'system'`);
    const systemWithFallback = parseFontList(await evalJS(`getComputedStyle(document.querySelector('.md-body > p')).fontFamily`));
    assert.deepEqual(systemWithFallback, ['system-ui', 'LXGW WenKai', 'Microsoft YaHei UI', 'sans-serif']);

    // Reorder: move item 2 ("Microsoft YaHei UI") up to priority #1
    await evalJS(`document.querySelector('[data-font-id="editorial"]')?.click()`);
    await until(win, `document.documentElement.dataset.font === 'editorial'`);
    await evalJS(`document.querySelectorAll('[data-font-chain="prose"] .font-chain-item')[1].querySelector('[data-action="move-up"]').click()`);
    await until(win, `document.querySelectorAll('[data-font-chain="prose"] .font-chain-item')[0]?.getAttribute('data-font-chain-item') === 'Microsoft YaHei UI'`);
    const reorderedBody = parseFontList(await evalJS(`getComputedStyle(document.querySelector('.md-body > p')).fontFamily`));
    assert.equal(reorderedBody[0], 'Figtree Variable');
    assert.equal(reorderedBody[1], 'Microsoft YaHei UI');
    assert.equal(reorderedBody[2], 'LXGW WenKai');

    // Load local fonts (mocked) -> verify missing badge flags uninstalled LXGW WenKai, exempts installed & bundled Figtree Variable
    await setInputValue('[data-font-chain-input="prose"]', 'Figtree Variable');
    await evalJS(`document.querySelector('[data-action="add-prose-fallback"]')?.click()`);
    await until(win, `document.querySelectorAll('[data-font-chain="prose"] .font-chain-item').length === 3`);
    await evalJS(`(() => {
      window.queryLocalFonts = async () => [
        { family: 'Arial' },
        { family: 'Consolas' },
        { family: 'Georgia' },
        { family: 'Microsoft YaHei UI' },
      ];
    })()`);
    await evalJS(`document.querySelector('[data-font-id="custom"]')?.click()`);
    await until(win, `document.querySelector('#local-font-family')?.options.length > 1`);
    // Verify zero native <datalist> elements exist and custom FontComboInput dropdown works with Escape layering & option click
    assert.equal(
      await evalJS(`document.querySelectorAll('datalist').length`),
      0,
      'Typography tab must use Folio custom dropdown instead of native <datalist>'
    );
    await evalJS(`document.querySelector('[data-action="toggle-prose-picker"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-font-dropdown="prose"] [data-font-option="Georgia"]'))`);
    // Escape while dropdown is open closes dropdown ONLY (popover stays open)
    await evalJS(`(() => {
      const input = document.querySelector('[data-font-chain-input="prose"]');
      input.focus();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    })()`);
    await until(win, `!document.querySelector('[data-font-dropdown="prose"]')`);
    assert.equal(
      await evalJS(`Boolean(document.querySelector('[data-font-chain-section="prose"]'))`),
      true,
      'Escape on open custom font dropdown must close dropdown without closing Settings popover'
    );
    // Re-open custom dropdown via single ArrowDown key (verifying activeIndex = 0 is NOT wiped!)
    // and ensure mousedown on dropdown container (e.g. scrollbar drag) keeps it open
    await evalJS(`(() => {
      const input = document.querySelector('[data-font-chain-input="prose"]');
      input.focus();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('[data-font-dropdown="prose"] [data-font-option-index="0"].is-highlighted'))`);
    const prevented = await evalJS(`(() => {
      const dd = document.querySelector('[data-font-dropdown="prose"]');
      const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      dd.dispatchEvent(ev);
      return ev.defaultPrevented;
    })()`);
    assert.equal(prevented, true, 'mousedown on dropdown container (scrollbar drag) must prevent input blur');
    await evalJS(`document.querySelector('[data-font-dropdown="prose"] [data-font-option="Georgia"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-font-chain-item="Georgia"]'))`);
    // Remove Georgia before continuing baseline assertions
    await evalJS(`document.querySelector('[data-font-chain-item="Georgia"] [data-action="remove-font"]')?.click()`);
    await until(win, `!document.querySelector('[data-font-chain-item="Georgia"]')`);
    const missingBadges = await evalJS(`(() => ({
      yaheiMissing: Boolean(document.querySelector('[data-font-chain-item="Microsoft YaHei UI"] .font-chain-missing')),
      lxgwMissing: Boolean(document.querySelector('[data-font-chain-item="LXGW WenKai"] .font-chain-missing')),
      bundledMissing: Boolean(document.querySelector('[data-font-chain-item="Figtree Variable"] .font-chain-missing')),
    }))()`);
    assert.equal(missingBadges.yaheiMissing, false, 'Installed font must not show missing badge');
    assert.equal(missingBadges.bundledMissing, false, 'Bundled web font must not show missing badge');
    assert.equal(missingBadges.lxgwMissing, true, 'Uninstalled custom fallback should show subtle missing badge');

    // Remove Figtree Variable fallback cleanly before switching to Custom primary Arial
    await evalJS(`document.querySelector('[data-font-chain-item="Figtree Variable"] [data-action="remove-font"]')?.click()`);
    await until(win, `document.querySelectorAll('[data-font-chain="prose"] .font-chain-item').length === 2`);

    await evalJS(`(() => {
      const sel = document.querySelector('#local-font-family');
      sel.value = 'Arial';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await until(win, `document.documentElement.dataset.font === 'custom'`);

    // Close settings popover, inspect Read, Live Preview & WYSIWYG computed font stack
    await evalJS(`document.querySelector('[data-action="appearance-menu"]')?.click()`);
    const readCustomList = parseFontList(await evalJS(`getComputedStyle(document.querySelector('.md-body > p')).fontFamily`));
    assert.deepEqual(readCustomList.slice(0, 3), ['Arial', 'Microsoft YaHei UI', 'LXGW WenKai']);

    await evalJS(`document.querySelector('[data-view-mode="edit"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-editor'))`);
    const liveCustomList = parseFontList(await evalJS(`getComputedStyle(document.querySelector('.live-editor-cm .cm-editor')).fontFamily`));
    assert.deepEqual(liveCustomList.slice(0, 3), ['Arial', 'Microsoft YaHei UI', 'LXGW WenKai']);

    await evalJS(`document.querySelector('[data-editor-mode="wysiwyg"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror p'))`);
    const wysiwygCustomList = parseFontList(await evalJS(`getComputedStyle(document.querySelector('.rich-editor-prosemirror p')).fontFamily`));
    assert.deepEqual(wysiwygCustomList.slice(0, 3), ['Arial', 'Microsoft YaHei UI', 'LXGW WenKai']);

    // Reload and verify custom primary + fallback chain persist
    await win.loadURL(`${url}?lang=en`);
    await until(win, `document.documentElement.dataset.font === 'custom' && Boolean(document.querySelector('.rich-editor-prosemirror p'))`);
    const persistedProseList = parseFontList(await evalJS(`getComputedStyle(document.querySelector('.rich-editor-prosemirror p')).fontFamily`));
    assert.deepEqual(persistedProseList.slice(0, 3), ['Arial', 'Microsoft YaHei UI', 'LXGW WenKai']);
    console.log('PASS [WP6 1/3] Prose fallback chain, IME/Escape/duplicate guards, presets/custom & reload persistence verified');

    // -----------------------------------------------------------------------
    // [WP6 2/3] Code Font Chain across Read, Source, Live Preview, WYSIWYG + Missing Badge + Reset
    // -----------------------------------------------------------------------
    await evalJS(`document.querySelector('[data-view-mode="read"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.md-body pre code'))`);
    await openTypographyTab();
    await evalJS(`document.querySelector('[data-font-id="editorial"]')?.click()`);
    await until(win, `document.documentElement.dataset.font === 'editorial'`);

    // Fallback-only code chain keeps built-in JetBrains Mono Variable primary
    await setInputValue('[data-font-chain-input="code"]', 'Sarasa Mono SC');
    await evalJS(`document.querySelector('[data-action="add-code-fallback"]')?.click()`);
    await until(win, `document.querySelectorAll('[data-font-chain="code"] .font-chain-item').length === 1`);
    const codeFallbackOnlyList = parseFontList(await evalJS(`getComputedStyle(document.querySelector('.md-body pre code')).fontFamily`));
    assert.equal(codeFallbackOnlyList[0], 'JetBrains Mono Variable');
    assert.equal(codeFallbackOnlyList[1], 'Sarasa Mono SC');
    assert.equal(codeFallbackOnlyList[codeFallbackOnlyList.length - 1], 'monospace');

    // Custom code primary via Enter (plus verify missing-font badge for uninstalled primary after loading local fonts)
    await evalJS(`(() => {
      window.queryLocalFonts = async () => [{ family: 'Consolas' }, { family: 'Arial' }];
    })()`);
    await evalJS(`document.querySelector('[data-action="load-local-fonts"]')?.click()`);
    await until(win, `document.querySelector('[data-font-chain-section="prose"]')?.getAttribute('data-local-fonts-ready') === 'true'`);

    await setInputValue('[data-font-chain-input="code-primary"]', 'Uninstalled Mono');
    await evalJS(`(() => {
      const input = document.querySelector('[data-font-chain-input="code-primary"]');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })()`);
    await until(win, `Boolean(document.querySelector('[data-code-primary-missing="true"]'))`);

    // Now select installed primary code font ("Consolas") via custom FontComboInput dropdown
    await evalJS(`document.querySelector('[data-action="toggle-code-primary-picker"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-font-dropdown="code-primary"] [data-font-option="Consolas"]'))`);
    await evalJS(`document.querySelector('[data-font-dropdown="code-primary"] [data-font-option="Consolas"]')?.click()`);
    await until(win, `document.documentElement.style.getPropertyValue('--user-font-mono').includes('"Consolas"')`);
    assert.equal(await evalJS(`Boolean(document.querySelector('[data-code-primary-missing="true"]'))`), false);

    const codePrimaryList = parseFontList(await evalJS(`getComputedStyle(document.querySelector('.md-body pre code')).fontFamily`));
    assert.deepEqual(codePrimaryList, ['Consolas', 'Sarasa Mono SC', 'JetBrains Mono Variable', 'monospace']);
    assert.equal(
      await evalJS(`document.querySelector('[data-font-preview="code"] .font-chain-summary')?.textContent || ''`),
      'Consolas → Sarasa Mono SC → monospace'
    );

    // Close settings and verify code font chain propagates to Split Source (.editor-textarea), Live Preview code, and WYSIWYG code
    await evalJS(`document.querySelector('[data-action="appearance-menu"]')?.click()`);
    await evalJS(`document.querySelector('[data-view-mode="split"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.editor-textarea'))`);
    const sourceCodeList = parseFontList(await evalJS(`getComputedStyle(document.querySelector('.editor-textarea')).fontFamily`));
    assert.deepEqual(sourceCodeList, ['Consolas', 'Sarasa Mono SC', 'JetBrains Mono Variable', 'monospace']);

    await evalJS(`document.querySelector('[data-view-mode="edit"]')?.click()`);
    await until(win, `Boolean(document.querySelector('[data-editor-mode="live"]'))`);
    await evalJS(`document.querySelector('[data-editor-mode="live"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.live-editor-cm .cm-lp-inline-code, .live-editor-cm .cm-lp-kind-codeblock pre code'))`);
    const liveCodeList = parseFontList(await evalJS(`(() => {
      const el = document.querySelector('.live-editor-cm .cm-lp-kind-codeblock pre code')
        || document.querySelector('.live-editor-cm .cm-lp-inline-code');
      return getComputedStyle(el).fontFamily;
    })()`));
    assert.deepEqual(liveCodeList, ['Consolas', 'Sarasa Mono SC', 'JetBrains Mono Variable', 'monospace']);

    await evalJS(`document.querySelector('[data-editor-mode="wysiwyg"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.rich-editor-prosemirror pre code'))`);
    const wysiwygCodeList = parseFontList(await evalJS(`getComputedStyle(document.querySelector('.rich-editor-prosemirror pre code')).fontFamily`));
    assert.deepEqual(wysiwygCodeList, ['Consolas', 'Sarasa Mono SC', 'JetBrains Mono Variable', 'monospace']);

    // Reload and verify code font chain persists, then Reset
    await win.loadURL(`${url}?lang=en`);
    await until(win, `Boolean(document.querySelector('[data-view-mode="read"]'))`);
    await evalJS(`document.querySelector('[data-view-mode="read"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.preview-pane .md-body pre code'))`);
    const persistedCodeList = parseFontList(await evalJS(`getComputedStyle(document.querySelector('.preview-pane .md-body pre code')).fontFamily`));
    assert.deepEqual(persistedCodeList, ['Consolas', 'Sarasa Mono SC', 'JetBrains Mono Variable', 'monospace']);

    await openTypographyTab();
    await evalJS(`document.querySelector('[data-action="reset-code-fonts"]')?.click()`);
    await until(win, `!document.documentElement.style.getPropertyValue('--user-font-mono')`);
    const resetCodeList = parseFontList(await evalJS(`getComputedStyle(document.querySelector('.md-body pre code')).fontFamily`));
    assert.equal(resetCodeList[0], 'JetBrains Mono Variable');
    assert.equal(resetCodeList.includes('Sarasa Mono SC'), false);
    console.log('PASS [WP6 2/3] Code font chain works across Read/Source/Live/WYSIWYG, flags missing primary, persists & resets');

    // -----------------------------------------------------------------------
    // [WP6 3/3] Real PinBoardApp Render, HTML/PNG Export Vars & Hostile Payload Guard
    // -----------------------------------------------------------------------
    await setInputValue('[data-font-chain-input="code-primary"]', 'Cascadia Code, Sarasa Mono SC');
    await evalJS(`(() => {
      const input = document.querySelector('[data-font-chain-input="code-primary"]');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })()`);
    await until(win, `document.documentElement.style.getPropertyValue('--user-font-mono').includes('"Cascadia Code", "Sarasa Mono SC"')`);
    await evalJS(`document.querySelector('[data-action="appearance-menu"]')?.click()`);

    const wp6State = await evalJS(`window.__WP6__.getState()`);
    const lastPin = wp6State.pinAppearances[wp6State.pinAppearances.length - 1];
    assert.equal(lastPin.fontStyle, 'editorial');
    assert.deepEqual(lastPin.fontFallbackChain, ['Microsoft YaHei UI', 'LXGW WenKai']);
    assert.equal(lastPin.codeFontFamily, 'Cascadia Code');
    assert.deepEqual(lastPin.codeFontFallbackChain, ['Sarasa Mono SC']);

    // Load real PinBoardApp (?window=pin) with the synced appearance and verify real computed fonts
    fs.writeFileSync(
      pinPreloadPath,
      `
      const { contextBridge } = require('electron');
      const appearance = ${JSON.stringify(lastPin)};
      contextBridge.exposeInMainWorld('folioAPI', {
        platform: process.platform,
        pinGetState: async () => ({
          items: [{
            id: 'pin-wp6-1',
            title: 'Code Excerpt',
            kind: 'code',
            html: '<p>Mixed 中文 prose</p><div class="code-block-card"><pre><code>const x = 1;</code></pre></div>',
            plainText: 'Mixed 中文 prose const x = 1;',
            sourceFilePath: null,
            sourceFileName: 'notes.md',
            sourceDirPath: null,
            sourceHeading: null,
            sourceLine: 1,
            createdAt: Date.now(),
          }],
          activeId: 'pin-wp6-1',
          bounds: { width: 420, height: 340, expandedHeight: 340, collapsed: false, alwaysOnTop: true, opacity: 1 },
          visible: true,
        }),
        pinGetAppearance: async () => appearance,
        onPinStateChanged: () => () => {},
        onPinAppearanceChanged: () => () => {},
        pinSetHovering: () => {},
        openExternal: async () => true,
      });
      `,
      'utf8'
    );
    pinWin = new BrowserWindow({
      show: false,
      width: 440,
      height: 380,
      webPreferences: {
        preload: pinPreloadPath,
        contextIsolation: true,
        sandbox: false,
        partition: 'wp6-pin-e2e',
      },
    });
    await pinWin.loadURL(`${url}?window=pin`);
    await until(
      pinWin,
      `Boolean(document.querySelector('.md-body p') && document.querySelector('.md-body pre code') && document.documentElement.style.getPropertyValue('--user-font-mono'))`
    );
    const pinComputed = await pinWin.webContents.executeJavaScript(`({
      p: getComputedStyle(document.querySelector('.md-body p')).fontFamily,
      code: getComputedStyle(document.querySelector('.md-body pre code')).fontFamily,
    })`, true);
    assert.deepEqual(parseFontList(pinComputed.p).slice(0, 3), ['Figtree Variable', 'Microsoft YaHei UI', 'LXGW WenKai']);
    assert.deepEqual(parseFontList(pinComputed.code), ['Cascadia Code', 'Sarasa Mono SC', 'JetBrains Mono Variable', 'monospace']);
    pinWin.destroy();
    pinWin = null;

    // Export HTML and PNG and verify both embed the resolved font chain variables
    await evalJS(`window.__WP6__.resetExports()`);
    await evalJS(`document.querySelector('button[data-action="export-menu"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.menu-item[data-export-action="html"]'))`);
    await evalJS(`document.querySelector('.menu-item[data-export-action="html"]')?.click()`);
    await until(win, `Boolean(window.__WP6__.getState().exportedHtml)`);

    await evalJS(`document.querySelector('button[data-action="export-menu"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.menu-item[data-export-action="png"]'))`);
    await evalJS(`document.querySelector('.menu-item[data-export-action="png"]')?.click()`);
    await until(win, `Boolean(window.__WP6__.getState().exportedPng)`);

    const exports = await evalJS(`window.__WP6__.getState()`);
    for (const [label, html] of [['HTML', exports.exportedHtml], ['PNG', exports.exportedPng]]) {
      assert.ok(html.includes('data-font="editorial"'), `${label} export must emit normalized data-font`);
      assert.ok(html.includes('--user-font-sans:'), `${label} export must include --user-font-sans`);
      assert.ok(html.includes('--user-font-serif:'), `${label} export must include --user-font-serif`);
      assert.ok(html.includes('--user-font-mono:'), `${label} export must include --user-font-mono`);
      assert.ok(html.includes('LXGW WenKai'), `${label} export must include prose fallback chain`);
      assert.ok(html.includes('Cascadia Code') && html.includes('Sarasa Mono SC'), `${label} export must include code font chain`);
    }

    // Corrupt/hostile localStorage font payload must never break rendering, CSS, or exported HTML/PNG
    await evalJS(`localStorage.setItem('folio-md-settings-v2', JSON.stringify({
      fontStyle: 'editorial" onload="window.__xss=1',
      fontFallbackChain: ['Evil"; } body { display: none !important; } /*', 42, null],
      codeFontFamily: 'Bad</style><script>window.__xss=2</script>',
      codeFontFallbackChain: ['Sarasa Mono SC'],
    }))`);
    await win.loadURL(`${url}?lang=en`);
    await until(win, `Boolean(document.querySelector('.md-body p'))`);
    const injectionCheck = await evalJS(`(() => ({
      dataFont: document.documentElement.dataset.font,
      bodyDisplay: getComputedStyle(document.body).display,
      xssFlag: Boolean(window.__xss),
      userSans: document.documentElement.style.getPropertyValue('--user-font-sans'),
    }))()`);
    assert.equal(injectionCheck.dataFont, 'editorial', 'Hostile fontStyle must normalize to editorial');
    assert.notEqual(injectionCheck.bodyDisplay, 'none', 'Hostile font name must not break out of CSS font-family string');
    assert.equal(injectionCheck.xssFlag, false);
    assert.ok(injectionCheck.userSans.includes('\\22 '), 'Inner quote in hostile font must remain CSS-escaped');

    // Verify hostile payload also stays neutralized inside exported HTML & PNG
    await evalJS(`window.__WP6__.resetExports()`);
    await evalJS(`document.querySelector('button[data-action="export-menu"]')?.click()`);
    await until(win, `Boolean(document.querySelector('.menu-item[data-export-action="html"]'))`);
    await evalJS(`document.querySelector('.menu-item[data-export-action="html"]')?.click()`);
    await until(win, `Boolean(window.__WP6__.getState().exportedHtml)`);
    const hostileHtml = (await evalJS(`window.__WP6__.getState()`)).exportedHtml;
    assert.ok(hostileHtml.includes('data-font="editorial"'), 'Exported HTML must normalize hostile fontStyle');
    assert.equal(hostileHtml.includes('onload="window.__xss'), false, 'Exported HTML must not allow data-font attribute injection');
    assert.equal(hostileHtml.includes('<script>window.__xss'), false, 'Exported HTML must escape angle brackets in font names');

    // Clear prose fallbacks via UI and verify custom properties are removed
    await openTypographyTab();
    await evalJS(`document.querySelector('[data-action="clear-prose-fallbacks"]')?.click()`);
    await until(win, `!document.documentElement.style.getPropertyValue('--user-font-sans')`);
    assert.equal(await evalJS(`document.documentElement.style.getPropertyValue('--user-font-serif')`), '');
    console.log('PASS [WP6 3/3] Real PinBoardApp render, HTML/PNG exports, hostile payload neutralization, and Clear verified');
  } finally {
    if (pinWin && !pinWin.isDestroyed()) pinWin.destroy();
    if (win && !win.isDestroyed()) win.destroy();
    for (const p of [preloadPath, pinPreloadPath]) {
      try {
        fs.unlinkSync(p);
      } catch {
        // Ignore temp cleanup error
      }
    }
  }
};
