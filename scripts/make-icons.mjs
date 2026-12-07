// Generates simple PNG icons with no dependencies.
import zlib from 'node:zlib';
import fs from 'node:fs';
const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
function png(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const r = size * 0.22;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const i = y * (size * 4 + 1) + 1 + x * 4;
      const dx = Math.max(r - x, x - (size - 1 - r), 0), dy = Math.max(r - y, y - (size - 1 - r), 0);
      const inside = dx * dx + dy * dy <= r * r;
      const t = (x + y) / (2 * size);
      // lightning bolt-ish "fill" glyph: a diagonal bar
      const u = x / size, v = y / size;
      const bolt = Math.abs((u - 0.5) * 1.6 + (v - 0.5) * 0.9) < 0.09 && v > 0.18 && v < 0.82;
      raw[i] = inside ? (bolt ? 255 : 10 + 40 * t) : 0;
      raw[i + 1] = inside ? (bolt ? 255 : 132 - 40 * t) : 0;
      raw[i + 2] = inside ? (bolt ? 255 : 255 - 30 * t) : 0;
      raw[i + 3] = inside ? 255 : 0;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
for (const s of [48, 96, 128]) fs.writeFileSync(new URL(`../extension/icons/icon-${s}.png`, import.meta.url), png(s));
console.log('icons written');
