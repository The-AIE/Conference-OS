/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_HTTP_URL_MAX_LENGTH,
  httpUrlOrEmptySchema,
  httpUrlSchema,
  HttpUrlValidationError,
  normalizeOptionalHttpUrl,
  normalizeOptionalRtmpUrl,
  optionalHttpUrlSchema,
} from '@/lib/url-validation';

describe('shared HTTP(S) URL validation', () => {
  it.each([
    [' http://example.com/path ', 'http://example.com/path'],
    ['https://example.com/path?q=one#two', 'https://example.com/path?q=one#two'],
    ['https://example.com', 'https://example.com/'],
  ])('normalizes accepted input', (input, expected) => {
    expect(normalizeOptionalHttpUrl(input)).toBe(expected);
  });

  it('normalizes a terminal DNS dot and enforces HTTPS for image sinks', () => {
    expect(normalizeOptionalHttpUrl('https://Example.COM./asset')).toBe(
      'https://example.com/asset'
    );
    expect(
      normalizeOptionalHttpUrl('https://images.example.com/photo.png', {
        kind: 'image',
      })
    ).toBe('https://images.example.com/photo.png');
    expect(() =>
      normalizeOptionalHttpUrl('http://images.example.com/photo.png', {
        label: 'Photo URL',
        kind: 'image',
      })
    ).toThrow('Photo URL must use HTTPS');
  });

  it.each([
    'http://localhost/path',
    'http://sub.localhost/path',
    'http://service.local/path',
    'http://service.internal/path',
    'http://router.home.arpa/path',
    'http://single-label/path',
    'http://127.1/path',
    'http://0x7f000001/path',
    'http://10.0.0.1/path',
    'http://169.254.1.1/path',
    'http://192.168.1.1/path',
    'http://[::1]/path',
    'http://[::ffff:127.0.0.1]/path',
  ])('rejects a non-public hostname: %s', (input) => {
    expect(() => normalizeOptionalHttpUrl(input)).toThrow(/public DNS hostname/);
  });

  it.each([null, undefined, '', '   '])('treats empty input as a clear operation', (input) => {
    expect(normalizeOptionalHttpUrl(input)).toBeNull();
  });

  it.each([
    'javascript:alert(1)',
    'data:text/plain,hello',
    'ftp://example.com/file',
    '/relative/path',
    'https://',
    'https://user:password@example.com/private',
    'https://exa\nmple.com',
    'https://example.com/unencoded space',
  ])('rejects invalid or unsafe input: %s', (input) => {
    expect(() => normalizeOptionalHttpUrl(input)).toThrow(HttpUrlValidationError);
  });

  it('checks both raw and normalized length bounds', () => {
    const prefix = 'https://example.com/';
    const boundary =
      prefix + 'a'.repeat(DEFAULT_HTTP_URL_MAX_LENGTH - prefix.length);
    expect(normalizeOptionalHttpUrl(boundary)).toBe(boundary);
    expect(() => normalizeOptionalHttpUrl(`${boundary}a`)).toThrow(
      HttpUrlValidationError
    );

    const paddedHttp = `${' '.repeat(DEFAULT_HTTP_URL_MAX_LENGTH)}https://example.com`;
    const paddedRtmp = `rtmp://stream.example/live${' '.repeat(
      DEFAULT_HTTP_URL_MAX_LENGTH
    )}`;
    expect(() => normalizeOptionalHttpUrl(paddedHttp)).toThrow(
      /characters or fewer/
    );
    expect(() => normalizeOptionalRtmpUrl(paddedRtmp)).toThrow(
      /characters or fewer/
    );
    expect(httpUrlSchema().safeParse(paddedHttp).success).toBe(false);
    expect(optionalHttpUrlSchema().safeParse(paddedHttp).success).toBe(false);
    expect(httpUrlOrEmptySchema().safeParse(paddedHttp).success).toBe(false);

    const boundedBlank = ' '.repeat(DEFAULT_HTTP_URL_MAX_LENGTH);
    const overlongBlank = `${boundedBlank} `;
    expect(optionalHttpUrlSchema().parse(boundedBlank)).toBeUndefined();
    expect(httpUrlOrEmptySchema().parse(boundedBlank)).toBe('');
    expect(httpUrlSchema().safeParse(overlongBlank).success).toBe(false);
    expect(optionalHttpUrlSchema().safeParse(overlongBlank).success).toBe(false);
    expect(httpUrlOrEmptySchema().safeParse(overlongBlank).success).toBe(false);

    const canonicallyExpanded = `https://example.com/${'é'.repeat(400)}`;
    expect(canonicallyExpanded.length).toBeLessThan(DEFAULT_HTTP_URL_MAX_LENGTH);
    expect(() => normalizeOptionalHttpUrl(canonicallyExpanded)).toThrow(
      /after normalization/
    );
  });

  it('rejects non-string values and never probes the supplied address', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect(() => normalizeOptionalHttpUrl({ href: 'https://example.com' })).toThrow(
      HttpUrlValidationError
    );
    expect(normalizeOptionalHttpUrl('https://example.com/private')).toBe(
      'https://example.com/private'
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('offers required, optional, and explicit-clear Zod adapters', () => {
    expect(httpUrlSchema('Website').parse('https://example.com')).toBe(
      'https://example.com/'
    );
    expect(optionalHttpUrlSchema('Website').parse('  ')).toBeUndefined();
    expect(httpUrlOrEmptySchema('Website').parse('  ')).toBe('');
    expect(httpUrlOrEmptySchema('Website').parse(undefined)).toBeUndefined();
    expect(
      optionalHttpUrlSchema('Website').safeParse('mailto:test@example.com').success
    ).toBe(false);
    expect(
      httpUrlSchema('Photo', DEFAULT_HTTP_URL_MAX_LENGTH, 'image').safeParse(
        'http://images.example.com/photo.png'
      ).success
    ).toBe(false);
  });

  it('supports tighter per-field limits with field-specific errors', () => {
    const result = httpUrlSchema('Profile photo', 32).safeParse(
      `https://example.com/${'a'.repeat(32)}`
    );
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toContain('Profile photo');
      expect(result.error.issues[0]?.message).toContain('32');
    }
  });

  it('validates RTMP transport endpoints separately from browser links', () => {
    expect(normalizeOptionalRtmpUrl(' rtmps://stream.example.com/live ')).toBe(
      'rtmps://stream.example.com/live'
    );
    expect(
      normalizeOptionalRtmpUrl(
        'rtmps://Stream.Example.COM.:8443/live/application?token=example#primary'
      )
    ).toBe(
      'rtmps://stream.example.com:8443/live/application?token=example#primary'
    );
    expect(normalizeOptionalRtmpUrl('')).toBeNull();
    expect(() => normalizeOptionalRtmpUrl('rtmp://stream.example/live key')).toThrow(
      /whitespace/
    );
    expect(() => normalizeOptionalRtmpUrl('https://example.com/live')).toThrow(
      /RTMP or RTMPS/
    );
    expect(() =>
      normalizeOptionalRtmpUrl('rtmp://user:secret@stream.example.com/live')
    ).toThrow(/credentials/);
  });

  it.each([
    'rtmp://',
    'rtmp:live',
    'rtmp:/live',
    'rtmp:///live',
    'rtmps:live',
    'rtmp:user:secret@stream.example.com/live',
    'rtmps:user@stream.example.com/live',
  ])('rejects an opaque or hostless RTMP endpoint: %s', (input) => {
    expect(() => normalizeOptionalRtmpUrl(input)).toThrow(/public hostname/);
  });

  it.each([
    'rtmp://localhost/live',
    'rtmp://stream.internal/live',
    'rtmp://single-label/live',
    'rtmp://127.0.0.1/live',
    'rtmp://127.1/live',
    'rtmp://127.0.1/live',
    'rtmp://10.1/live',
    'rtmp://192.168.1/live',
    'rtmp://0177.1/live',
    'rtmp://0300.0250.1.1/live',
    'rtmp://0x7f.1/live',
    'rtmp://0xc0.0xa8.1.1/live',
    'rtmp://[::1]/live',
  ])('rejects a non-public RTMP hostname: %s', (input) => {
    expect(() => normalizeOptionalRtmpUrl(input)).toThrow(/public DNS hostname/);
  });
});
