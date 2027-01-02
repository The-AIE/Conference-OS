/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/mail-capture/route';
import { recordCapturedMail, resetCapturedMailForTests } from '@/lib/mail-capture';

const SECRET = 'cron-secret-for-mail-capture-tests';

beforeEach(() => {
  resetCapturedMailForTests();
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubEnv('MAIL_CAPTURE_MODE', 'capture');
  vi.stubEnv('CRON_SECRET', SECRET);
});

afterEach(() => {
  resetCapturedMailForTests();
  vi.unstubAllEnvs();
});

it('lets preview smoke read captured mail with CRON_SECRET', async () => {
  recordCapturedMail({
    mode: 'capture',
    to: 'attendee@example.com',
    deliveredTo: [],
    subject: 'Registration confirmed — Example Conf',
    html: '<p>Hi</p>',
  });
  const response = await GET(
    new Request('http://localhost/api/mail-capture', {
      headers: { authorization: `Bearer ${SECRET}` },
    })
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  await expect(response.json()).resolves.toMatchObject({
    captures: [
      expect.objectContaining({
        subject: 'Registration confirmed — Example Conf',
        to: ['attendee@example.com'],
      }),
    ],
  });
});

it('refuses an unauthenticated capture read', async () => {
  const response = await GET(new Request('http://localhost/api/mail-capture'));
  expect(response.status).toBe(401);
});

it('returns 401 when the bearer token has the same character length but a different byte length', async () => {
  const response = await GET(
    new Request('http://localhost/api/mail-capture', {
      headers: { authorization: `Bearer ${'é'.repeat(SECRET.length)}` },
    })
  );
  expect(response.status).toBe(401);
});

it('hides the capture sink in production unless capture mode is explicit', async () => {
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('MAIL_CAPTURE_MODE', '');
  const response = await GET(
    new Request('http://localhost/api/mail-capture', {
      headers: { authorization: `Bearer ${SECRET}` },
    })
  );
  expect(response.status).toBe(404);
});

it('hides the capture sink on self-hosted production unless capture mode is explicit', async () => {
  vi.stubEnv('VERCEL_ENV', '');
  vi.stubEnv('NEXT_PUBLIC_APP_ENV', 'production');
  vi.stubEnv('MAIL_CAPTURE_MODE', '');
  const response = await GET(
    new Request('http://localhost/api/mail-capture', {
      headers: { authorization: `Bearer ${SECRET}` },
    })
  );
  expect(response.status).toBe(404);
});
