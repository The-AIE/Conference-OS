/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  SPEAKER_SLIDES_MAX_BYTES,
  sniffSpeakerSlides,
  speakerSlidesStorageKey,
  validateSpeakerSlidesCandidate,
} from '@/lib/speaker-slides-upload';

function storedZip(entries: Record<string, string>): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: number[] = [];
  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(content);
    const header = new Uint8Array(30 + nameBytes.length);
    header[0] = 0x50; header[1] = 0x4b; header[2] = 0x03; header[3] = 0x04;
    header[18] = data.length & 0xff;
    header[19] = (data.length >> 8) & 0xff;
    header[26] = nameBytes.length & 0xff;
    header.set(nameBytes, 30);
    chunks.push(...header, ...data);
  }
  return Uint8Array.from(chunks);
}

describe('speaker slides upload rules', () => {
  it('accepts sniffed PDF, PPTX, KEY, and ODP bytes', () => {
    expect(sniffSpeakerSlides(new TextEncoder().encode('%PDF-1.7 deck'))).toMatchObject({
      ok: true, kind: 'pdf',
    });
    expect(sniffSpeakerSlides(storedZip({ 'ppt/presentation.xml': '<p/>' }))).toMatchObject({
      ok: true, kind: 'pptx',
    });
    expect(sniffSpeakerSlides(storedZip({ 'Index/Document.iwa': 'iwa' }))).toMatchObject({
      ok: true, kind: 'key',
    });
    expect(sniffSpeakerSlides(storedZip({
      mimetype: 'application/vnd.oasis.opendocument.presentation',
      'content.xml': '<office/>',
    }))).toMatchObject({ ok: true, kind: 'odp' });
  });

  it('rejects a bad file type even when the name looks allowed', () => {
    expect(sniffSpeakerSlides(new TextEncoder().encode('not-a-slide'))).toEqual({
      ok: false, error: 'File type not allowed',
    });
    expect(sniffSpeakerSlides(storedZip({ 'word/document.xml': '<w/>' }))).toEqual({
      ok: false, error: 'File type not allowed',
    });
  });

  it('rejects oversized and empty candidates before upload', () => {
    expect(validateSpeakerSlidesCandidate([
      { name: 'deck.pdf', size: SPEAKER_SLIDES_MAX_BYTES + 1, type: 'application/pdf' },
    ])).toMatchObject({ ok: false });
    expect(validateSpeakerSlidesCandidate([
      { name: 'deck.pdf', size: 0, type: 'application/pdf' },
    ])).toMatchObject({ ok: false });
  });

  it('scopes the storage key to the session and speaker', () => {
    expect(speakerSlidesStorageKey('sess_1', 'user_1')).toBe('speaker-slides/sess_1/user_1');
  });
});
