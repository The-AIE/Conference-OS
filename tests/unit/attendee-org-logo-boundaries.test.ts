/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from 'vitest';
import { normalizeAttendeeOrgLogo } from '@/lib/attendee-org-logo';
import * as validation from '@/lib/url-validation';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';

const context = { installOrigin: 'https://install.example.org', customDomain: 'event.example.org' };
afterEach(() => vi.unstubAllEnvs());
it('preserves allowed external org-mark URLs and rejects denied ones', () => {
  vi.stubEnv('IMAGE_REMOTE_HOSTS', 'cdn.partner.com');
  expect(normalizeAttendeeOrgLogo('https://cdn.partner.com/org-marks/acme.svg?q=1#x', context))
    .toBe('https://cdn.partner.com/org-marks/acme.svg?q=1#x');
  expect(() => normalizeAttendeeOrgLogo('https://denied.example.org/org-marks/acme.svg', context)).toThrow('image policy');
});
it.each([
  ['https://install.example.org:443/org-marks/acme.svg', context, '/org-marks/acme.svg'],
  ['https://event.example.org:443/logo.png?q=1#x', { ...context, currentOrigin: 'https://event.example.org' }, '/logo.png?q=1#x'],
  ['https://install.example.org:8443/org-marks/acme.svg', { ...context, installOrigin: 'https://install.example.org:8443' }, '/org-marks/acme.svg'],
])('drops only equivalent origins: %s', (input, ctx, expected) => {
  expect(normalizeAttendeeOrgLogo(input, ctx)).toBe(expected);
});
it.each(['https://event.example.org:8443/logo.png', 'https://install.example.org:8443/org-marks/acme.svg'])('refuses a different port: %s', input => {
  expect(() => normalizeAttendeeOrgLogo(input, context)).toThrow('image policy');
});
it.each(['https://install.example.org', 'https://preview-144.vercel.app', 'https://www.install.example.org'])('uses the current serving origin: %s', currentOrigin => {
  expect(normalizeAttendeeOrgLogo(currentOrigin + '/brand/logo.png?q=1#x', { ...context, currentOrigin })).toBe('/brand/logo.png?q=1#x');
  expect(() => normalizeAttendeeOrgLogo('https://other-preview.vercel.app/brand/logo.png', { ...context, currentOrigin })).toThrow('image policy');
});
it('does not alias www and apex or weaken local development validation', () => {
  expect(() => normalizeAttendeeOrgLogo('https://www.install.example.org/brand.png', context)).toThrow('image policy');
  const local = { ...context, installOrigin: 'http://localhost:3000', currentOrigin: 'http://localhost:3111' };
  expect(normalizeAttendeeOrgLogo('/org-marks/acme.svg', local)).toBe('/org-marks/acme.svg');
  for (const input of ['http://localhost:3111/logo.png', 'https://localhost:3111/logo.png']) {
    expect(() => normalizeAttendeeOrgLogo(input, local)).toThrow();
  }
});
it.each(['https:images.unsplash.com/logo.png', 'https:///images.unsplash.com/logo.png', 'https://images.unsplash.com\\logo.png'])('repairs shared images and strictly validates attendee images: %s', value => {
  expect(normalizeOptionalHttpUrl(value, { kind: 'image' })).toBe('https://images.unsplash.com/logo.png');
  expect(() => normalizeAttendeeOrgLogo(value, context)).toThrow();
});
it('enforces canonical raw length before trimming', () => {
  expect(() => normalizeAttendeeOrgLogo(' '.repeat(2048) + 'https://images.unsplash.com/logo.png', context)).toThrow('2,048');
});

it('does not treat a stored pre-DNS domain as a serving origin', () => {
  expect(() => normalizeAttendeeOrgLogo('https://event.example.org/logo.png', context)).toThrow('image policy');
  vi.stubEnv('IMAGE_REMOTE_HOSTS', 'event.example.org');
  expect(normalizeAttendeeOrgLogo('https://event.example.org/logo.png', context)).toBe('https://event.example.org/logo.png');
});
it.each(['https:/images.unsplash.com/x.png', 'https:///images.unsplash.com/x.png', 'https://images.unsplash.com\\x.png'])('keeps WHATWG repair at the shared boundary only: %s', input => {
  expect(normalizeOptionalHttpUrl(input, { kind: 'image' })).toBe('https://images.unsplash.com/x.png');
  expect(() => normalizeAttendeeOrgLogo(input, context)).toThrow();
});
it.each(['not-a-url', 'example.com/logo.png'])('reports an invalid shared address accurately: %s', input => {
  expect(() => normalizeOptionalHttpUrl(input, { kind: 'image' })).toThrow('URL must be a valid HTTP(S) address.');
});
it('round trips a saved portable raster path through edit and create', () => {
  const saved = normalizeAttendeeOrgLogo('https://install.example.org/brand/logo.png', context)!;
  expect(saved).toBe('/brand/logo.png');
  expect(normalizeAttendeeOrgLogo(saved + '?v=2', { ...context, existingLogoUrl: saved })).toBe('/brand/logo.png?v=2');
  expect(normalizeAttendeeOrgLogo(saved, context)).toBe(saved);
});

