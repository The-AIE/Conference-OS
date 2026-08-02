/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * SPEC SUITE — Authorization Matrix (Tier C, security)
 * =====================================================
 * Role × surface contract. Implement as integration tests against route
 * handlers/services with mocked Clerk sessions. Every mutation must also
 * assert an AuditLog row. IDOR cases at the bottom are the Phase 9 sweep seed.
 */
import { describe, test, expect, afterEach, vi } from 'vitest';
import type { NextRequest as NextRequestType } from 'next/server';

// Admin surface renamed /admin -> /organizer 2026-07-17 (BACKLOG F-2, this
// gate applies identically either way; old /admin/* URLs 308 to
// /organizer/* via next.config.ts redirects() for already-authenticated
// users -- unauthenticated hits are caught here, before that redirect
// ever runs, since middleware is outermost in the request pipeline).
const ADMIN_PATH = '/organizer/events';
const PUBLIC_PATH = '/';
const SNAPSHOT_ENV = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in SNAPSHOT_ENV)) delete process.env[key];
  }
  Object.assign(process.env, SNAPSHOT_ENV);
}

async function freshMiddleware() {
  vi.resetModules();
  const [{ default: middleware }, { NextRequest }] = await Promise.all([
    import('../../src/middleware'),
    import('next/server'),
  ]);
  return { middleware, NextRequest: NextRequest as typeof NextRequestType };
}

async function freshAuth() {
  vi.resetModules();
  return import('../../src/lib/auth');
}

describe('fail-closed authentication (BACKLOG B-1)', () => {
  afterEach(restoreEnv);

  test('missing Clerk keys → /admin/* redirects to /setup-required, NEVER demo-admin', async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

    const { middleware, NextRequest } = await freshMiddleware();

    const adminRes = await middleware(new NextRequest(new URL(`http://localhost${ADMIN_PATH}`)));
    expect(adminRes.status).toBe(307);
    expect(adminRes.headers.get('location')).toContain('/setup-required');

    // Public marketing routes must still work — fail-closed blocks the
    // gated surface, it isn't a global outage.
    const publicRes = await middleware(new NextRequest(new URL(`http://localhost${PUBLIC_PATH}`)));
    expect(publicRes.status).toBe(200);
    expect(publicRes.headers.get('location')).toBeNull();

    const demoShortcutRes = await middleware(new NextRequest(new URL('http://localhost/?demo')));
    expect(demoShortcutRes.status).toBe(307);
    expect(demoShortcutRes.headers.get('location')).toBe('http://localhost/?demo=1');

    const sessionDetailRes = await middleware(
      new NextRequest(new URL('http://localhost/events/test-event/schedule/session-123'))
    );
    expect(sessionDetailRes.status).toBe(200);
    expect(sessionDetailRes.headers.get('location')).toBeNull();

    const invoicePdfRes = await middleware(
      new NextRequest(new URL('http://localhost/api/invoices/token-123/pdf'))
    );
    expect(invoicePdfRes.status).toBe(200);
    expect(invoicePdfRes.headers.get('location')).toBeNull();

    for (const path of [
      '/events/test-event/register/group',
      '/events/test-event/register/group/claim/token-123',
      '/events/test-event/register/transfer/token-123',
      '/events/test-event/confirmation?registrationId=registration-123',
    ]) {
      const groupRegistrationRes = await middleware(
        new NextRequest(new URL(`http://localhost${path}`))
      );
      expect(groupRegistrationRes.status).toBe(200);
      expect(groupRegistrationRes.headers.get('location')).toBeNull();
    }

    const { requireAdmin, requireAuth, getCurrentUser, isClerkConfigured } = await freshAuth();
    expect(isClerkConfigured).toBe(false);
    await expect(getCurrentUser()).resolves.toBeNull();
    await expect(requireAuth()).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT;replace;/setup-required'),
    });
    await expect(requireAdmin()).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT;replace;/setup-required'),
    });

    // #385: unknown paths and health must not redirect to setup-required.
    for (const path of ['/no-such-page', '/api/health', '/events/x/icon-abc']) {
      const unknownRes = await middleware(
        new NextRequest(new URL(`http://localhost${path}`))
      );
      expect(unknownRes.status).toBe(200);
      expect(unknownRes.headers.get('location')).toBeNull();
    }
  });

  test('placeholder Clerk keys → same fail-closed behavior', async () => {
    process.env.CLERK_SECRET_KEY = 'sk_test_placeholder';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_placeholder';

    const { middleware, NextRequest } = await freshMiddleware();

    const adminRes = await middleware(new NextRequest(new URL(`http://localhost${ADMIN_PATH}`)));
    expect(adminRes.status).toBe(307);
    expect(adminRes.headers.get('location')).toContain('/setup-required');

    const { requireAdmin, getCurrentUser, isClerkConfigured } = await freshAuth();
    expect(isClerkConfigured).toBe(false);
    await expect(getCurrentUser()).resolves.toBeNull();
    await expect(requireAdmin()).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT;replace;/setup-required'),
    });
  });

  test('current user selects only the verified primary email address', async () => {
    process.env.CLERK_SECRET_KEY = 'sk_test_real';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_real';
    const auth = vi.fn().mockResolvedValue({ userId: 'user_1' });
    const currentUser = vi.fn().mockResolvedValue({
      id: 'user_1',
      primaryEmailAddressId: 'email_primary',
      emailAddresses: [
        {
          id: 'email_secondary',
          emailAddress: 'old@example.com',
          verification: { status: 'verified' },
        },
        {
          id: 'email_primary',
          emailAddress: 'primary@example.com',
          verification: { status: 'verified' },
        },
      ],
      firstName: 'Ada',
      lastName: 'Lovelace',
      imageUrl: 'https://example.com/ada.png',
      publicMetadata: { role: 'admin' },
    });
    vi.doMock('@clerk/nextjs/server', () => ({ auth, currentUser }));

    const { getCurrentUser } = await freshAuth();
    await expect(getCurrentUser()).resolves.toMatchObject({
      id: 'user_1',
      email: 'primary@example.com',
    });

    currentUser.mockResolvedValue({
      id: 'user_1',
      primaryEmailAddressId: 'email_primary',
      emailAddresses: [
        {
          id: 'email_primary',
          emailAddress: 'unverified@example.com',
          verification: { status: 'unverified' },
        },
      ],
      firstName: 'Ada',
      lastName: 'Lovelace',
      imageUrl: 'https://example.com/ada.png',
      publicMetadata: { role: 'admin' },
    });
    await expect(getCurrentUser()).resolves.toMatchObject({
      id: 'user_1',
      email: undefined,
    });

    vi.doUnmock('@clerk/nextjs/server');
  });
});

