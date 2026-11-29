import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function roundedRectSDF(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function renderFolioIconPng(size, macSquirclePadding = false) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = size / 256;
  const padScale = macSquirclePadding ? 0.88 : 1; // Authentic Apple HIG Dock optical margin

  function setPixel(x, y, r, g, b, a) {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    const idx = (y * size + x) * 4;
    const srcA = a / 255;
    const dstA = rgba[idx + 3] / 255;
    const outA = srcA + dstA * (1 - srcA);
    if (outA <= 0) return;
    rgba[idx] = Math.round((r * srcA + rgba[idx] * dstA * (1 - srcA)) / outA);
    rgba[idx + 1] = Math.round((g * srcA + rgba[idx + 1] * dstA * (1 - srcA)) / outA);
    rgba[idx + 2] = Math.round((b * srcA + rgba[idx + 2] * dstA * (1 - srcA)) / outA);
    rgba[idx + 3] = Math.round(outA * 255);
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = ((x + 0.5) / scale - 128) / padScale + 128;
      const v = ((y + 0.5) / scale - 128) / padScale + 128;

      // 1. Rounded squircle tile (warm terracotta gradient)
      const dTile = roundedRectSDF(u, v, 128, 128, 114, 114, 54) * scale * padScale;
      if (dTile < 1.2) {
        const cov = Math.max(0, Math.min(1, 0.5 - dTile));
        const t = Math.max(0, Math.min(1, (u * 0.35 + v * 0.65) / 256));
        const r = Math.round(224 - t * 24);
        const g = Math.round(126 - t * 24);
        const b = Math.round(93 - t * 22);
        setPixel(x, y, r, g, b, Math.round(cov * 255));
      }

      // 2. Inner warm alabaster folio sheet
      const dPage = roundedRectSDF(u, v, 128, 128, 66, 76, 18) * scale * padScale;
      if (dPage < 1.2) {
        const cov = Math.max(0, Math.min(1, 0.5 - dPage));
        setPixel(x, y, 250, 249, 245, Math.round(cov * 248));
      }

      // 3. Minimal editorial text lines + terracotta spark accent inside sheet
      const dAccentLine = roundedRectSDF(u, v, 114, 88, 30, 5.5, 5.5) * scale * padScale;
      if (dAccentLine < 1.0) {
        const cov = Math.max(0, Math.min(1, 0.5 - dAccentLine));
        setPixel(x, y, 217, 119, 87, Math.round(cov * 255));
      }

      const lines = [
        { cx: 128, cy: 118, hw: 44, hh: 4.5 },
        { cx: 128, cy: 140, hw: 44, hh: 4.5 },
        { cx: 116, cy: 162, hw: 32, hh: 4.5 },
      ];
      for (const ln of lines) {
        const dl = roundedRectSDF(u, v, ln.cx, ln.cy, ln.hw, ln.hh, 4.5) * scale * padScale;
        if (dl < 1.0) {
          const cov = Math.max(0, Math.min(1, 0.5 - dl));
          setPixel(x, y, 74, 69, 61, Math.round(cov * 220));
        }
      }
    }
  }

  const rawRows = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    rawRows[y * (size * 4 + 1)] = 0;
    rgba.copy(rawRows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(rawRows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const png256 = renderFolioIconPng(256, false);
const pngMac1024 = renderFolioIconPng(1024, true);

const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0);
icoHeader.writeUInt16LE(1, 2);
icoHeader.writeUInt16LE(1, 4);

const icoEntry = Buffer.alloc(16);
icoEntry[0] = 0;
icoEntry[1] = 0;
icoEntry[2] = 0;
icoEntry[3] = 0;
icoEntry.writeUInt16LE(1, 4);
icoEntry.writeUInt16LE(32, 6);
icoEntry.writeUInt32LE(png256.length, 8);
icoEntry.writeUInt32LE(22, 12);

const ico = Buffer.concat([icoHeader, icoEntry, png256]);

const outDir = path.resolve('build');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), png256);
fs.writeFileSync(path.join(outDir, 'icon-mac.png'), pngMac1024);
fs.writeFileSync(path.join(outDir, 'icon.ico'), ico);
console.log('Generated build/icon.png (256px), build/icon-mac.png (1024px), and build/icon.ico');