it('keeps mapped current-domain URLs absolute and static paths portable', () => {
  vi.stubEnv('IMAGE_REMOTE_HOSTS', 'event.example.org');
  const active = { ...context, currentOrigin: 'https://event.example.org' };
  expect(normalizeAttendeeOrgLogo('https://event.example.org/brand/dynamic', active)).toBe('https://event.example.org/brand/dynamic');
  expect(normalizeAttendeeOrgLogo('https://event.example.org/brand/logo.png', active)).toBe('/brand/logo.png');
});

it.each(['address', 'protocol', 'whitespace'] as const)('pins reachable typed validation code %s', code => {
  const input = { address: 'https://[', protocol: 'http://images.unsplash.com/logo.png', whitespace: 'https://images.unsplash.com/a b.png' }[code];
  expect(() => normalizeAttendeeOrgLogo(input, context)).toThrow(code === 'whitespace'
    ? 'Organization logo URL cannot contain whitespace, backslashes or control characters.'
    : 'Organization logo URL must be a valid HTTPS address or a safe site path starting with one slash.');
});
it('preserves current-domain image paths matched by the explicit events middleware route', () => {
  vi.stubEnv('IMAGE_REMOTE_HOSTS', 'event.example.org');
  expect(normalizeAttendeeOrgLogo('https://event.example.org/events/other/logo.png', { ...context, currentOrigin: 'https://event.example.org' })).toBe('https://event.example.org/events/other/logo.png');
});

it.each(['/', '/api', '/api/sign-out.png', '/sign-out', '/sign-out/logo.png', '/organizer/logo.png', '/events/other/logo.png', '/trpc/logo.png', '/apix/logo.png', '/trpcfoo/logo.png', '/brand/dynamic', '/brand/logo.PNG', '/brand/logo.SvG', '/brand/logo.svg/extra', '/brand/logo.svgJSON', '/brand/a%2fb.svg', '/brand/a%5cb.svg', '/brand/%2e%2e/logo.svg'])('refuses non-asset portable input %s', input => {
  expect(() => normalizeAttendeeOrgLogo(input, { ...context, currentOrigin: 'https://event.example.org' })).toThrow();
});
it.each(['/brand/conferenceos-mark.svg', '/hero-space-bg.webp', '/help/images/1.0/public-event-home.jpg', '/org-marks/acme.svg?v=2#mark', '/uploads/logo.png'])('keeps real static image paths portable: %s', input => {
  expect(normalizeAttendeeOrgLogo(input, context)).toBe(input);
});
it.each([
  ['https://event.example.org', 'https://event.example.org/brand/dynamic'],
  ['https://install.example.org', 'https://install.example.org/events/conference/logo.png'],
  ['https://www.install.example.org', 'https://www.install.example.org/brand/Logo.SVG'],
])('requires nonportable URL %s to work on all event origins', (currentOrigin, input) => {
  const ctx = { ...context, currentOrigin };
  expect(() => normalizeAttendeeOrgLogo(input, ctx)).toThrow('image policy');
  vi.stubEnv('IMAGE_REMOTE_HOSTS', new URL(input).hostname);
  expect(normalizeAttendeeOrgLogo(input, ctx)).toBe(input);
});
it('checks the custom domain even when the organizer saves from the platform', () => {
  expect(() => normalizeAttendeeOrgLogo('https://install.example.org/brand/dynamic', context)).toThrow('image policy');
  expect(normalizeAttendeeOrgLogo('https://images.unsplash.com/dynamic', context)).toBe('https://images.unsplash.com/dynamic');
});

it.each(['address', 'protocol', 'whitespace'] as const)('maps typed validation code %s independently of wording', code => {
  const spy = vi.spyOn(validation, 'normalizeOptionalHttpUrl').mockImplementationOnce(() => {
    throw new validation.HttpUrlValidationError('Changed shared wording', code);
  });
  try {
    expect(() => normalizeAttendeeOrgLogo('https://images.unsplash.com/logo.png', context)).toThrow(code === 'whitespace'
      ? 'Organization logo URL cannot contain whitespace, backslashes or control characters.'
      : 'Organization logo URL must be a valid HTTPS address or a safe site path starting with one slash.');
  } finally { spy.mockRestore(); }
});