describe('role matrix on /organizer', () => {
  test.todo('OWNER: full access including permissions page and feature flags');
  test.todo('ADMIN: full access except owner-only (billing, role grants above own level)');
  test.todo('READ_ONLY: can GET every organizer page/report; every mutation returns 403');
  test.todo('STAFF: read + moderation queues (photos, testimonials, reviews) only');
  test.todo('REVIEWER: CFP review surfaces only');
  test.todo('ATTENDEE/anonymous: all /organizer routes redirect to sign-in');
});

describe('portal boundaries (IDOR seeds)', () => {
  test.todo('sponsor A cannot read/write sponsor B roster, leads, contract, booth, virtual booth');
  test.todo('speaker cannot edit another speaker profile or submit assets to another CfpSubmission');
  test.todo('partner EDITOR cannot invite/remove members (LEADER only)');
  test.todo('attendee cannot read another attendee registration, schedule, or dietary data');
  test.todo('roster claim token is single-use and bound to (eventSponsor,email)');
  test.todo('report share tokens grant exactly one report, read-only');
});

describe('lead capture auth (/scan, F-39)', () => {
  test.todo('scan session requires valid BoothStaffToken bound to sponsor+event');
  test.todo('expired/revoked token → 401 and client purges local queue key');
  test.todo('token for sponsor A cannot attribute leads to sponsor B');
  test.todo('offline-queued scans replay with original capture timestamps, idempotent by (token, qrCode, ts)');
  test.todo('rate limit: >30 scans/min per token flags anomaly + notifies organizer');
});

describe('agent/API writes', () => {
  test.todo('API key scopes enforced per endpoint (read cannot write)');
  test.todo('mutations without idempotency key on retry-able endpoints are rejected or deduped');
  test.todo('stale updatedAt (optimistic lock) → 409, no write');
  test.todo('every mutation writes AuditLog with correct actorType');
});
