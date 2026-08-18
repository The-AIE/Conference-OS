/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { buildZipStore, crc32 } from '@/lib/zip-store';

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset]! |
    (bytes[offset + 1]! << 8) |
    (bytes[offset + 2]! << 16) |
    (bytes[offset + 3]! << 24)
  ) >>> 0;
}

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

describe('zip store writer', () => {
  it('computes the IEEE CRC-32 of known bytes', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('packs selected PNG-like files with the expected names and payloads', () => {
    const a = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const b = new Uint8Array([1, 2, 3, 4, 5]);
    const zip = buildZipStore(
      [
        { name: 'orbital-ada-lovelace.png', data: a },
        { name: 'orbital-titan-brooks.png', data: b },
      ],
      new Date('2026-08-17T12:00:00Z'),
    );

    expect(readU32(zip, 0)).toBe(0x04034b50);
    const nameLen = readU16(zip, 26);
    const name = new TextDecoder().decode(zip.slice(30, 30 + nameLen));
    expect(name).toBe('orbital-ada-lovelace.png');
    expect(Array.from(zip.slice(30 + nameLen, 30 + nameLen + a.length))).toEqual(
      Array.from(a),
    );

    const eocd = zip.length - 22;
    expect(readU32(zip, eocd)).toBe(0x06054b50);
    expect(readU16(zip, eocd + 8)).toBe(2);
    expect(readU16(zip, eocd + 10)).toBe(2);
  });

  it('rejects an empty entry name', () => {
    expect(() => buildZipStore([{ name: '', data: new Uint8Array([1]) }])).toThrow(
      /name/i,
    );
  });
});
