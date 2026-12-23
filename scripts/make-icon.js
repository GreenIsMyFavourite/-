'use strict';

/**
 * 生成应用图标（不依赖任何第三方库）：build/icon.png（512）、build/icon.ico（多尺寸）与 build/icon.svg。
 * 图形：墨黑圆角底 + 暖白取景框四角 + 朱砂橙播放三角 + 金色星点（“框住画面、收入本地”）。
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

function mix(a, b, t) {
  const k = clamp01(t);
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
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

function distSeg(x, y, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = x - ax;
  const wy = y - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 0 ? clamp01((wx * vx + wy * vy) / len2) : 0;
  return Math.hypot(x - (ax + vx * t), y - (ay + vy * t));
}

// 三角形近似有向距离（内部为负）
function sdTriangle(x, y, ax, ay, bx, by, cx, cy) {
  const d = Math.min(
    distSeg(x, y, ax, ay, bx, by),
    distSeg(x, y, bx, by, cx, cy),
    distSeg(x, y, cx, cy, ax, ay),
  );
  return inTriangle(x, y, ax, ay, bx, by, cx, cy) ? -d : d;
}

// 圆角三角形：把内缩后的三角形按半径 R 外扩（边位置不变、三个角变圆）
const PLAY_CORNERS = [
  [230, 190], [230, 322], [342, 256],
];
const PLAY_INCENTER = [266.4, 256];
const PLAY_INRADIUS = 34.2;
const PLAY_ROUND = 17;
const PLAY_K = 1 - PLAY_ROUND / PLAY_INRADIUS;
const PLAY_SHRUNK = PLAY_CORNERS.map(([px, py]) => [
  PLAY_INCENTER[0] + (px - PLAY_INCENTER[0]) * PLAY_K,
  PLAY_INCENTER[1] + (py - PLAY_INCENTER[1]) * PLAY_K,
]);

function inPlay(x, y) {
  return sdTriangle(x, y, ...PLAY_SHRUNK[0], ...PLAY_SHRUNK[1], ...PLAY_SHRUNK[2]) <= PLAY_ROUND;
}

// 取景框四角括号：圆角矩形环，只保留四个角
const FRAME = { x0: 110, y0: 132, x1: 402, y1: 380, r: 46, t: 32, arm: 82 };
function inBracket(x, y) {
  const f = FRAME;
  if (!inRoundRect(x, y, f.x0, f.y0, f.x1, f.y1, f.r)) return false;
  if (inRoundRect(x, y, f.x0 + f.t, f.y0 + f.t, f.x1 - f.t, f.y1 - f.t, f.r - f.t + 4)) return false;
  const cx0 = f.x0 + f.arm;
  const cx1 = f.x1 - f.arm;
  const cy0 = f.y0 + f.arm;
  const cy1 = f.y1 - f.arm;
  return (x <= cx0 || x >= cx1) && (y <= cy0 || y >= cy1);
}

// 四角星点（金色）
function inSpark(x, y) {
  const dx = Math.abs(x - 407) / 40;
  const dy = Math.abs(y - 117) / 40;
  if (dx > 1 || dy > 1) return false;
  return Math.pow(dx, 0.58) + Math.pow(dy, 0.58) <= 1;
}

// 返回 [r,g,b,a]（0-255）
function shade(px, py) {
  const x = px;
  const y = py;
  if (!inRoundRect(x, y, 16, 16, 496, 496, 116)) return [0, 0, 0, 0];

  // 墨色底：左上炭黑 → 右下近黑，叠一点朱砂暖光与顶部柔光
  const baseT = clamp01((x * 0.35 + y * 0.65 - 16) / 480);
  let rgb = mix([38, 33, 28], [11, 10, 8], baseT);
  const emberGlow = clamp01(1 - Math.hypot(x - 440, y - 452) / 330);
  rgb = mix(rgb, [255, 107, 53], emberGlow * emberGlow * 0.16);
  const topGlow = clamp01(1 - Math.hypot(x - 126, y - 74) / 300);
  rgb = mix(rgb, [255, 236, 210], topGlow * topGlow * 0.07);

  // 细描边：靠近外沿的一圈暖白高光
  const edgeOuter = inRoundRect(x, y, 16, 16, 496, 496, 116);
  const edgeInner = inRoundRect(x, y, 21, 21, 491, 491, 111);
  if (edgeOuter && !edgeInner) rgb = mix(rgb, [255, 238, 214], 0.16);

  // 取景框四角（暖白，带轻微上下渐变）
  if (inBracket(x, y)) {
    const t = clamp01((y - 132) / 248);
    rgb = mix([252, 244, 230], [226, 212, 190], t * 0.55);
  }

  // 播放三角（朱砂橙渐变 + 顶部内高光）
  if (inPlay(x, y)) {
    const t = clamp01((y - 190) / 132);
    rgb = mix([255, 142, 82], [238, 76, 34], t);
    if (y < 236 && inPlay(x - 2, y + 3)) rgb = mix(rgb, [255, 196, 150], 0.28);
  }

  // 金色星点
  if (inSpark(x, y)) {
    const t = clamp01((y - 77) / 80);
    rgb = mix([255, 219, 139], [255, 170, 54], t);
  }

  return [Math.round(rgb[0]), Math.round(rgb[1]), Math.round(rgb[2]), 255];
}

function render(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const scale = VIEW / size;
  const samples = size >= 128 ? 3 : 5;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let a = 0;
      let ar = 0;
      let ag = 0;
      let ab = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const fx = (px + (sx + 0.5) / samples) * scale;
          const fy = (py + (sy + 0.5) / samples) * scale;
          const c = shade(fx, fy);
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

// 经典 32bpp BMP/DIB 图标帧（自下而上 BGRA + 1bpp AND 掩码）。
// Windows 外壳对 16–128px 小尺寸只稳定识别 DIB 帧，PNG 帧仅用于 256px。
function encodeDib(size, rgba) {
  const xorSize = size * size * 4;
  const maskStride = Math.ceil(size / 32) * 4;
  const maskSize = maskStride * size;
  const out = Buffer.alloc(40 + xorSize + maskSize);
  out.writeUInt32LE(40, 0); // biSize
  out.writeInt32LE(size, 4); // biWidth
  out.writeInt32LE(size * 2, 8); // biHeight（XOR + AND）
  out.writeUInt16LE(1, 12); // biPlanes
  out.writeUInt16LE(32, 14); // biBitCount
  out.writeUInt32LE(0, 16); // biCompression = BI_RGB
  out.writeUInt32LE(xorSize + maskSize, 20); // biSizeImage
  let p = 40;
  for (let y = size - 1; y >= 0; y -= 1) {
    for (let x = 0; x < size; x += 1) {
      const s = (y * size + x) * 4;
      out[p] = rgba[s + 2];
      out[p + 1] = rgba[s + 1];
      out[p + 2] = rgba[s];
      out[p + 3] = rgba[s + 3];
      p += 4;
    }
  }
  let m = 40 + xorSize;
  for (let y = size - 1; y >= 0; y -= 1) {
    for (let x = 0; x < size; x += 1) {
      const alpha = rgba[(y * size + x) * 4 + 3];
      if (alpha < 8) out[m + (x >> 3)] |= 0x80 >> (x & 7);
    }
    m += maskStride;
  }
  return out;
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
    const data = entry.data || entry.png;
    dir[base] = entry.size >= 256 ? 0 : entry.size;
    dir[base + 1] = entry.size >= 256 ? 0 : entry.size;
    dir[base + 2] = 0;
    dir[base + 3] = 0;
    dir.writeUInt16LE(1, base + 4);
    dir.writeUInt16LE(32, base + 6);
    dir.writeUInt32LE(data.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += data.length;
  });
  return Buffer.concat([header, dir, ...entries.map((entry) => entry.data || entry.png)]);
}

// 与位图同构的矢量版（界面内联/文档复用）
const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2=".65" y2="1">
      <stop offset="0" stop-color="#26211c"/>
      <stop offset="1" stop-color="#0b0a08"/>
    </linearGradient>
    <radialGradient id="glow" cx=".86" cy=".88" r=".58">
      <stop offset="0" stop-color="#ff6b35" stop-opacity=".28"/>
      <stop offset="1" stop-color="#ff6b35" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="play" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ff8e52"/>
      <stop offset="1" stop-color="#ee4c22"/>
    </linearGradient>
    <linearGradient id="cream" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fcf4e6"/>
      <stop offset="1" stop-color="#e2d4be"/>
    </linearGradient>
    <linearGradient id="star" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffdb8b"/>
      <stop offset="1" stop-color="#ffaa36"/>
    </linearGradient>
  </defs>
  <rect x="16" y="16" width="480" height="480" rx="116" fill="url(#bg)"/>
  <rect x="16" y="16" width="480" height="480" rx="116" fill="url(#glow)"/>
  <rect x="18" y="18" width="476" height="476" rx="114" fill="none" stroke="#ffeed6" stroke-opacity=".16" stroke-width="4"/>
  <g fill="none" stroke="url(#cream)" stroke-width="32" stroke-linecap="round" stroke-linejoin="round">
    <path d="M192 164H156a46 46 0 0 0-46 46v64"/>
    <path d="M320 164h36a46 46 0 0 1 46 46v64"/>
    <path d="M192 348h-36a46 46 0 0 1-46-46v-54"/>
    <path d="M320 348h36a46 46 0 0 0 46-46v-54"/>
  </g>
  <path d="M243 203.5c0-11.8 12.8-19.2 23-13.3l78.6 45.4c10.2 5.9 10.2 20.6 0 26.5L266 307.5c-10.2 5.9-23-1.5-23-13.3z" fill="url(#play)"/>
  <path d="M407 77c2 18.6 5.4 22 24 24-18.6 2-22 5.4-24 24-2-18.6-5.4-22-24-24 18.6-2 22-5.4 24-24z" fill="url(#star)"/>
</svg>
`;

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const png512 = encodePng(512, render(512));
  fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), png512);
  const sizes = [256, 128, 64, 48, 32, 16];
  const entries = sizes.map((size) => {
    const rgba = render(size);
    return { size, data: size >= 256 ? encodePng(size, rgba) : encodeDib(size, rgba) };
  });
  fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), encodeIco(entries));
  fs.writeFileSync(path.join(OUT_DIR, 'icon.svg'), ICON_SVG);
  process.stdout.write(`[make-icon] 已生成 build/icon.png（${png512.length} 字节）、build/icon.ico（${sizes.join('/')}）与 build/icon.svg\n`);
}

main();
