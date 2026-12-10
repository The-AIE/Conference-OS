/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('IMAGE_REMOTE_HOSTS', 'remote.example.org,x.local,x.internal,home.arpa,123.456');
  vi.stubEnv('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', `pk_test_${btoa('clerk.example.org$')}`);
  vi.stubEnv('UPLOADTHING_TOKEN', '');
});
afterEach(() => vi.unstubAllEnvs());

it('evaluates every emitted image source kind without changing policy', async () => {
  const { buildContentSecurityPolicy, imgSrcAllowsUrl } = await import('@/lib/security-headers');
  const directive = buildContentSecurityPolicy({ nonce: 'test-nonce' }).split('; ').find(s => s.startsWith('img-src '))!;
  const sources = directive.split(' ').slice(1);
  expect(sources).toEqual(expect.arrayContaining(["'self'", 'data:', 'blob:', 'https://remote.example.org', 'https://clerk.example.org', 'https://*.ufs.sh']));
  for (const source of sources) {
    if (source === "'self'") {
      expect(imgSrcAllowsUrl('https://install.example.org:8443/logo.png', 'https://install.example.org:8443')).toBe(true);
      expect(imgSrcAllowsUrl('https://install.example.org/logo.png', 'https://install.example.org:8443')).toBe(false);
    } else if (source === 'data:' || source === 'blob:') {
      expect(imgSrcAllowsUrl(`${source}image`, 'https://install.example.org')).toBe(false);
    } else if (source.includes('*.')) {
      const apex = source.replace('*.', '');
      for (const label of ['a.', 'b.a.']) expect(imgSrcAllowsUrl(source.replace('*.', label) + '/logo.png?q=1#x', 'https://install.example.org')).toBe(true);
      // clerk.com is explicitly allowed for scripts, but not image apexes.
      expect(imgSrcAllowsUrl(apex + '/logo.png', 'https://install.example.org')).toBe(sources.includes(apex));
      expect(imgSrcAllowsUrl(apex + '.evil.test/logo.png', 'https://install.example.org')).toBe(false);
    } else {
      const isPublic = !['x.local', 'x.internal', 'home.arpa', '123.456'].some(host => source === `https://${host}`);
      expect(imgSrcAllowsUrl(source + '/logo.png?q=1#x', 'https://install.example.org')).toBe(isPublic);
      expect(imgSrcAllowsUrl(source + ':8443/logo.png', 'https://install.example.org')).toBe(false);
    }
  }
});
it.each([
  'https://staging.example.org/logo.png', 'https://arbitrary.example.net/logo.png',
  'https://images.unsplash.com.evil.test/logo.png', 'https://a.ufs.sh.evil.test/logo.png',
  'http://images.unsplash.com/logo.png', '//images.unsplash.com/logo.png',
  'https://user:pass@images.unsplash.com/logo.png', 'https://images.unsplash.com\\logo.png',
  'https://images.unsplash.com/a\nb.png', 'https:images.unsplash.com/logo.png',
  'data:image/png;base64,AAAA', 'blob:https://images.unsplash.com/id',
  ...['localhost','x.local','x.internal','home.arpa','127.0.0.1','[::1]','123.456','2130706433']
    .map(host => `https://${host}/logo.png`),
])('rejects unsafe or non-policy image source %s even as self', async url => {
  const { imgSrcAllowsUrl } = await import('@/lib/security-headers');
  expect(imgSrcAllowsUrl(url, 'https://install.example.org')).toBe(false);
  if (/local|internal|arpa|127|::|123|213/.test(url)) {
    expect(imgSrcAllowsUrl(url, new URL(url).origin)).toBe(false);
  }
});
it('retains media behavior and does not let the image list broaden media', async () => {
  const { mediaSrcAllowsUrl, imgSrcAllowsUrl } = await import('@/lib/security-headers');
  expect(mediaSrcAllowsUrl('/video.mp4')).toBe(true);
  expect(mediaSrcAllowsUrl('https://utfs.io/video.mp4')).toBe(true);
  expect(mediaSrcAllowsUrl('https://utfs.io:8443/video.mp4')).toBe(false);
  expect(mediaSrcAllowsUrl('https://remote.example.org/video.mp4')).toBe(false);
  expect(imgSrcAllowsUrl('https://remote.example.org/logo.png', 'https://install.example.org')).toBe(true);
});

it.each([
  ['https://cdn.example.org/logo.png', 'https://cdn.example.org:443', true],
  ['https://cdn.example.org:8443/logo.png', 'https://cdn.example.org:8443', true],
  ['https://cdn.example.org/logo.png', 'https://cdn.example.org:8443', false],
  ['https://cdn.example.org:8443/logo.png', 'https://cdn.example.org', false],
  ['https://a.b.example.org:8443/logo.png', 'https://*.example.org:8443', true],
  ['https://example.org:8443/logo.png', 'https://*.example.org:8443', false],
  ['https://a.example.org/logo.png', 'https://*.example.org:8443', false],
  ['https://cdn.example.org/logo.png', 'http://cdn.example.org', false],
  ['http://cdn.example.org/logo.png', 'https://cdn.example.org', false],
])('matches scheme and effective port: %s against %s', async (url, source, expected) => {
  const { imageSourceAllowsUrl } = await import('@/lib/csp-url');
  expect(imageSourceAllowsUrl(url, 'https://install.example.org', [source])).toBe(expected);
});
