/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Speaker slide uploads accept PDF, PPTX, KEY, and ODP only. Size is capped at
 * 50 MB. Declared MIME types and extensions are not trusted: completion sniff
 * reads the file bytes.
 */

export const SPEAKER_SLIDES_MAX_BYTES = 50 * 1024 * 1024;

export const SPEAKER_SLIDES_UPLOADTHING_ROUTES = {
  'application/pdf': { maxFileSize: '64MB' as const, maxFileCount: 1 },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': {
    maxFileSize: '64MB' as const, maxFileCount: 1,
  },
  'application/vnd.apple.keynote': { maxFileSize: '64MB' as const, maxFileCount: 1 },
  'application/x-iwork-keynote-sffkey': { maxFileSize: '64MB' as const, maxFileCount: 1 },
  'application/vnd.oasis.opendocument.presentation': {
    maxFileSize: '64MB' as const, maxFileCount: 1,
  },
  'application/zip': { maxFileSize: '64MB' as const, maxFileCount: 1 },
  'application/octet-stream': { maxFileSize: '64MB' as const, maxFileCount: 1 },
} as const;

export type SpeakerSlidesKind = 'pdf' | 'pptx' | 'key' | 'odp';

export type SpeakerSlidesSniff =
  | { ok: true; kind: SpeakerSlidesKind; contentType: string }
  | { ok: false; error: string };

const KIND_CONTENT_TYPE: Record<SpeakerSlidesKind, string> = {
  pdf: 'application/pdf',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  key: 'application/vnd.apple.keynote',
  odp: 'application/vnd.oasis.opendocument.presentation',
};

export function isAllowedSpeakerSlidesSize(sizeBytes: number): boolean {
  return Number.isFinite(sizeBytes) && sizeBytes > 0 && sizeBytes <= SPEAKER_SLIDES_MAX_BYTES;
}

export function validateSpeakerSlidesCandidate(
  files: ReadonlyArray<{ name: string; size: number; type: string }>,
): { ok: true } | { ok: false; error: string } {
  if (files.length !== 1) {
    return { ok: false, error: 'Upload one slides file.' };
  }
  const file = files[0]!;
  if (!isAllowedSpeakerSlidesSize(file.size)) {
    return {
      ok: false,
      error: `File must be between 1 byte and ${SPEAKER_SLIDES_MAX_BYTES} bytes`,
    };
  }
  return { ok: true };
}

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  if (bytes.length < signature.length) return false;
  return signature.every((value, index) => bytes[index] === value);
}

function isZip(bytes: Uint8Array): boolean {
  return startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])
    || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])
    || startsWith(bytes, [0x50, 0x4b, 0x07, 0x08]);
}

function u16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function u32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]!
    | (bytes[offset + 1]! << 8)
    | (bytes[offset + 2]! << 16)
    | (bytes[offset + 3]! << 24)) >>> 0;
}

type ZipEntry = { name: string; method: number; compressed: number; localOffset: number };

function findEocd(bytes: Uint8Array): number {
  const min = Math.max(0, bytes.length - 22 - 0xffff);
  for (let index = bytes.length - 22; index >= min; index -= 1) {
    if (bytes[index] === 0x50 && bytes[index + 1] === 0x4b
      && bytes[index + 2] === 0x05 && bytes[index + 3] === 0x06
      && index + 22 + u16(bytes, index + 20) === bytes.length) {
      return index;
    }
  }
  return -1;
}

function zipCentralEntries(bytes: Uint8Array): ZipEntry[] | null {
  const eocd = findEocd(bytes);
  if (eocd < 0) return null;
  const count = u16(bytes, eocd + 10);
  let offset = u32(bytes, eocd + 16);
  const entries: ZipEntry[] = [];
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > bytes.length) return null;
    if (!(bytes[offset] === 0x50 && bytes[offset + 1] === 0x4b
      && bytes[offset + 2] === 0x01 && bytes[offset + 3] === 0x02)) {
      return null;
    }
    const nameLen = u16(bytes, offset + 28);
    const extraLen = u16(bytes, offset + 30);
    const commentLen = u16(bytes, offset + 32);
    const nameStart = offset + 46;
    if (nameStart + nameLen > bytes.length) return null;
    entries.push({
      name: new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLen)),
      method: u16(bytes, offset + 10),
      compressed: u32(bytes, offset + 20),
      localOffset: u32(bytes, offset + 42),
    });
    offset = nameStart + nameLen + extraLen + commentLen;
  }
  return entries;
}

