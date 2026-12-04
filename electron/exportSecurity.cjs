'use strict';

/**
 * Defense-in-depth security helpers for Folio's hidden PDF/PNG export windows.
 * Pure Node.js (zero external dependencies) so it can be required inside packaged Electron main.
 */

const ALLOWED_EXPORT_PROTOCOLS = new Set(['file:', 'data:', 'blob:']);

const EXPORT_WINDOW_CSP =
  "default-src 'none'; " +
  "style-src 'unsafe-inline'; " +
  'img-src file: data: blob:; ' +
  'font-src file: data:; ' +
  "script-src 'none'; " +
  "object-src 'none'; " +
  "frame-src 'none'; " +
  "child-src 'none'; " +
  "connect-src 'none'; " +
  "media-src 'none'; " +
  "base-uri 'none'; " +
  "form-action 'none';";

/**
 * Returns true only for local offline schemes allowed inside the isolated export session.
 * Blocks all network requests (http:, https:, ws:, wss:, ftp:, etc.) so exporting a Markdown
 * document with external image URLs never leaks silent network beacons.
 */
function isAllowedExportUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    return ALLOWED_EXPORT_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Main-process belt-and-suspenders guard applied right before writing temp HTML for export:pdf / export:png.
 * Strips active/embedded elements (script, iframe, object, embed, base), removes any caller-supplied
 * CSP meta tags, and enforces Folio's strict offline CSP inside <head>.
 */
function hardenExportHtmlForWindow(html) {
  if (typeof html !== 'string') return '';

  let cleaned = html
    // Strip paired dangerous tags (including multiline content)
    .replace(/<\s*(script|iframe|object|applet)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    // Strip self-closing or unclosed dangerous tags
    .replace(/<\s*(script|iframe|object|embed|applet|base)\b[^>]*\/?\s*>/gi, '')
    // Strip any existing Content-Security-Policy meta tag so callers cannot weaken policy
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '')
    // Strip inline on* event handler attributes outside <style> blocks
    .replace(/(<[a-zA-Z][^\s/>]*\b[^>]*?)\s+on[a-zA-Z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '$1');

  const cspTag = `<meta http-equiv="Content-Security-Policy" content="${EXPORT_WINDOW_CSP}" />`;
  if (/<head\b[^>]*>/i.test(cleaned)) {
    cleaned = cleaned.replace(/<head\b[^>]*>/i, (match) => `${match}\n  ${cspTag}`);
  } else {
    cleaned = `${cspTag}\n${cleaned}`;
  }

  return cleaned;
}

module.exports = {
  EXPORT_WINDOW_CSP,
  isAllowedExportUrl,
  hardenExportHtmlForWindow,
};
