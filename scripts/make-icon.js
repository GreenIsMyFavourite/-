'use strict';

/**
 * 生成应用图标（不依赖任何第三方库）：build/icon.png（512）与 build/icon.ico（多尺寸）。
 * 图形：蓝紫渐变圆角方块 + 白色下载箭头与托盘。
 * 用法：node scripts/make-icon.js
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const OUT_DIR = path.resolve(__dirname, '..', 'build');
const VIEW = 512;

function clamp01(v) {
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

function inTriangle(x, y, ax, ay, bx, by, cx, cy) {
  const d1 = (x - bx) * (ay - by) - (ax - bx) * (y - by);
  const d2 = (x - cx) * (by - cy) - (bx - cx) * (y - cy);
  const d3 = (x - ax) * (cy - ay) - (cx - ax) * (y - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

// 返回 [r,g,b,a]（0-255）
function shade(px, py, scale) {
  const x = px * scale;
  const y = py * scale;
  if (!inRoundRect(x, y, 12, 12, 500, 500, 108)) return [0, 0, 0, 0];

  // 背景渐变：#2563eb → #7c3aed，带一点左上高光
  const t = clamp01((x * 0.28 + y * 0.72 - 12) / 488);
  const top = [37, 99, 235];
  const bottom = [124, 58, 237];
  let r = top[0] + (bottom[0] - top[0]) * t;
  let g = top[1] + (bottom[1] - top[1]) * t;
  let b = top[2] + (bottom[2] - top[2]) * t;
  const highlight = clamp01(1 - Math.hypot(x - 130, y - 90) / 320) * 0.16;
  r += (255 - r) * highlight;
  g += (255 - g) * highlight;
  b += (255 - b) * highlight;

  // 白色图形：箭杆 + 箭头 + 托盘
  const stem = inRoundRect(x, y, 230, 104, 282, 304, 16);
  const head = inTriangle(x, y, 184, 282, 328, 282, 256, 390);
  const outerTray = inRoundRect(x, y, 152, 300, 360, 452, 42);
  const innerTray = inRoundRect(x, y, 186, 220, 326, 418, 20);
  const tray = outerTray && y >= 334 && !innerTray;
  const white = stem || head || tray;

  if (white) return [246, 249, 255, 255];
  return [Math.round(r), Math.round(g), Math.round(b), 255];
}

function render(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const scale = VIEW / size;
  const samples = size >= 128 ? 3 : 4;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let ar = 0;
      let ag = 0;
      let ab = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const fx = px + (sx + 0.5) / samples;
          const fy = py + (sy + 0.5) / samples;
          const c = shade(fx, fy, scale);
          if (c[3]) {
            ar += c[0];
            ag += c[1];
            ab += c[2];
            a += 1;
          }
        }
      }
      const total = samples * samples;
      const idx = (py * size + px) * 4;
      if (a > 0) {
        pixels[idx] = Math.round(ar / a);
        pixels[idx + 1] = Math.round(ag / a);
        pixels[idx + 2] = Math.round(ab / a);
        pixels[idx + 3] = Math.round((a / total) * 255);
      }
      r += 0; g += 0; b += 0;
    }
  }
  return pixels;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, rgba) {
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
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
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  entries.forEach((entry, i) => {
    const base = i * 16;
    dir[base] = entry.size >= 256 ? 0 : entry.size;
    dir[base + 1] = entry.size >= 256 ? 0 : entry.size;
    dir[base + 2] = 0;
    dir[base + 3] = 0;
    dir.writeUInt16LE(1, base + 4);
    dir.writeUInt16LE(32, base + 6);
    dir.writeUInt32LE(entry.png.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += entry.png.length;
  });
  return Buffer.concat([header, dir, ...entries.map((entry) => entry.png)]);
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const png512 = encodePng(512, render(512));
  fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), png512);
  const sizes = [256, 128, 64, 48, 32, 16];
  const entries = sizes.map((size) => ({ size, png: encodePng(size, render(size)) }));
  fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), encodeIco(entries));
  process.stdout.write(`[make-icon] 已生成 build/icon.png（${png512.length} 字节）与 build/icon.ico（${sizes.join('/')}）\n`);
}

main();
