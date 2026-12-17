'use strict';

/**
 * 生成应用图标（无第三方依赖，纯 Node 绘制并编码 PNG / ICO / ICNS）
 *   build/icon.png        512x512
 *   build/icon.ico        16, 24, 32, 48, 64, 128, 256
 *   build/icon.icns       32, 64, 128, 256, 512, 1024
 *   build/icons/<N>x<N>.png   Linux 图标目录
 *
 * 用法：npm run icons
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const root = path.join(__dirname, '..');
const buildDir = path.join(root, 'build');
const linuxDir = path.join(buildDir, 'icons');
fs.mkdirSync(linuxDir, { recursive: true });

/* ------------------------------ PNG 编码 ------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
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

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

/* ------------------------------ 图形绘制 ------------------------------ */

const clamp01 = (v) => Math.max(0, Math.min(1, v));

function insideRoundRect(x, y, left, top, right, bottom, radius) {
  if (x < left || x > right || y < top || y > bottom) return false;
  const rx = Math.min(Math.max(x, left + radius), right - radius);
  const ry = Math.min(Math.max(y, top + radius), bottom - radius);
  const dx = x - rx;
  const dy = y - ry;
  return dx * dx + dy * dy <= radius * radius;
}

/** 单个采样点的颜色混合（预乘前直接按 alpha 混合），返回 [r,g,b,a]（0..1） */
function shadeAt(x, y, size) {
  const s = size / 512;
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;

  const over = (cr, cg, cb, ca) => {
    if (ca <= 0) return;
    const outA = ca + a * (1 - ca);
    if (outA <= 0) return;
    r = (cr * ca + r * a * (1 - ca)) / outA;
    g = (cg * ca + g * a * (1 - ca)) / outA;
    b = (cb * ca + b * a * (1 - ca)) / outA;
    a = outA;
  };

  // 1) 圆角渐变背景
  if (insideRoundRect(x, y, 10 * s, 10 * s, 502 * s, 502 * s, 118 * s)) {
    const t = clamp01((x + y - 20 * s) / (984 * s));
    const cr = (0x5d + (0x2a - 0x5d) * t) / 255;
    const cg = (0x94 + (0x5d - 0x94) * t) / 255;
    const cb = (0xff + (0xe0 - 0xff) * t) / 255;
    over(cr, cg, cb, 1);
  }

  // 2) 白色文档页（右上角被斜切）
  const cut = x > 284 * s && y < 206 * s && y - 134 * s > x - 284 * s;
  if (!cut && insideRoundRect(x, y, 166 * s, 134 * s, 358 * s, 382 * s, 24 * s)) {
    over(0.985, 0.99, 1, 1);
  }

  // 3) 折角处的白色折线（L 形）
  const lw = 8.5 * s;
  const inV = Math.abs(x - 288 * s) <= lw && y >= 146 * s && y <= 205 * s;
  const inH = Math.abs(y - 202 * s) <= lw && x >= 288 * s && x <= 352 * s;
  if (inV || inH) over(1, 1, 1, 0.98);

  // 4) 文档上的两条内容线
  const lineColor = [0x2f / 255, 0x63 / 255, 0xe6 / 255];
  if (insideRoundRect(x, y, 197 * s, 262 * s, 305 * s, 284 * s, 11 * s)) {
    over(lineColor[0], lineColor[1], lineColor[2], 1);
  }
  if (insideRoundRect(x, y, 197 * s, 308 * s, 273 * s, 330 * s, 11 * s)) {
    over(lineColor[0], lineColor[1], lineColor[2], 1);
  }

  return [r, g, b, a];
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const ss = size <= 64 ? 4 : size <= 256 ? 3 : 2;
  const samples = ss * ss;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const x = px + (sx + 0.5) / ss;
          const y = py + (sy + 0.5) / ss;
          const c = shadeAt(x, y, size);
          // 预乘累加后还原，避免边缘出现暗边
          r += c[0] * c[3];
          g += c[1] * c[3];
          b += c[2] * c[3];
          a += c[3];
        }
      }
      const idx = (py * size + px) * 4;
      const alpha = a / samples;
      if (alpha > 0.0001) {
        rgba[idx] = Math.round(clamp01(r / a) * 255);
        rgba[idx + 1] = Math.round(clamp01(g / a) * 255);
        rgba[idx + 2] = Math.round(clamp01(b / a) * 255);
        rgba[idx + 3] = Math.round(clamp01(alpha) * 255);
      }
    }
  }
  return rgba;
}

const pngCache = new Map();
function pngOf(size) {
  if (!pngCache.has(size)) pngCache.set(size, encodePng(size, size, renderIcon(size)));
  return pngCache.get(size);
}

/* ------------------------------ ICO / ICNS ------------------------------ */

function buildIco(sizes) {
  const images = sizes.map((s) => ({ size: s, data: pngOf(s) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + images.length * 16;
  for (const img of images) {
    const e = Buffer.alloc(16);
    e[0] = img.size >= 256 ? 0 : img.size;
    e[1] = img.size >= 256 ? 0 : img.size;
    e[2] = 0;
    e[3] = 0;
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(img.data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += img.data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

function buildIcns(entries) {
  const chunks = entries.map(({ type, size }) => {
    const data = pngOf(size);
    const head = Buffer.alloc(8);
    head.write(type, 0, 'ascii');
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  });
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'ascii');
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

/* ------------------------------ 输出 ------------------------------ */

const sizesForPng = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
for (const s of sizesForPng) pngOf(s);

fs.writeFileSync(path.join(buildDir, 'icon.png'), pngOf(512));
fs.writeFileSync(path.join(buildDir, 'icon.ico'), buildIco([16, 24, 32, 48, 64, 128, 256]));
fs.writeFileSync(
  path.join(buildDir, 'icon.icns'),
  buildIcns([
    { type: 'ic11', size: 32 },
    { type: 'ic12', size: 64 },
    { type: 'ic07', size: 128 },
    { type: 'ic08', size: 256 },
    { type: 'ic09', size: 512 },
    { type: 'ic10', size: 1024 }
  ])
);
for (const s of [16, 32, 48, 64, 128, 256, 512, 1024]) {
  fs.writeFileSync(path.join(linuxDir, `${s}x${s}.png`), pngOf(s));
}
fs.writeFileSync(path.join(buildDir, 'icon-256.png'), pngOf(256));

console.log('icons generated:');
console.log('  build/icon.png   512x512');
console.log('  build/icon.ico   16,24,32,48,64,128,256');
console.log('  build/icon.icns  32,64,128,256,512,1024');
console.log('  build/icons/*.png');
