/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Minimal byte-mode QR Code (ECC M, versions 1–6) → SVG.
 * Sufficient for directory connect deep links (~90–120 chars).
 *
 * Algorithm notes: public-domain style GF(256) RS + finder/timing/format
 * placement. Mask 0 is used for simplicity (still scannable).
 */

const ECC_CODEWORDS = [0, 10, 16, 26, 18, 24, 16] as const;
const ECC_BLOCKS = [0, 1, 1, 1, 2, 2, 4] as const;
/** Data codewords capacity at ECC-M for versions 1–6. */
const DATA_CODEWORDS = [0, 16, 28, 44, 64, 86, 108] as const;

function gfExpTable(): Uint8Array {
  const exp = new Uint8Array(512);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = x;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) exp[i] = exp[i - 255]!;
  return exp;
}

function gfLogTable(exp: Uint8Array): Int16Array {
  const log = new Int16Array(256);
  for (let i = 0; i < 255; i++) log[exp[i]!] = i;
  return log;
}

const GF_EXP = gfExpTable();
const GF_LOG = gfLogTable(GF_EXP);

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGenerator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]!;
      next[j + 1] ^= gfMul(poly[j]!, GF_EXP[i]!);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data: number[], eccLen: number): number[] {
  const gen = rsGenerator(eccLen);
  const res = new Array(data.length + eccLen).fill(0);
  for (let i = 0; i < data.length; i++) res[i] = data[i];
  for (let i = 0; i < data.length; i++) {
    const coef = res[i]!;
    if (coef === 0) continue;
    for (let j = 1; j < gen.length; j++) {
      res[i + j] ^= gfMul(gen[j]!, coef);
    }
  }
  return res.slice(data.length);
}

function chooseVersion(byteLen: number): number {
  for (let v = 1; v <= 6; v++) {
    const countBits = 8;
    const needBits = 4 + countBits + byteLen * 8 + 4;
    if (needBits <= DATA_CODEWORDS[v]! * 8) return v;
  }
  throw new Error('QR payload too large (max ~100 bytes for v6-M)');
}

function encodeDataBits(text: string, version: number): number[] {
  const bytes = Array.from(new TextEncoder().encode(text));
  const capacity = DATA_CODEWORDS[version]!;
  const bits: number[] = [];
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, 8);
  for (const b of bytes) push(b, 8);
  const maxBits = capacity * 8;
  for (let i = 0; i < Math.min(4, maxBits - bits.length); i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | (bits[i + j] ?? 0);
    data.push(v);
  }
  let pad = 0xec;
  while (data.length < capacity) {
    data.push(pad);
    pad = pad === 0xec ? 0x11 : 0xec;
  }
  return data;
}

function interleave(version: number, data: number[]): number[] {
  const eccLen = ECC_CODEWORDS[version]!;
  const blocks = ECC_BLOCKS[version]!;
  const totalData = DATA_CODEWORDS[version]!;
  const shortLen = Math.floor(totalData / blocks);
  const numLong = totalData % blocks;

  const dataBlocks: number[][] = [];
  const eccBlocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < blocks; i++) {
    const len = shortLen + (i >= blocks - numLong ? 1 : 0);
    const block = data.slice(offset, offset + len);
    offset += len;
    dataBlocks.push(block);
    eccBlocks.push(rsEncode(block, eccLen));
  }

  const out: number[] = [];
  const maxD = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxD; i++) {
    for (const b of dataBlocks) if (i < b.length) out.push(b[i]!);
  }
  for (let i = 0; i < eccLen; i++) {
    for (const b of eccBlocks) out.push(b[i]!);
  }
  return out;
}

function moduleSize(version: number): number {
  return 17 + 4 * version;
}

