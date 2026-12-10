import type { FontStyle } from '../types';

export const MAX_FONT_FAMILY_LENGTH = 128;
export const MAX_FONT_CHAIN_LENGTH = 8;

const CSS_GENERIC_CANONICAL = new Map<string, string>([
  ['serif', 'serif'],
  ['sans-serif', 'sans-serif'],
  ['monospace', 'monospace'],
  ['cursive', 'cursive'],
  ['fantasy', 'fantasy'],
  ['system-ui', 'system-ui'],
  ['ui-serif', 'ui-serif'],
  ['ui-sans-serif', 'ui-sans-serif'],
  ['ui-monospace', 'ui-monospace'],
  ['ui-rounded', 'ui-rounded'],
  ['emoji', 'emoji'],
  ['math', 'math'],
  ['fangsong', 'fangsong'],
  ['-apple-system', '-apple-system'],
  ['blinkmacsystemfont', 'BlinkMacSystemFont'],
]);

export const PRESET_SANS_PRIMARY = 'Figtree Variable';
export const PRESET_SANS_FALLBACKS = [
  'Noto Sans SC',
  'PingFang SC',
  'Segoe UI Variable Text',
  'Microsoft YaHei UI',
  '-apple-system',
  'BlinkMacSystemFont',
  'sans-serif',
] as const;

export const PRESET_SERIF_PRIMARY = 'Source Serif 4 Variable';
export const PRESET_SERIF_FALLBACKS = [
  'Noto Serif SC',
  'Source Han Serif SC',
  'Songti SC',
  'Georgia',
  'serif',
] as const;

export const PRESET_MONO_PRIMARY = 'JetBrains Mono Variable';
export const PRESET_MONO_FALLBACKS = [
  'Cascadia Code',
  'Fira Code',
  'Consolas',
  'monospace',
] as const;

export interface FontChainConfig {
  fontStyle: FontStyle;
  customFontFamily?: string;
  fontFallbackChain?: readonly string[];
  codeFontFamily?: string;
  codeFontFallbackChain?: readonly string[];
}

export interface ResolvedFontTokens {
  customFontFamily: string | null;
  userFontSans: string | null;
  userFontSerif: string | null;
  userFontMono: string | null;
}

export function cssFontFamily(family: string): string {
  const escaped = family.replace(/["\\\u0000-\u001f\u007f]/g, (char) =>
    '\\' + char.charCodeAt(0).toString(16) + ' '
  );
  return '"' + escaped + '"';
}

const BUNDLED_FONT_FAMILIES = new Set<string>([
  PRESET_SANS_PRIMARY.toLowerCase(),
  PRESET_SERIF_PRIMARY.toLowerCase(),
  PRESET_MONO_PRIMARY.toLowerCase(),
]);

export function isCssGenericFontFamily(family: string): boolean {
  return CSS_GENERIC_CANONICAL.has(family.trim().toLowerCase());
}

export function isBundledFontFamily(family: string): boolean {
  return BUNDLED_FONT_FAMILIES.has(family.trim().toLowerCase());
}

export function sanitizeFontFamily(value: unknown): string {
  if (typeof value !== 'string') return '';
  let clean = value
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  if (
    clean.length >= 2 &&
    ((clean.startsWith('"') && clean.endsWith('"')) ||
      (clean.startsWith("'") && clean.endsWith("'")))
  ) {
    clean = clean.slice(1, -1).trim();
  }
  if (clean.length > MAX_FONT_FAMILY_LENGTH) {
    clean = clean.slice(0, MAX_FONT_FAMILY_LENGTH).trim();
  }
  return clean;
}

export function sanitizeFontChain(
  value: unknown,
  maxLength: number = MAX_FONT_CHAIN_LENGTH
): string[] {
  if (!Array.isArray(value)) return [];
  const limit = Math.max(0, Math.floor(maxLength));
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (result.length >= limit) break;
    const clean = sanitizeFontFamily(item);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }
  return result;
}

/**
 * Parse a single font family name or a comma-separated CSS font stack input
 * (respecting quoted segments such as `"Font, Name", 'Noto Sans SC'`).
 */
