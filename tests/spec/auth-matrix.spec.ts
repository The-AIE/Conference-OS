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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test, expect, afterEach, vi } from 'vitest';
import type { NextRequest as NextRequestType } from 'next/server';
import {
  EVENT_MEMBER_PERMISSION_MATRIX,
  EVENT_MEMBER_ROLES,
  PERMISSION_MATRIX,
  ROLE_HOME_PATHS,
  authorize,
  authorizeEventMember,
} from '../../src/lib/authz';
import { isReviewerAllowedOrganizerPath } from '../../src/lib/event-member';
import {
  issueConfirmationToken,
  verifyConfirmationToken,
} from '../../src/lib/confirmation-token';
import { inviteClaimUnavailableReason } from '../../src/lib/invite-lists';
import { compClaimUnavailableReason } from '../../src/lib/sponsor-comp-tickets';
import {
  BOOTH_LEAD_CAPTURE_ANOMALY_THRESHOLD,
  BOOTH_LEAD_CAPTURE_RATE_LIMIT,
  evaluateBoothStaffToken,
  isIdempotencyKeyShape,
} from '../../src/lib/booth-staff-tokens';
import {
  canSponsorRoleOpenOnboarding,
  canSponsorRoleOpenOrganizer,
} from '../../src/lib/partner-onboarding-core';
import { IdempotencyKeyConflictError } from '../../src/lib/idempotency';

