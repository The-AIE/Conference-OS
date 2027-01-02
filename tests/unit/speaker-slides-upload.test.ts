/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  SPEAKER_SLIDES_MAX_BYTES,
  readSpeakerSlidesBytes,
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

function zipWithDataDescriptor(): Uint8Array {
  const encoder = new TextEncoder();
  const firstName = encoder.encode('[Content_Types].xml');
  const firstData = encoder.encode('<Types/>');
  const secondName = encoder.encode('ppt/presentation.xml');
  const secondData = encoder.encode('<p/>');
  const local = (name: Uint8Array, data: Uint8Array, descriptor: boolean) => {
    const header = new Uint8Array(30 + name.length);
    header[0] = 0x50; header[1] = 0x4b; header[2] = 0x03; header[3] = 0x04;
    if (descriptor) header[6] = 0x08;
    else {
      header[18] = data.length & 0xff;
      header[19] = (data.length >> 8) & 0xff;
    }
    header[26] = name.length & 0xff;
    header.set(name, 30);
    const extra = descriptor
      ? Uint8Array.from([0x50, 0x4b, 0x07, 0x08, 0, 0, 0, 0, data.length, 0, 0, 0, data.length, 0, 0, 0])
      : new Uint8Array();
    return Uint8Array.from([...header, ...data, ...extra]);
  };
  const first = local(firstName, firstData, true);
  const second = local(secondName, secondData, false);
  const central = (name: Uint8Array, data: Uint8Array, localOffset: number) => {
    const header = new Uint8Array(46 + name.length);
    header[0] = 0x50; header[1] = 0x4b; header[2] = 0x01; header[3] = 0x02;
    header[20] = data.length & 0xff;
    header[28] = name.length & 0xff;
    header[42] = localOffset & 0xff;
    header.set(name, 46);
    return header;
  };
  const firstCentral = central(firstName, firstData, 0);
  const secondCentral = central(secondName, secondData, first.length);
  const cdOffset = first.length + second.length;
  const cdSize = firstCentral.length + secondCentral.length;
  const eocd = new Uint8Array(22);
  eocd[0] = 0x50; eocd[1] = 0x4b; eocd[2] = 0x05; eocd[3] = 0x06;
  eocd[8] = 2; eocd[10] = 2;
  eocd[12] = cdSize & 0xff;
  eocd[16] = cdOffset & 0xff;
  return Uint8Array.from([...first, ...second, ...firstCentral, ...secondCentral, ...eocd]);
}

describe('speaker slides upload rules', () => {
  it('accepts sniffed PDF, PPTX, KEY, and ODP bytes', () => {
    expect(sniffSpeakerSlides(new TextEncoder().encode('%PDF-1.7 deck'))).toMatchObject({
      ok: true, kind: 'pdf',
    });
    expect(sniffSpeakerSlides(storedZip({ 'ppt/presentation.xml': '<p/>' }))).toMatchObject({
      ok: true, kind: 'pptx',
    });
    expect(sniffSpeakerSlides(zipWithDataDescriptor())).toMatchObject({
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

  it('rejects an oversized upstream body before buffering it all', async () => {
    const oversized = new Uint8Array(SPEAKER_SLIDES_MAX_BYTES + 1);
    const response = new Response(oversized, {
      status: 200,
      headers: { 'content-length': String(oversized.length) },
    });
    expect(await readSpeakerSlidesBytes(response)).toBeNull();
  });
});