export function parseFontChainInput(
  raw: string,
  maxLength: number = MAX_FONT_CHAIN_LENGTH
): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (ch === '\\' && i + 1 < raw.length) {
        current += raw[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && current.trim() === '') {
      quote = ch;
      continue;
    }
    if (ch === ',') {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return sanitizeFontChain(parts, maxLength);
}

export function formatCssFontFamilyItem(family: string): string {
  const clean = sanitizeFontFamily(family);
  if (!clean) return '';
  const generic = CSS_GENERIC_CANONICAL.get(clean.toLowerCase());
  if (generic) return generic;
  return cssFontFamily(clean);
}

export function buildCssFontStack(families: readonly string[]): string {
  const formatted: string[] = [];
  const seen = new Set<string>();
  for (const raw of families) {
    const clean = sanitizeFontFamily(raw);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const token = formatCssFontFamilyItem(clean);
    if (token) formatted.push(token);
  }
  return formatted.join(', ');
}

const VALID_FONT_STYLES = new Set<FontStyle>([
  'editorial',
  'serif',
  'sans',
  'system',
  'custom',
]);

export function normalizeFontStyle(value: unknown): FontStyle {
  return typeof value === 'string' && VALID_FONT_STYLES.has(value as FontStyle)
    ? (value as FontStyle)
    : 'editorial';
}

export function resolveDocumentFontTokens(config: FontChainConfig): ResolvedFontTokens {
  const fontStyle = normalizeFontStyle(config.fontStyle);
  const customPrimary = sanitizeFontFamily(config.customFontFamily);
  const proseFallbacks = sanitizeFontChain(config.fontFallbackChain);
  const codePrimary = sanitizeFontFamily(config.codeFontFamily);
  const codeFallbacks = sanitizeFontChain(config.codeFontFallbackChain);

  let customFontFamily: string | null = null;
  let userFontSans: string | null = null;
  let userFontSerif: string | null = null;

  if (fontStyle === 'custom') {
    const customList = [customPrimary, ...proseFallbacks].filter(Boolean);
    customFontFamily = customList.length > 0 ? buildCssFontStack(customList) : null;
  } else if (fontStyle === 'system') {
    if (proseFallbacks.length > 0) {
      userFontSans = buildCssFontStack(['system-ui', ...proseFallbacks, 'sans-serif']);
    }
  } else {
    // Preset modes: editorial | serif | sans
    // Place user fallback fonts immediately after the bundled Latin font so they take over CJK/missing glyphs.
    if (proseFallbacks.length > 0) {
      userFontSans = buildCssFontStack([
        PRESET_SANS_PRIMARY,
        ...proseFallbacks,
        ...PRESET_SANS_FALLBACKS,
      ]);
      userFontSerif = buildCssFontStack([
        PRESET_SERIF_PRIMARY,
        ...proseFallbacks,
        ...PRESET_SERIF_FALLBACKS,
      ]);
    }
  }

  let userFontMono: string | null = null;
  if (codePrimary) {
    userFontMono = buildCssFontStack([
      codePrimary,
      ...codeFallbacks,
      PRESET_MONO_PRIMARY,
      'monospace',
    ]);
  } else if (codeFallbacks.length > 0) {
    userFontMono = buildCssFontStack([
      PRESET_MONO_PRIMARY,
      ...codeFallbacks,
      ...PRESET_MONO_FALLBACKS,
    ]);
  }

  return {
    customFontFamily,
    userFontSans,
    userFontSerif,
    userFontMono,
  };
}

export function applyDocumentFontTokens(
  root: HTMLElement,
  config: FontChainConfig
): ResolvedFontTokens {
  const safeStyle = normalizeFontStyle(config.fontStyle);
  root.dataset.font = safeStyle;
  const tokens = resolveDocumentFontTokens({ ...config, fontStyle: safeStyle });

  const pairs: Array<[string, string | null]> = [
    ['--custom-font-family', tokens.customFontFamily],
    ['--user-font-sans', tokens.userFontSans],
    ['--user-font-serif', tokens.userFontSerif],
    ['--user-font-mono', tokens.userFontMono],
  ];

  for (const [prop, value] of pairs) {
    if (value) {
      root.style.setProperty(prop, value);
    } else {
      root.style.removeProperty(prop);
    }
  }

  return tokens;
}

export function buildExportFontStyleDeclarations(config: FontChainConfig): string {
  const tokens = resolveDocumentFontTokens(config);
  const decls: string[] = [];
  if (tokens.customFontFamily) decls.push(`--custom-font-family: ${tokens.customFontFamily}`);
  if (tokens.userFontSans) decls.push(`--user-font-sans: ${tokens.userFontSans}`);
  if (tokens.userFontSerif) decls.push(`--user-font-serif: ${tokens.userFontSerif}`);
  if (tokens.userFontMono) decls.push(`--user-font-mono: ${tokens.userFontMono}`);
  return decls.join('; ');
}

export function getFontSettingsKey(config: FontChainConfig): string {
  return JSON.stringify([
    normalizeFontStyle(config.fontStyle),
    sanitizeFontFamily(config.customFontFamily),
    sanitizeFontChain(config.fontFallbackChain),
    sanitizeFontFamily(config.codeFontFamily),
    sanitizeFontChain(config.codeFontFallbackChain),
  ]);
}
