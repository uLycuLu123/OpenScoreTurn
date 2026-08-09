import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";

const palette = {
  night: [17, 24, 48, 255],
  blue: [117, 144, 255, 255],
  mint: [67, 214, 173, 255],
  paper: [255, 254, 250, 255],
};

const crcTable = Array.from({ length: 256 }, (_, value) => {
  let current = value;
  for (let bit = 0; bit < 8; bit += 1) {
    current = (current & 1) !== 0 ? 0xedb88320 ^ (current >>> 1) : current >>> 1;
  }
  return current >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}

function insideRoundedRect(x, y, left, top, width, height, radius) {
  const clampedX = Math.max(left + radius, Math.min(x, left + width - radius));
  const clampedY = Math.max(top + radius, Math.min(y, top + height - radius));
  return (x - clampedX) ** 2 + (y - clampedY) ** 2 <= radius ** 2;
}

function makeIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const scale = size / 512;
  const bars = [
    { x: 132, y: 270, w: 42, h: 112, r: 21, color: palette.mint },
    { x: 222, y: 194, w: 42, h: 188, r: 21, color: palette.blue },
    { x: 312, y: 118, w: 42, h: 264, r: 21, color: palette.paper },
  ];

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let color = palette.night;
      const px = (x + 0.5) / scale;
      const py = (y + 0.5) / scale;
      for (const bar of bars) {
        if (insideRoundedRect(px, py, bar.x, bar.y, bar.w, bar.h, bar.r)) color = bar.color;
      }
      const offset = (y * size + x) * 4;
      pixels.set(color, offset);
    }
  }

  const scanlines = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    const target = y * (size * 4 + 1);
    scanlines[target] = 0;
    pixels.copy(scanlines, target + 1, y * size * 4, (y + 1) * size * 4);
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(scanlines, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const size of [180, 192, 512]) {
  const filename = size === 180 ? "apple-touch-icon.png" : `icon-${size}.png`;
  await writeFile(resolve("public", filename), makeIcon(size));
}

console.log("Generated OpenScoreTurn app icons.");