function placeFinders(m: boolean[][], r: boolean[][], ox: number, oy: number) {
  for (let dy = -1; dy <= 7; dy++) {
    for (let dx = -1; dx <= 7; dx++) {
      const x = ox + dx;
      const y = oy + dy;
      if (y < 0 || x < 0 || y >= m.length || x >= m.length) continue;
      const dark =
        dx >= 0 &&
        dx <= 6 &&
        dy >= 0 &&
        dy <= 6 &&
        (dx === 0 ||
          dx === 6 ||
          dy === 0 ||
          dy === 6 ||
          (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
      m[y]![x] = dark;
      r[y]![x] = true;
    }
  }
}

function formatBitsMask0(): number {
  // ECC M (00) + mask 0 (000) → BCH
  const data = 0b00000;
  let d = data << 10;
  const poly = 0b10100110111;
  while (bitLen(d) >= bitLen(poly)) {
    d ^= poly << (bitLen(d) - bitLen(poly));
  }
  return ((data << 10) | d) ^ 0b101010000010010;
}

function bitLen(n: number): number {
  let c = 0;
  while (n) {
    n >>>= 1;
    c++;
  }
  return c;
}

function drawFormat(m: boolean[][], r: boolean[][]) {
  const bits = formatBitsMask0();
  const n = m.length;
  const positions: Array<[number, number]> = [];
  for (let i = 0; i <= 5; i++) positions.push([8, i]);
  positions.push([8, 7], [8, 8], [7, 8]);
  for (let i = 5; i >= 0; i--) positions.push([i, 8]);

  for (let i = 0; i < 15; i++) {
    const bit = ((bits >> (14 - i)) & 1) === 1;
    const [x, y] = positions[i]!;
    m[y]![x] = bit;
    r[y]![x] = true;
  }
  for (let i = 0; i < 8; i++) {
    const bit = ((bits >> (14 - i)) & 1) === 1;
    m[8]![n - 1 - i] = bit;
    r[8]![n - 1 - i] = true;
  }
  for (let i = 8; i < 15; i++) {
    const bit = ((bits >> (14 - i)) & 1) === 1;
    m[n - 15 + i]![8] = bit;
    r[n - 15 + i]![8] = true;
  }
}

/**
 * Encode text into a QR module matrix (true = dark module).
 */
export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const version = chooseVersion(bytes.length);
  const n = moduleSize(version);
  const m: boolean[][] = Array.from({ length: n }, () => Array(n).fill(false));
  const reserved: boolean[][] = Array.from({ length: n }, () =>
    Array(n).fill(false)
  );

  placeFinders(m, reserved, 0, 0);
  placeFinders(m, reserved, n - 7, 0);
  placeFinders(m, reserved, 0, n - 7);

  // Timing
  for (let i = 8; i < n - 8; i++) {
    m[6]![i] = i % 2 === 0;
    m[i]![6] = i % 2 === 0;
    reserved[6]![i] = true;
    reserved[i]![6] = true;
  }

  // Dark module
  m[4 * version + 9]![8] = true;
  reserved[4 * version + 9]![8] = true;

  // Reserve format
  for (let i = 0; i < 9; i++) {
    reserved[8]![i] = true;
    reserved[i]![8] = true;
  }
  for (let i = 0; i < 8; i++) {
    reserved[8]![n - 1 - i] = true;
    reserved[n - 1 - i]![8] = true;
  }

  const data = encodeDataBits(text, version);
  const codewords = interleave(version, data);
  let bitIndex = 0;
  const totalBits = codewords.length * 8;

  for (let right = n - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? n - 1 - vert : vert;
        if (reserved[y]![x]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          const byte = codewords[bitIndex >> 3]!;
          dark = ((byte >> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex++;
        }
        // mask 0: (x+y) even → invert
        if ((x + y) % 2 === 0) dark = !dark;
        m[y]![x] = dark;
      }
    }
  }

  drawFormat(m, reserved);
  return m;
}

/**
 * Render text as an SVG QR code string (black modules on white).
 */
export function qrCodeSvg(
  text: string,
  options: { size?: number; marginModules?: number } = {}
): string {
  const matrix = encodeQrMatrix(text);
  const margin = options.marginModules ?? 2;
  const n = matrix.length;
  const dim = n + margin * 2;
  const size = options.size ?? 200;
  const cell = size / dim;
  const rects: string[] = [];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (!matrix[y]![x]) continue;
      const px = (x + margin) * cell;
      const py = (y + margin) * cell;
      rects.push(
        `<rect x="${px.toFixed(3)}" y="${py.toFixed(3)}" width="${cell.toFixed(3)}" height="${cell.toFixed(3)}" fill="#000"/>`
      );
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="QR code">`,
    `<rect width="100%" height="100%" fill="#fff"/>`,
    ...rects,
    `</svg>`,
  ].join('');
}