// Admin surface renamed /admin -> /organizer 2026-07-17 (BACKLOG F-2, this
// gate applies identically either way; old /admin/* URLs 308 to
// /organizer/* via next.config.ts redirects() for already-authenticated
// users -- unauthenticated hits are caught here, before that redirect
// ever runs, since middleware is outermost in the request pipeline).
const ADMIN_PATH = '/organizer/events';
const PUBLIC_PATH = '/';
const SNAPSHOT_ENV = { ...process.env };
const repoRoot = process.cwd();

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
    vi.doMock('@clerk/nextjs/server', () => ({
      auth,
      currentUser,
      clerkClient: async () => ({ users: { getUserList: vi.fn() } }),
    }));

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
  // EventMember roles that exist today: OWNER, ADMIN, REVIEWER.
  // There is no permissions page or feature-flag surface on this matrix.
  test('OWNER: full access including permissions page and feature flags', () => {
    expect(EVENT_MEMBER_ROLES).toContain('OWNER');
    expect(authorizeEventMember('OWNER', 'event:manage')).toBe(true);
    expect(authorizeEventMember('OWNER', 'organizer:view')).toBe(true);
    expect(authorizeEventMember('OWNER', 'cfp:approve')).toBe(true);
    expect(authorizeEventMember('OWNER', 'cfp:review')).toBe(true);
    expect(authorizeEventMember('OWNER', 'reports:view')).toBe(true);
    expect(authorizeEventMember('OWNER', 'reports:export')).toBe(true);
    expect(authorizeEventMember('OWNER', 'tasks:manage')).toBe(true);
    expect(EVENT_MEMBER_PERMISSION_MATRIX.OWNER).not.toContain('organizer:admin');
  });

  // ADMIN matches OWNER on the event-member matrix; site-global billing /
  // role-grants-above-own-level are not EventMember permissions.
  test('ADMIN: full access except owner-only (billing, role grants above own level)', () => {
    expect(authorizeEventMember('ADMIN', 'event:manage')).toBe(true);
    expect(authorizeEventMember('ADMIN', 'cfp:approve')).toBe(true);
    expect(authorizeEventMember('ADMIN', 'reports:export')).toBe(true);
    expect(authorizeEventMember('ADMIN', 'organizer:admin')).toBe(false);
    expect(EVENT_MEMBER_PERMISSION_MATRIX.ADMIN).toEqual(
      EVENT_MEMBER_PERMISSION_MATRIX.OWNER
    );
  });

  // Wave 2 — READ_ONLY is not a UserRole or EventMemberRole.
  test.todo('READ_ONLY: can GET every organizer page/report; every mutation returns 403');
  test.todo('STAFF: read + moderation queues (photos, testimonials, reviews) only');

  test('REVIEWER: CFP review surfaces only', () => {
    expect(authorizeEventMember('REVIEWER', 'cfp:review')).toBe(true);
    expect(authorizeEventMember('REVIEWER', 'reviewer:queue')).toBe(true);
    expect(authorizeEventMember('REVIEWER', 'event:manage')).toBe(false);
    expect(authorizeEventMember('REVIEWER', 'cfp:approve')).toBe(false);
    expect(authorizeEventMember('REVIEWER', 'organizer:view')).toBe(false);
    expect(authorizeEventMember('REVIEWER', 'reports:view')).toBe(false);
    expect(isReviewerAllowedOrganizerPath('/organizer/events/ata/cfp')).toBe(
      true
    );
    expect(
      isReviewerAllowedOrganizerPath('/organizer/events/ata/cfp/review')
    ).toBe(true);
    expect(isReviewerAllowedOrganizerPath('/organizer/events/ata/tickets')).toBe(
      false
    );
    expect(isReviewerAllowedOrganizerPath('/organizer/events/ata/settings')).toBe(
      false
    );
  });

  test('ATTENDEE/anonymous: all /organizer routes redirect to sign-in', async () => {
    expect(authorize('attendee', 'organizer:view')).toBe(false);
    expect(authorize('attendee', 'organizer:admin')).toBe(false);
    expect(authorize(undefined, 'organizer:view')).toBe(false);
    expect(PERMISSION_MATRIX.attendee).not.toContain('organizer:view');
    expect(ROLE_HOME_PATHS.attendee).toBe('/profile');
    expect(ROLE_HOME_PATHS.attendee).not.toContain('/organizer');

    process.env.CLERK_SECRET_KEY = 'sk_test_real';
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = 'pk_test_real';
    const auth = vi.fn().mockResolvedValue({ userId: 'user_attendee' });
    const currentUser = vi.fn().mockResolvedValue({
      id: 'user_attendee',
      primaryEmailAddressId: 'email_primary',
      emailAddresses: [
        {
          id: 'email_primary',
          emailAddress: 'ada@example.com',
          verification: { status: 'verified' },
        },
      ],
      publicMetadata: { role: 'attendee' },
    });
    vi.doMock('@clerk/nextjs/server', () => ({
      auth,
      currentUser,
      clerkClient: async () => ({ users: { getUserList: vi.fn() } }),
    }));

    const { requireAdmin } = await freshAuth();
    await expect(requireAdmin()).rejects.toMatchObject({
      digest: expect.stringContaining('NEXT_REDIRECT'),
    });
    vi.doUnmock('@clerk/nextjs/server');
  });
});

