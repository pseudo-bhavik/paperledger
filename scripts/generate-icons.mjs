import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT_DIR = path.resolve('public/icons');
fs.mkdirSync(OUT_DIR, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function writePng(filename, size, maskable) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const green = [0x2f, 0x5d, 0x50, 0xff];
  const paper = [0xfa, 0xf7, 0xf0, 0xff];
  const line = [0xdd, 0xd6, 0xc8, 0xff];
  const pad = Math.round(size * (maskable ? 0.2 : 0.12));
  const stroke = Math.max(2, Math.round(size * 0.02));
  const stemX0 = Math.round(size * 0.36);
  const stemX1 = Math.round(size * 0.44);
  const topY0 = Math.round(size * 0.28);
  const topY1 = Math.round(size * 0.72);
  const bowlY1 = Math.round(size * 0.53);
  const bowlX1 = Math.round(size * 0.65);

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      let c = green;
      const inOuterBorder =
        !maskable &&
        x >= pad &&
        x <= size - pad &&
        y >= pad &&
        y <= size - pad &&
        (x < pad + stroke ||
          x > size - pad - stroke ||
          y < pad + stroke ||
          y > size - pad - stroke);

      const inRule =
        x >= pad + stroke * 3 &&
        x <= size - pad - stroke * 3 &&
        (Math.abs(y - Math.round(size * 0.36)) < Math.max(1, stroke / 3) ||
          Math.abs(y - Math.round(size * 0.5)) < Math.max(1, stroke / 3) ||
          Math.abs(y - Math.round(size * 0.64)) < Math.max(1, stroke / 3));

      const inStem = x >= stemX0 && x <= stemX1 && y >= topY0 && y <= topY1;
      const inSerifTop =
        x >= stemX0 - Math.round(size * 0.03) &&
        x <= stemX1 + Math.round(size * 0.02) &&
        y >= topY0 &&
        y <= topY0 + Math.round(size * 0.035);
      const inSerifBot =
        x >= stemX0 - Math.round(size * 0.03) &&
        x <= stemX1 + Math.round(size * 0.03) &&
        y >= topY1 - Math.round(size * 0.035) &&
        y <= topY1;
      const inBowlTop =
        x >= stemX0 &&
        x <= bowlX1 - Math.round(size * 0.02) &&
        y >= topY0 &&
        y <= topY0 + Math.round(size * 0.06);
      const inBowlMid =
        x >= stemX0 &&
        x <= bowlX1 - Math.round(size * 0.02) &&
        y >= bowlY1 - Math.round(size * 0.055) &&
        y <= bowlY1;
      const inBowlArc =
        x >= bowlX1 - Math.round(size * 0.075) &&
        x <= bowlX1 &&
        y >= topY0 + Math.round(size * 0.02) &&
        y <= bowlY1 - Math.round(size * 0.02);

      if (inRule) c = [0x3d, 0x70, 0x62, 0xff];
      if (inOuterBorder) c = line;
      if (inStem || inSerifTop || inSerifBot || inBowlTop || inBowlMid || inBowlArc) {
        c = paper;
      }

      const idx = rowStart + 1 + x * 4;
      raw[idx] = c[0];
      raw[idx + 1] = c[1];
      raw[idx + 2] = c[2];
      raw[idx + 3] = c[3];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 9 });
  const png = Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
  fs.writeFileSync(path.join(OUT_DIR, filename), png);
}

writePng('icon-192.png', 192, false);
writePng('icon-512.png', 512, false);
writePng('icon-512-maskable.png', 512, true);
console.log('Generated PWA icons in public/icons/');
