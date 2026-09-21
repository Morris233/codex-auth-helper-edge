/**
 * make-icons.mjs — 生成扩展图标（纯 Node，零依赖）
 *
 * 用有符号距离场（SDF）+ 4×4 超采样自己光栅化，再用 node:zlib 手写 PNG chunk。
 * 这样仓库里不需要引入 canvas / sharp 这类原生依赖，clone 下来 node scripts/make-icons.mjs 就能重建图标。
 *
 *   node scripts/make-icons.mjs
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(HERE, '../extension/icons');
const SIZES = [16, 48, 128];
const SUPERSAMPLE = 4;

const TILE = [11, 17, 32];
const KEY = [240, 253, 250];

/* ---------------- SDF ---------------- */

function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return outside + inside - r;
}

function sdCapsule(px, py, ax, ay, bx, by, r) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom === 0 ? 0 : Math.max(0, Math.min(1, (pax * bax + pay * bay) / denom));
  return Math.hypot(pax - bax * h, pay - bay * h) - r;
}

/* ---------------- 图形定义（归一化坐标 0..1） ---------------- */

const KEY_CY = 0.485;

const insideTile = (x, y) => sdRoundRect(x, y, 0.5, 0.5, 0.47, 0.47, 0.225) <= 0;

/** 钥匙柄：一个圆环 */
const insideBow = (x, y) => Math.abs(Math.hypot(x - 0.32, y - KEY_CY) - 0.1125) <= 0.0475;
/** 钥匙杆 */
const insideShaft = (x, y) => sdCapsule(x, y, 0.45, KEY_CY, 0.785, KEY_CY, 0.055) <= 0;
/** 两枚齿 */
const insideToothA = (x, y) => sdCapsule(x, y, 0.62, KEY_CY, 0.62, 0.63, 0.042) <= 0;
const insideToothB = (x, y) => sdCapsule(x, y, 0.73, KEY_CY, 0.73, 0.585, 0.042) <= 0;

const insideKey = (x, y) => insideBow(x, y) || insideShaft(x, y)
  || insideToothA(x, y) || insideToothB(x, y);

/* ---------------- 光栅化 ---------------- */

function coverage(size, test) {
  const out = new Float64Array(size * size);
  const step = 1 / (size * SUPERSAMPLE);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let hits = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const x = (px * SUPERSAMPLE + sx + 0.5) * step;
          const y = (py * SUPERSAMPLE + sy + 0.5) * step;
          if (test(x, y)) hits += 1;
        }
      }
      out[py * size + px] = hits / (SUPERSAMPLE * SUPERSAMPLE);
    }
  }
  return out;
}

/** 多层纯色自下而上做 source-over 合成，输出 RGBA。
    每一步是 out = src*a + out*(1-a)，accumulate 里保存的是预乘颜色。 */
function compose(size, layers) {
  const rgba = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    let accA = 0;
    let accR = 0;
    let accG = 0;
    let accB = 0;
    for (const { cov, color } of layers) {
      const a = cov[i];
      if (a <= 0) continue;
      const keep = 1 - a;
      accR = color[0] * a + accR * keep;
      accG = color[1] * a + accG * keep;
      accB = color[2] * a + accB * keep;
      accA = a + accA * keep;
    }
    const offset = i * 4;
    if (accA <= 0) continue;
    rgba[offset] = Math.round(accR / accA);
    rgba[offset + 1] = Math.round(accG / accA);
    rgba[offset + 2] = Math.round(accB / accA);
    rgba[offset + 3] = Math.round(accA * 255);
  }
  return rgba;
}

/* ---------------- PNG 编码 ---------------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([body, data])), 0);
  return Buffer.concat([length, body, data, crc]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // color type: RGBA
  ihdr[10] = 0;  // deflate
  ihdr[11] = 0;  // adaptive filter
  ihdr[12] = 0;  // no interlace

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0; // filter type 0 (None)
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

/* ---------------- 主流程 ---------------- */

mkdirSync(OUT_DIR, { recursive: true });

for (const size of SIZES) {
  const tile = coverage(size, insideTile);
  const key = coverage(size, insideKey);
  const png = encodePng(size, compose(size, [
    { cov: tile, color: TILE },
    { cov: key, color: KEY }
  ]));
  const target = resolve(OUT_DIR, `icon-${size}.png`);
  writeFileSync(target, png);
  console.log(`icon-${size}.png  ${String(png.length).padStart(5)} bytes`);
}

console.log(`\n${SIZES.length} 个图标已写入 ${OUT_DIR}`);