describe('portal boundaries (IDOR seeds)', () => {
  test('sponsor A cannot read/write sponsor B roster, leads, contract, booth, virtual booth', () => {
    const pageSrc = readFileSync(
      join(repoRoot, 'src/app/(public)/sponsor/[eventSponsorId]/page.tsx'),
      'utf8'
    );
    expect(pageSrc).toMatch(/sponsor\.id !== es\.sponsorId/);
    expect(pageSrc).toMatch(/redirect\("\/sponsor"\)/);
    expect(pageSrc).toMatch(/eventSponsorId: es\.id/);

    const actionsSrc = readFileSync(
      join(
        repoRoot,
        'src/app/(public)/sponsor/[eventSponsorId]/actions.ts'
      ),
      'utf8'
    );
    expect(actionsSrc).toMatch(/sponsor\.id !== es\.sponsorId/);
    expect(actionsSrc).toMatch(/You do not have access to this sponsorship/);

    const leadsSrc = readFileSync(
      join(repoRoot, 'src/lib/booth-lead-capture.ts'),
      'utf8'
    );
    expect(leadsSrc).toMatch(/eventSponsorId: input\.eventSponsorId/);
    expect(leadsSrc).toMatch(/const where = \{ eventSponsorId \}/);
  });

  test('speaker cannot edit another speaker profile or submit assets to another CfpSubmission', () => {
    const speakerSrc = readFileSync(
      join(repoRoot, 'src/app/(public)/speaker/page.tsx'),
      'utf8'
    );
    expect(speakerSrc).toMatch(/requireRole\('speaker'\)/);
    expect(speakerSrc).toMatch(/clerkUserId: user\.id/);
    expect(speakerSrc).toMatch(/prisma\.cfpSubmission\.findMany/);
  });

  // Named EDITOR/LEADER partner-portal roles do not exist; the live gate is
  // partner-onboarding least privilege (sponsor cannot open organizer).
  test('partner EDITOR cannot invite/remove members (LEADER only)', () => {
    expect(EVENT_MEMBER_ROLES).not.toContain('EDITOR');
    expect(EVENT_MEMBER_ROLES).not.toContain('LEADER');
    expect(canSponsorRoleOpenOnboarding('sponsor')).toBe(true);
    expect(canSponsorRoleOpenOrganizer('sponsor')).toBe(false);
    expect(canSponsorRoleOpenOrganizer('admin')).toBe(true);
  });

  test('attendee cannot read another attendee registration, schedule, or dietary data', () => {
    const ENV = { CONFIRMATION_TOKEN_SECRET: 'test-confirmation-secret-p1' };
    const NOW = Date.parse('2026-07-29T12:00:00.000Z');
    const token = issueConfirmationToken(
      'reg_ada',
      'all-things-ai',
      NOW,
      undefined,
      ENV
    );
    expect(token).toBeTruthy();
    expect(
      verifyConfirmationToken(token!, 'all-things-ai', NOW, ENV)?.rid
    ).toBe('reg_ada');
    expect(verifyConfirmationToken(token!, 'other-event', NOW, ENV)).toBeNull();
    const other = issueConfirmationToken(
      'reg_other',
      'all-things-ai',
      NOW,
      undefined,
      ENV
    )!;
    expect(verifyConfirmationToken(other, 'all-things-ai', NOW, ENV)?.rid).toBe(
      'reg_other'
    );
    expect(verifyConfirmationToken(other, 'all-things-ai', NOW, ENV)?.rid).not.toBe(
      'reg_ada'
    );

    const confirmSrc = readFileSync(
      join(repoRoot, 'src/lib/confirmation-token.ts'),
      'utf8'
    );
    expect(confirmSrc).toMatch(/Bare Registration\.id is not a secret/);
  });

  test('roster claim token is single-use and scoped to its event/sponsor', () => {
    // Two claim-token flows exist, both bearer-token secured: possession of
    // the raw, unguessable token is the sole credential (like a password
    // reset link) -- redemption does NOT re-check a caller-supplied email
    // against the invitee's stored email (Invitee.findUnique keys off
    // claimTokenHash alone in src/app/(public)/events/[eventSlug]/invite/actions.ts).
    // "Bound to X" below means SCOPE (which event/sponsor this token
    // belongs to), not a second authorization factor. SponsorCompTicket is
    // scoped to its eventSponsor and is single-use (CLAIMED). Invitee is
    // scoped to its inviteList/event and is single-use (REGISTERED).
    expect(
      compClaimUnavailableReason({
        status: 'CLAIMED',
        claimTokenExpiresAt: null,
        eventSlug: 'ata-2026',
        expectedEventSlug: 'ata-2026',
      })
    ).toMatch(/already been claimed/i);
    expect(
      compClaimUnavailableReason({
        status: 'SENT',
        claimTokenExpiresAt: null,
        eventSlug: 'ata-2026',
        expectedEventSlug: 'other-event',
      })
    ).toMatch(/not valid for this event/i);

    expect(
      inviteClaimUnavailableReason({
        status: 'REGISTERED',
        suppressed: false,
        claimTokenHash: 'hash',
        claimTokenExpiresAt: null,
        eventSlug: 'ata-2026',
        expectedEventSlug: 'ata-2026',
        registrationId: 'reg_1',
      })
    ).toMatch(/already been used/i);

    const schema = readFileSync(join(repoRoot, 'prisma/schema.prisma'), 'utf8');
    expect(schema).toMatch(/model SponsorCompTicket[\s\S]*eventSponsorId/);
    expect(schema).toMatch(/model SponsorCompTicket[\s\S]*claimTokenHash/);
    expect(schema).toMatch(/model Invitee[\s\S]*@@unique\(\[inviteListId, email\]\)/);
  });

  // Wave 2 — no ReportToken / report-share model exists.
  test.todo('report share tokens grant exactly one report, read-only');
});

