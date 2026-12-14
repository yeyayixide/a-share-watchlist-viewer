// 生成应用图标：assets/icon.ico（多尺寸）+ assets/icon.png（256）。
// 设计同托盘图标：红色圆角方块 + 白色行情折线。
// 用法：node scripts/gen-app-icon.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const BASE = 32; // 逻辑坐标基准

function draw(size) {
  const s = size / BASE;
  const px = new Uint8Array(size * size * 4);
  const set = (x, y, c) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = c[3];
  };

  const BG = [240, 82, 77, 255];
  const FG = [255, 255, 255, 255];
  const R = 7 * s;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cx = Math.min(Math.max(x, R), size - 1 - R);
      const cy = Math.min(Math.max(y, R), size - 1 - R);
      if (Math.hypot(x - cx, y - cy) <= R + 0.35 * s) set(x, y, BG);
    }
  }

  const pts = [[9, 21], [14, 15], [19, 19], [24, 10]].map(([x, y]) => [x * s, y * s]);
  const width = Math.max(1, Math.round(2 * s));
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    const steps = Math.max(1, Math.round(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2));
    for (let k = 0; k <= steps; k++) {
      const x = Math.round(x0 + ((x1 - x0) * k) / steps);
      const y = Math.round(y0 + ((y1 - y0) * k) / steps);
      for (let dx = 0; dx < width; dx++) {
        for (let dy = 0; dy < width; dy++) set(x + dx, y + dy, FG);
      }
    }
  }
  return px;
}

const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

const crc32 = (buf) => {
  let c = -1;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};

const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

function encodePng(size) {
  const pixels = draw(size);
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    Buffer.from(pixels.buffer, y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- ICO 打包：所有尺寸都用 PNG 内嵌（Vista+ 支持）----
const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = sizes.map((size) => ({ size, png: encodePng(size) }));

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(images.length, 4);

let offset = 6 + images.length * 16;
const entries = [];
for (const img of images) {
  const e = Buffer.alloc(16);
  e[0] = img.size === 256 ? 0 : img.size;
  e[1] = img.size === 256 ? 0 : img.size;
  e[2] = 0;
  e[3] = 0;
  e.writeUInt16LE(1, 4);   // planes
  e.writeUInt16LE(32, 6);  // bpp
  e.writeUInt32LE(img.png.length, 8);
  e.writeUInt32LE(offset, 12);
  entries.push(e);
  offset += img.png.length;
}

const ico = Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
writeFileSync(new URL('../assets/icon.ico', import.meta.url), ico);
writeFileSync(new URL('../assets/icon.png', import.meta.url), encodePng(256));

console.log(`assets/icon.ico 已生成 ${ico.length} 字节（${sizes.join('/')}）`);
console.log('assets/icon.png 已生成 256×256');
