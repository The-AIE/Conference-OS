/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  MAX_SESSION_RECORDING_URL_LENGTH,
  SessionRecordingUrlError,
  normalizeSessionRecordingUrl,
} from '@/lib/session-recording';

describe('session recording URL normalization', () => {
  it.each([
    [' http://example.com/watch ', 'http://example.com/watch'],
    ['https://example.com/watch?id=42', 'https://example.com/watch?id=42'],
    ['https://example.com', 'https://example.com/'],
  ])('accepts and normalizes HTTP(S) input', (input, expected) => {
    expect(normalizeSessionRecordingUrl(input)).toBe(expected);
  });

  it.each([null, undefined, '', '   '])('turns empty input into a clear operation', (input) => {
    expect(normalizeSessionRecordingUrl(input)).toBeNull();
  });

  it('accepts a normalized URL at the 2,048-character boundary', () => {
    const prefix = 'https://example.com/';
    const input = prefix + 'a'.repeat(MAX_SESSION_RECORDING_URL_LENGTH - prefix.length);

    expect(input).toHaveLength(MAX_SESSION_RECORDING_URL_LENGTH);
    expect(normalizeSessionRecordingUrl(input)).toBe(input);
  });

  it.each([
    'ftp://example.com/file',
    'data:text/plain,hello',
    'javascript:alert(1)',
    '/relative/recording',
    'https://',
    'https://user:password@example.com/watch',
  ])('rejects unsafe or invalid input: %s', (input) => {
    expect(() => normalizeSessionRecordingUrl(input)).toThrow(SessionRecordingUrlError);
  });

  it('rejects non-string and overlength input', () => {
    expect(() => normalizeSessionRecordingUrl({ href: 'https://example.com' })).toThrow(
      SessionRecordingUrlError
    );
    expect(() =>
      normalizeSessionRecordingUrl(
        `https://example.com/${'a'.repeat(MAX_SESSION_RECORDING_URL_LENGTH)}`
      )
    ).toThrow(SessionRecordingUrlError);
  });

  it('never probes or fetches the supplied URL', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    expect(normalizeSessionRecordingUrl('https://example.com/private')).toBe(
      'https://example.com/private'
    );
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
  });
});
