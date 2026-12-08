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
 * Blocks all network requests (http:, https:, ws:, wss:, ftp:, etc.) and remote UNC file://
 * hosts so exporting a Markdown document never leaks silent network beacons or SMB credentials.
 */
function isAllowedExportUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    const proto = parsed.protocol.toLowerCase();
    if (!ALLOWED_EXPORT_PROTOCOLS.has(proto)) return false;
    if (proto === 'file:') {
      if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') {
        return false;
      }
      // Block 4-slash/backslash Windows UNC forms like file:////evil/share, file://\\evil\share,
      // and percent-encoded file:///%5C%5Cevil%5Cshare where WHATWG URL leaves hostname empty.
      if (parsed.pathname.startsWith('//')) return false;
      let decodedPath;
      try {
        decodedPath = decodeURIComponent(parsed.pathname);
      } catch {
        return false;
      }
      if (/^\/?[\\/]{2}/.test(decodedPath)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Strips all inline on* event handler attributes from an HTML opening tag while preserving
 * quoted attribute values (so benign text like title="click onClick=foo" is untouched and
 * multiple handlers on the same tag are all removed).
 */
function stripInlineEventHandlersFromTag(openTag) {
  const tagHeaderMatch = openTag.match(/^<([a-zA-Z][^\s/>]*)/);
  if (!tagHeaderMatch) return openTag;

  const isSelfClosing = /\/\s*>$/.test(openTag);
  const bodyStart = tagHeaderMatch[0].length;
  const bodyEnd = isSelfClosing ? openTag.replace(/\/\s*>$/, '').length : openTag.length - 1;
  const attrSlice = openTag.slice(bodyStart, bodyEnd);
  if (!/\bon[a-zA-Z]+\s*=/i.test(attrSlice)) {
    return openTag;
  }

  let out = `<${tagHeaderMatch[1]}`;
  let i = 0;
  const len = attrSlice.length;

  while (i < len) {
    // Capture whitespace between attributes
    const wsStart = i;
    while (i < len && /\s/.test(attrSlice[i])) i++;
    const ws = attrSlice.slice(wsStart, i);
    if (i >= len) break;

    // Read attribute name
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(attrSlice[i])) i++;
    const name = attrSlice.slice(nameStart, i);
    if (!name) {
      out += ws + attrSlice[i];
      i++;
      continue;
    }

    // Optional whitespace before '='
    const afterName = i;
    while (i < len && /\s/.test(attrSlice[i])) i++;

    let rawAttr = name;
    if (i < len && attrSlice[i] === '=') {
      i++; // consume '='
      while (i < len && /\s/.test(attrSlice[i])) i++;
      if (i < len && (attrSlice[i] === '"' || attrSlice[i] === "'")) {
        const quote = attrSlice[i++];
        while (i < len && attrSlice[i] !== quote) i++;
        if (i < len && attrSlice[i] === quote) i++;
      } else {
        while (i < len && !/[\s>]/.test(attrSlice[i])) i++;
      }
      rawAttr = attrSlice.slice(nameStart, i);
    } else {
      i = afterName;
    }

    if (/^on[a-zA-Z]+$/i.test(name)) {
      continue;
    }
    out += `${ws || ' '}${rawAttr}`;
  }

  return `${out}${isSelfClosing ? ' />' : '>'}`;
}

/**
 * Scans HTML skipping raw-text <style> blocks and strips inline on* event handlers from all tags.
 */
function stripAllInlineEventHandlers(html) {
  let result = '';
  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      result += html.slice(i);
      break;
    }
    result += html.slice(i, lt);

    // Preserve HTML comments verbatim
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4);
      if (endComment === -1) {
        result += html.slice(lt);
        break;
      }
      result += html.slice(lt, endComment + 3);
      i = endComment + 3;
      continue;
    }

    // Preserve <style>...</style> contents verbatim
    if (/^<style(?:\s|>|\/)/i.test(html.slice(lt))) {
      const closeStyle = html.slice(lt).search(/<\/style\s*>/i);
      if (closeStyle === -1) {
        result += html.slice(lt);
        break;
      }
      const endPos = lt + closeStyle + html.slice(lt + closeStyle).indexOf('>') + 1;
      result += html.slice(lt, endPos);
      i = endPos;
      continue;
    }

    // Find end of tag respecting quoted attribute values
    let j = lt + 1;
    let quote = null;
    while (j < len) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j++;
    }

    if (j >= len) {
      result += html.slice(lt);
      break;
    }

    const tag = html.slice(lt, j + 1);
    if (/^<[a-zA-Z]/.test(tag)) {
      result += stripInlineEventHandlersFromTag(tag);
    } else {
      result += tag;
    }
    i = j + 1;
  }

  return result;
}

/**
 * Main-process belt-and-suspenders guard applied right before writing temp HTML for export:pdf / export:png.
 * Strips active/embedded elements (script, iframe, object, embed, base), removes any caller-supplied
 * CSP meta tags, strips all inline on* event handlers, and enforces Folio's strict offline CSP inside <head>.
 */
function hardenExportHtmlForWindow(html) {
  if (typeof html !== 'string') return '';

  let cleaned = html
    // Strip paired dangerous tags (including multiline content)
    .replace(/<\s*(script|iframe|object|applet)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    // Strip self-closing or unclosed dangerous tags
    .replace(/<\s*(script|iframe|object|embed|applet|base)\b[^>]*\/?\s*>/gi, '')
    // Strip any existing Content-Security-Policy meta tag so callers cannot weaken policy
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, '');

  cleaned = stripAllInlineEventHandlers(cleaned);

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
