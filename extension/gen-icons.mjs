// Gera icons/{16,32,48,128}.png (claudezinho em pixel art). Rode: node gen-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'icons');
fs.mkdirSync(OUT, { recursive: true });

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, px) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// claudezinho em pixel art (14 x 10). B = corpo, E = olho, A = braço, L = perna.
// O mesmo desenho está em widget.ps1 ($script:CLAUDE_GRID): mudou aqui, muda lá.
const GRID = [
  '..BBBBBBBBBB..',
  '..BBBBBBBBBB..',
  '..BBEBBBBEBB..',
  '..BBEBBBBEBB..',
  'AABBBBBBBBBBAA',
  'AABBBBBBBBBBAA',
  '..BBBBBBBBBB..',
  '..BBBBBBBBBB..',
  '...L.L..L.L...',
  '...L.L..L.L...',
];
const BODY = [217, 119, 87], EYE = [26, 26, 25];
const GW = GRID[0].length, GH = GRID.length;

function draw(size) {
  const px = Buffer.alloc(size * size * 4);
  const cell = Math.floor(size / GW);             // pixels inteiros: sem borrão
  const ox = Math.floor((size - GW * cell) / 2), oy = Math.floor((size - GH * cell) / 2);
  for (let gy = 0; gy < GH; gy++) for (let gx = 0; gx < GW; gx++) {
    const ch = GRID[gy][gx];
    if (ch === '.') continue;
    const c = ch === 'E' ? EYE : BODY;
    for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
      const i = ((oy + gy * cell + y) * size + (ox + gx * cell + x)) * 4;
      px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
    }
  }
  return px;
}

for (const size of [16, 32, 48, 128]) fs.writeFileSync(path.join(OUT, `${size}.png`), png(size, draw(size)));

// app.ico do executável (MonitorClaude.exe): 16/24/32/48 em DIB (compatível com tudo) + 256 em PNG
function dib(size, px) {
  const hdr = Buffer.alloc(40);
  hdr.writeUInt32LE(40, 0); hdr.writeInt32LE(size, 4); hdr.writeInt32LE(size * 2, 8);
  hdr.writeUInt16LE(1, 12); hdr.writeUInt16LE(32, 14);
  const xor = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const s = (y * size + x) * 4, d = ((size - 1 - y) * size + x) * 4; // de baixo para cima, BGRA
    xor[d] = px[s + 2]; xor[d + 1] = px[s + 1]; xor[d + 2] = px[s]; xor[d + 3] = px[s + 3];
  }
  const andRow = Math.ceil(size / 32) * 4;
  return Buffer.concat([hdr, xor, Buffer.alloc(andRow * size)]); // máscara AND zerada: a transparência vem do alfa
}
const entries = [16, 24, 32, 48].map((s) => ({ s, data: dib(s, draw(s)) })).concat([{ s: 256, data: png(256, draw(256)) }]);
const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(entries.length, 4);
let offset = 6 + 16 * entries.length;
const dir = entries.map(({ s, data }) => {
  const e = Buffer.alloc(16);
  e[0] = s >= 256 ? 0 : s; e[1] = s >= 256 ? 0 : s; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(data.length, 8); e.writeUInt32LE(offset, 12); offset += data.length;
  return e;
});
fs.writeFileSync(path.join(OUT, '..', '..', 'app.ico'), Buffer.concat([head, ...dir, ...entries.map((e) => e.data)]));
console.log('ícones gerados em', OUT);