function zipLocalEntries(bytes: Uint8Array): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let offset = 0;
  while (offset + 30 <= bytes.length) {
    if (!(bytes[offset] === 0x50 && bytes[offset + 1] === 0x4b
      && bytes[offset + 2] === 0x03 && bytes[offset + 3] === 0x04)) {
      break;
    }
    const nameLen = u16(bytes, offset + 26);
    const extraLen = u16(bytes, offset + 28);
    const compressed = u32(bytes, offset + 18);
    const nameStart = offset + 30;
    if (nameStart + nameLen > bytes.length) break;
    entries.push({
      name: new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLen)),
      method: u16(bytes, offset + 8),
      compressed,
      localOffset: offset,
    });
    offset = nameStart + nameLen + extraLen + compressed;
  }
  return entries;
}

function zipEntries(bytes: Uint8Array): ZipEntry[] {
  return zipCentralEntries(bytes) ?? zipLocalEntries(bytes);
}

function zipStoredText(bytes: Uint8Array, entryName: string): string | null {
  const entry = zipEntries(bytes).find((item) => item.name === entryName);
  if (!entry || entry.method !== 0) return null;
  const local = entry.localOffset;
  if (local + 30 > bytes.length) return null;
  const nameLen = u16(bytes, local + 26);
  const extraLen = u16(bytes, local + 28);
  const dataStart = local + 30 + nameLen + extraLen;
  if (dataStart + entry.compressed > bytes.length) return null;
  return new TextDecoder().decode(bytes.subarray(dataStart, dataStart + entry.compressed));
}

export function sniffSpeakerSlides(bytes: Uint8Array): SpeakerSlidesSniff {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) {
    return { ok: true, kind: 'pdf', contentType: KIND_CONTENT_TYPE.pdf };
  }
  if (!isZip(bytes)) {
    return { ok: false, error: 'File type not allowed' };
  }
  const names = zipEntries(bytes).map((entry) => entry.name);
  const mimetype = zipStoredText(bytes, 'mimetype')?.trim();
  if (mimetype === KIND_CONTENT_TYPE.odp || names.includes('content.xml') && mimetype?.includes('opendocument.presentation')) {
    return { ok: true, kind: 'odp', contentType: KIND_CONTENT_TYPE.odp };
  }
  if (names.some((name) => name === 'ppt/presentation.xml' || name.startsWith('ppt/'))) {
    return { ok: true, kind: 'pptx', contentType: KIND_CONTENT_TYPE.pptx };
  }
  if (names.some((name) => name.startsWith('Index/') || name.endsWith('.iwa'))) {
    return { ok: true, kind: 'key', contentType: KIND_CONTENT_TYPE.key };
  }
  return { ok: false, error: 'File type not allowed' };
}

export async function readSpeakerSlidesBytes(response: Response): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > SPEAKER_SLIDES_MAX_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.length > 0 && bytes.length <= SPEAKER_SLIDES_MAX_BYTES ? bytes : null;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > SPEAKER_SLIDES_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  if (total === 0) return null;
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function speakerSlidesStorageKey(sessionId: string, speakerId: string): string {
  return `speaker-slides/${sessionId}/${speakerId}`;
}

export function speakerSlidesServePath(sessionId: string): string {
  return `/api/speaker/sessions/${encodeURIComponent(sessionId)}/slides`;
}

export function speakerSlidesServeUrl(sessionId: string, appUrl = process.env.NEXT_PUBLIC_APP_URL): string {
  const base = (appUrl?.trim() || 'http://localhost:3000').replace(/\/$/, '');
  return `${base}${speakerSlidesServePath(sessionId)}`;
}

export function uploadThingKeyFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/').filter(Boolean);
    const marker = parts.lastIndexOf('f');
    if (marker >= 0 && parts[marker + 1]) return parts[marker + 1]!;
    return parts.at(-1) ?? null;
  } catch {
    return null;
  }
}
