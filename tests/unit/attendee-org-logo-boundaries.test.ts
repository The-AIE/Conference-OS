/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from 'vitest';
import { normalizeAttendeeOrgLogo } from '@/lib/attendee-org-logo';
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
  ['https://event.example.org:443/logo.png?q=1#x', context, '/logo.png?q=1#x'],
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
it.each(['https:images.unsplash.com/logo.png', 'https:///images.unsplash.com/logo.png', 'https://images.unsplash.com\\logo.png'])('enforces the image contract in the canonical validator: %s', value => {
  expect(() => normalizeOptionalHttpUrl(value, { kind: 'image' })).toThrow();
});
it('enforces canonical raw length before trimming', () => {
  expect(() => normalizeAttendeeOrgLogo(' '.repeat(2048) + 'https://images.unsplash.com/logo.png', context)).toThrow('2,048');
});