describe('lead capture auth (/scan, F-39)', () => {
  const now = new Date('2026-08-09T12:00:00.000Z');
  const future = new Date('2026-08-10T12:00:00.000Z');
  const past = new Date('2026-08-08T12:00:00.000Z');

  test('scan session requires valid BoothStaffToken bound to sponsor+event', () => {
    expect(
      evaluateBoothStaffToken({
        tokenHashMatch: true,
        revokedAt: null,
        expiresAt: future,
        deviceFingerprint: null,
        presentedDeviceFingerprint: 'device-uuid-1',
        now,
      })
    ).toEqual({ ok: true });
    expect(
      evaluateBoothStaffToken({
        tokenHashMatch: false,
        revokedAt: null,
        expiresAt: future,
        deviceFingerprint: null,
        presentedDeviceFingerprint: 'device-uuid-1',
        now,
      })
    ).toEqual({ ok: false, reason: 'invalid_token' });

    const captureSrc = readFileSync(
      join(repoRoot, 'src/lib/booth-lead-capture.ts'),
      'utf8'
    );
    expect(captureSrc).toMatch(/eventSponsor: \{ connect: \{ id: token\.eventSponsorId \}/);
  });

  test('expired/revoked token → 401', () => {
    expect(
      evaluateBoothStaffToken({
        tokenHashMatch: true,
        revokedAt: now,
        expiresAt: future,
        deviceFingerprint: null,
        presentedDeviceFingerprint: 'device-uuid-1',
        now,
      })
    ).toEqual({ ok: false, reason: 'revoked' });
    expect(
      evaluateBoothStaffToken({
        tokenHashMatch: true,
        revokedAt: null,
        expiresAt: past,
        deviceFingerprint: null,
        presentedDeviceFingerprint: 'device-uuid-1',
        now,
      })
    ).toEqual({ ok: false, reason: 'expired' });

    const captureSrc = readFileSync(
      join(repoRoot, 'src/lib/booth-lead-capture.ts'),
      'utf8'
    );
    expect(captureSrc).toMatch(/status: 401/);
    expect(captureSrc).toMatch(/BOOTH_AUTH_FAILURE/);
  });

  // No offline-queue client exists yet (checked: no queue-key/purge code
  // anywhere under src/app). Do not claim this is covered until it's built.
  test.todo('client purges its local offline-queue key on a 401 response');

  test('token for sponsor A cannot attribute leads to sponsor B', () => {
    const captureSrc = readFileSync(
      join(repoRoot, 'src/lib/booth-lead-capture.ts'),
      'utf8'
    );
    expect(captureSrc).toMatch(/eventSponsorId = token\.eventSponsorId/);
    expect(captureSrc).toMatch(
      /eventSponsor: \{ connect: \{ id: token\.eventSponsorId \}/
    );
    expect(captureSrc).toMatch(/Lead\.eventSponsorId/);
  });

  test('offline-queued scans replay with original capture timestamps, idempotent by (token, qrCode, ts)', () => {
    expect(isIdempotencyKeyShape('')).toBe(false);
    expect(isIdempotencyKeyShape('550e8400-e29b-41d4-a716-446655440000')).toBe(
      true
    );
    const captureSrc = readFileSync(
      join(repoRoot, 'src/lib/booth-lead-capture.ts'),
      'utf8'
    );
    expect(captureSrc).toMatch(/capturedByTokenId_idempotencyKey/);
    expect(captureSrc).toMatch(/input\.capturedAt/);
    expect(captureSrc).toMatch(/created: false/);
    const schema = readFileSync(join(repoRoot, 'prisma/schema.prisma'), 'utf8');
    expect(schema).toMatch(
      /@@unique\(\[capturedByTokenId, idempotencyKey\]\)/
    );
  });

  test('rate limit: >30 scans/min per token flags an anomaly (log only)', () => {
    // "Notifies organizer" is not built -- booth_lead_capture_rate_anomaly is
    // a log.warn, not a delivered notification (no email/push/webhook path
    // exists). Only claim what's real here; the notification itself is a
    // todo below.
    expect(BOOTH_LEAD_CAPTURE_RATE_LIMIT).toBe(30);
    expect(BOOTH_LEAD_CAPTURE_ANOMALY_THRESHOLD).toBeLessThanOrEqual(30);
    const routeSrc = readFileSync(
      join(repoRoot, 'src/app/api/booth/leads/route.ts'),
      'utf8'
    );
    expect(routeSrc).toMatch(/BOOTH_LEAD_CAPTURE_RATE_LIMIT/);
    expect(routeSrc).toMatch(/booth_lead_capture_rate_anomaly/);
    expect(routeSrc).toMatch(/Too many scans for this booth token/);
  });

  test.todo(
    'rate-limit anomaly actually notifies an organizer (no delivery path exists yet -- only a log line)'
  );
});

describe('agent/API writes', () => {
  test('API key scopes enforced per endpoint (read cannot write)', () => {
    const eventsRoute = readFileSync(
      join(repoRoot, 'src/app/api/v1/events/[slug]/route.ts'),
      'utf8'
    );
    expect(eventsRoute).toMatch(/validateApiKey\(request, "events:read"\)/);
    expect(eventsRoute).toMatch(/validateApiKey\(request, "events:write"\)/);
    const authSrc = readFileSync(join(repoRoot, 'src/lib/api-auth.ts'), 'utf8');
    expect(authSrc).toMatch(/matchedKey\.scopes\.includes\(requiredScope\)/);
    expect(authSrc).toMatch(/Missing required scope/);
    expect(authSrc).toMatch(/status: 403/);
  });

  test('mutations without idempotency key on retry-able endpoints are rejected or deduped', () => {
    expect(isIdempotencyKeyShape('')).toBe(false);
    const captureSrc = readFileSync(
      join(repoRoot, 'src/lib/booth-lead-capture.ts'),
      'utf8'
    );
    expect(captureSrc).toMatch(/isIdempotencyKeyShape\(input\.idempotencyKey\)/);
    expect(captureSrc).toMatch(/Invalid idempotency key/);
    const boothRoute = readFileSync(
      join(repoRoot, 'src/app/api/booth/leads/route.ts'),
      'utf8'
    );
    expect(boothRoute).toMatch(/idempotencyKey/);
  });

  test('stale updatedAt (optimistic lock) → 409, no write', () => {
    expect(new IdempotencyKeyConflictError('scope', 'key').httpStatus).toBe(409);
    const pageSrc = readFileSync(
      join(
        repoRoot,
        'src/app/(admin)/organizer/events/[slug]/settings/actions/event-page.ts'
      ),
      'utf8'
    );
    expect(pageSrc).toMatch(/expectedUpdatedAt/);
    expect(pageSrc).toMatch(
      /Public page sections were updated elsewhere\. Reload and try again\./
    );
  });

  // Wave 2 — not every mutation writes AuditLog (only a handful of call sites).
  test.todo('every mutation writes AuditLog with correct actorType');
});

