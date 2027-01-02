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

function zipEntryNames(bytes: Uint8Array): string[] {
  const names: string[] = [];
  let offset = 0;
  while (offset + 30 <= bytes.length) {
    if (!(bytes[offset] === 0x50 && bytes[offset + 1] === 0x4b
      && bytes[offset + 2] === 0x03 && bytes[offset + 3] === 0x04)) {
      break;
    }
    const nameLen = bytes[offset + 26]! | (bytes[offset + 27]! << 8);
    const extraLen = bytes[offset + 28]! | (bytes[offset + 29]! << 8);
    const compressed = bytes[offset + 18]!
      | (bytes[offset + 19]! << 8)
      | (bytes[offset + 20]! << 16)
      | (bytes[offset + 21]! << 24);
    const nameStart = offset + 30;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > bytes.length) break;
    names.push(new TextDecoder().decode(bytes.subarray(nameStart, nameEnd)));
    offset = nameEnd + extraLen + (compressed >>> 0);
  }
  return names;
}

function zipStoredText(bytes: Uint8Array, entryName: string): string | null {
  let offset = 0;
  while (offset + 30 <= bytes.length) {
    if (!(bytes[offset] === 0x50 && bytes[offset + 1] === 0x4b
      && bytes[offset + 2] === 0x03 && bytes[offset + 3] === 0x04)) {
      break;
    }
    const method = bytes[offset + 8]! | (bytes[offset + 9]! << 8);
    const nameLen = bytes[offset + 26]! | (bytes[offset + 27]! << 8);
    const extraLen = bytes[offset + 28]! | (bytes[offset + 29]! << 8);
    const compressed = (bytes[offset + 18]!
      | (bytes[offset + 19]! << 8)
      | (bytes[offset + 20]! << 16)
      | (bytes[offset + 21]! << 24)) >>> 0;
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLen));
    if (name === entryName && method === 0 && dataStart + compressed <= bytes.length) {
      return new TextDecoder().decode(bytes.subarray(dataStart, dataStart + compressed));
    }
    offset = dataStart + compressed;
  }
  return null;
}

export function sniffSpeakerSlides(bytes: Uint8Array): SpeakerSlidesSniff {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) {
    return { ok: true, kind: 'pdf', contentType: KIND_CONTENT_TYPE.pdf };
  }
  if (!isZip(bytes)) {
    return { ok: false, error: 'File type not allowed' };
  }
  const names = zipEntryNames(bytes);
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
