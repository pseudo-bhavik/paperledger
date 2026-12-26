import { createHash } from 'node:crypto';

/**
 * Standard ISO 32000-1 §7.6.1 RC4 stream cipher (used solely to build a real
 * password-protected PDF 1.4 test fixture; OpenSSL 3 removes legacy RC4 by default).
 */
function rc4(key: Uint8Array, input: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i]! + key[i % key.length]!) & 0xff;
    const tmp = s[i]!;
    s[i] = s[j]!;
    s[j] = tmp;
  }
  const out = new Uint8Array(input.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < input.length; k++) {
    i = (i + 1) & 0xff;
    j = (j + s[i]!) & 0xff;
    const tmp = s[i]!;
    s[i] = s[j]!;
    s[j] = tmp;
    out[k] = input[k]! ^ s[(s[i]! + s[j]!) & 0xff]!;
  }
  return out;
}

const PADDING = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41,
  0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80,
  0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

function padPassword(pw: string): Uint8Array {
  const raw = Buffer.from(pw, 'latin1');
  const out = new Uint8Array(32);
  const copyLen = Math.min(raw.length, 32);
  out.set(raw.subarray(0, copyLen), 0);
  if (copyLen < 32) {
    out.set(PADDING.subarray(0, 32 - copyLen), copyLen);
  }
  return out;
}

function md5(bufs: Uint8Array[]): Uint8Array {
  const h = createHash('md5');
  for (const b of bufs) h.update(b);
  return new Uint8Array(h.digest());
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

function u32le(n: number): Uint8Array {
  const b = new Uint8Array(4);
  b[0] = n & 0xff;
  b[1] = (n >>> 8) & 0xff;
  b[2] = (n >>> 16) & 0xff;
  b[3] = (n >>> 24) & 0xff;
  return b;
}

/**
 * Generates a real ISO 32000-1 PDF 1.4 document encrypted with Standard Security Handler
 * `/V 2 /R 3 /Length 128` (RC4-128), decryptable by PDF.js and Adobe Acrobat.
 */
export function buildEncryptedDigitalPdf(opts: {
  userPassword: string;
  ownerPassword?: string;
  lines: { x: number; y: number; text: string; size?: number }[];
}): Uint8Array {
  const fileId = md5([Buffer.from('paperledger-encrypted-fixture-v1', 'utf8')]);
  const permissions = -4; // 0xFFFFFFFC (allow print/copy; standard user lock)
  const ownerPadded = padPassword(opts.ownerPassword ?? `${opts.userPassword}-owner`);
  const userPadded = padPassword(opts.userPassword);

  // Algorithm 3: Compute /O (owner key) for R=3
  let oHash = md5([ownerPadded]);
  for (let i = 0; i < 50; i++) oHash = md5([oHash]);
  const oKeyBase = oHash.subarray(0, 16);
  let oVal = rc4(oKeyBase, userPadded);
  for (let i = 1; i <= 19; i++) {
    const k = oKeyBase.map((b) => b ^ i);
    oVal = rc4(k, oVal);
  }

  // Algorithm 2: Compute encryption key for R=3 (128-bit)
  let keyHash = md5([userPadded, oVal, u32le(permissions), fileId]);
  for (let i = 0; i < 50; i++) keyHash = md5([keyHash.subarray(0, 16)]);
  const fileKey = keyHash.subarray(0, 16);

  // Algorithm 5: Compute /U (user value) for R=3
  const uHash = md5([PADDING, fileId]);
  let uEnc = rc4(fileKey, uHash);
  for (let i = 1; i <= 19; i++) {
    const k = fileKey.map((b) => b ^ i);
    uEnc = rc4(k, uEnc);
  }
  const uVal = new Uint8Array(32);
  uVal.set(uEnc, 0);
  uVal.set(PADDING.subarray(0, 16), 16);

  // Algorithm 1: Encrypt indirect object stream/string for object (objNum, genNum=0)
  const encryptObjBytes = (objNum: number, data: Uint8Array): Uint8Array => {
    const suffix = Uint8Array.from([
      objNum & 0xff,
      (objNum >>> 8) & 0xff,
      (objNum >>> 16) & 0xff,
      0,
      0,
    ]);
    const objKey = md5([fileKey, suffix]).subarray(0, 16);
    return rc4(objKey, data);
  };

  // Build PDF content stream (plain Helvetica text positioned cleanly on A4 595x842)
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const cmds = opts.lines.map(
    (l) => `BT /F1 ${l.size ?? 10} Tf 1 0 0 1 ${l.x} ${l.y} Tm (${esc(l.text)}) Tj ET`,
  );
  const contentPlain = Buffer.from(cmds.join('\n'), 'latin1');
  const contentEnc = encryptObjBytes(5, contentPlain);

  const parts: Buffer[] = [];
  const offsets: number[] = [0];
  let cursor = 0;
  const push = (buf: Buffer | string) => {
    const b = typeof buf === 'string' ? Buffer.from(buf, 'latin1') : buf;
    parts.push(b);
    cursor += b.length;
  };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  offsets[1] = cursor;
  push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  offsets[2] = cursor;
  push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  offsets[3] = cursor;
  push(
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
  );

  offsets[4] = cursor;
  push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  offsets[5] = cursor;
  push(`5 0 obj\n<< /Length ${contentEnc.length} >>\nstream\n`);
  push(Buffer.from(contentEnc));
  push('\nendstream\nendobj\n');

  offsets[6] = cursor;
  push(
    `6 0 obj\n<< /Filter /Standard /V 2 /R 3 /Length 128 /P ${permissions} /O <${toHex(oVal)}> /U <${toHex(uVal)}> >>\nendobj\n`,
  );

  const xrefStart = cursor;
  push('xref\n0 7\n0000000000 65535 f \n');
  for (let i = 1; i <= 6; i++) {
    push(`${String(offsets[i]!).padStart(10, '0')} 00000 n \n`);
  }
  push(
    `trailer\n<< /Size 7 /Root 1 0 R /Encrypt 6 0 R /ID [<${toHex(fileId)}> <${toHex(fileId)}>] >>\nstartxref\n${xrefStart}\n%%EOF\n`,
  );

  return new Uint8Array(Buffer.concat(parts));
}
