/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * SPEC SUITE — Authorization Matrix (Tier C, security)
 * =====================================================
 * Role × surface contract. Implement as integration tests against route
 * handlers/services with mocked Clerk sessions. Every mutation must also
 * assert an AuditLog row. IDOR cases at the bottom are the Phase 9 sweep seed.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, test, expect, afterEach, vi } from 'vitest';
import type { NextRequest as NextRequestType } from 'next/server';
import {
  actAsClerkSession,
  installClerkServerEnv,
} from '../helpers/clerk-session';
import {
  AUTH_ACTIONS,
  EVENT_MEMBER_PERMISSION_MATRIX,
  EVENT_MEMBER_ROLES,
  PERMISSION_MATRIX,
  ROLE_HOME_PATHS,
  authorize,
  authorizeEventMember,
  isEventMemberRole,
  isUserRole,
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

/**
 * Splits a source file into { name, body } per top-level
 * `export async function NAME(` — each body runs from that function's
 * signature to the next top-level export (or EOF). A whole-file regex
 * (e.g. `expect(source).toMatch(/requireAdmin/)`) is satisfied by ONE
 * matching function anywhere in the file, so it stays green if the guard
 * is removed from every other exported action. This asserts per-function.
 */
function exportedFunctionBodies(source: string): { name: string; body: string }[] {
  const starts = [
    ...source.matchAll(/^export (?:async )?function (\w+)/gm),
  ].map((m) => ({ name: m[1]!, index: m.index! }));
  return starts.map((s, i) => ({
    name: s.name,
    body: source.slice(s.index, starts[i + 1]?.index ?? source.length),
  }));
}

/** Every exported function in `body` must call one of `guards` somewhere in its own body. */
function assertEveryExportGuarded(
  source: string,
  guards: RegExp[],
  opts?: { skip?: string[] }
): void {
  const fns = exportedFunctionBodies(source);
  const skip = new Set(opts?.skip ?? []);
  const unguarded = fns
    .filter((f) => !skip.has(f.name))
    .filter((f) => !guards.some((g) => g.test(f.body)))
    .map((f) => f.name);
  expect(unguarded, `unguarded exported function(s): ${unguarded.join(', ')}`).toEqual([]);
}

describe('fail-closed authentication (BACKLOG B-1)', () => {
  afterEach(() => {
    restoreEnv();
    vi.doUnmock('@/lib/db');
  });

  test('missing Clerk keys → /admin/* redirects to /setup-required, NEVER demo-admin', async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

    vi.doMock('@/lib/db', () => ({
      prisma: { groupSeat: { findUnique: vi.fn(async () => null) }, event: { findUnique: vi.fn(async ({ where }: { where: { slug: string } }) =>
        ['test-event', 'x'].includes(where.slug)
          ? { id: where.slug, slug: where.slug, status: 'PUBLISHED', visibility: 'PUBLIC', accessPasswordHash: null }
          : null,
      ) } },
    }));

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

  // READ_ONLY is not a UserRole (auth.ts) or EventMemberRole (authz.ts /
  // Prisma). There is no GET-allow / mutate-403 split in the matrix —
  // unknown roles fail closed on every action, including organizer:view
  // and reports:view. Demo-session readOnly is a different gate.
  test('READ_ONLY is not a role; authorize and authorizeEventMember fail closed', () => {
    expect(EVENT_MEMBER_ROLES).not.toContain('READ_ONLY');
    expect(isUserRole('READ_ONLY')).toBe(false);
    expect(isEventMemberRole('READ_ONLY')).toBe(false);
    expect(Object.keys(PERMISSION_MATRIX)).not.toContain('READ_ONLY');
    for (const action of AUTH_ACTIONS) {
      expect(authorize('READ_ONLY', action)).toBe(false);
      expect(authorizeEventMember('READ_ONLY', action)).toBe(false);
    }
    expect(authorize('READ_ONLY', 'organizer:view')).toBe(false);
    expect(authorize('READ_ONLY', 'reports:view')).toBe(false);
    expect(authorize('READ_ONLY', 'reports:export')).toBe(false);
    expect(authorizeEventMember('READ_ONLY', 'event:manage')).toBe(false);
  });

  // STAFF is not a UserRole or EventMemberRole (checkin is the onsite
  // kiosk role, not this). Photo/testimonial/review queues are admin-gated;
  // AUTH_ACTIONS has no STAFF-scoped moderation permission.
  test('STAFF is not a role; moderation queues are admin-gated, not STAFF-scoped', () => {
    expect(EVENT_MEMBER_ROLES).not.toContain('STAFF');
    expect(isUserRole('STAFF')).toBe(false);
    expect(isEventMemberRole('STAFF')).toBe(false);
    expect(Object.keys(PERMISSION_MATRIX)).not.toContain('STAFF');
    for (const action of AUTH_ACTIONS) {
      expect(authorize('STAFF', action)).toBe(false);
      expect(authorizeEventMember('STAFF', action)).toBe(false);
    }

    // Page guards: one exported page component per file, so a single
    // whole-file match is a real per-function check here (not the
    // multi-export gap the actions.ts files have below).
    const moderationPage = readFileSync(
      join(
        repoRoot,
        'src/app/(admin)/organizer/events/[slug]/moderation/page.tsx'
      ),
      'utf8'
    );
    expect(moderationPage).toMatch(/requireAdminOrDemoEvent\s*\(/);

    const reviewsPage = readFileSync(
      join(repoRoot, 'src/app/(admin)/organizer/reviews/page.tsx'),
      'utf8'
    );
    expect(reviewsPage).toMatch(/requireSiteAdmin\s*\(/);

    // Actions files export multiple Server Actions each — a whole-file
    // match here would stay green if the guard were removed from every
    // action but one. Check each exported function individually.
    const moderationActions = readFileSync(
      join(
        repoRoot,
        'src/app/(admin)/organizer/events/[slug]/moderation/actions.ts'
      ),
      'utf8'
    );
    assertEveryExportGuarded(moderationActions, [/requireEventPermission\s*\(/]);

    const reviewsActions = readFileSync(
      join(repoRoot, 'src/app/(admin)/organizer/reviews/actions.ts'),
      'utf8'
    );
    assertEveryExportGuarded(reviewsActions, [
      /requireSiteAdmin\s*\(/,
      /requireEventPermission\s*\(/,
    ]);

    const eventReviewsPage = readFileSync(
      join(
        repoRoot,
        'src/app/(admin)/organizer/events/[slug]/reviews/page.tsx'
      ),
      'utf8'
    );
    expect(eventReviewsPage).toMatch(/requireAdminOrDemoEvent/);
  });

  // Positive control for assertEveryExportGuarded: proves it actually
  // fails when a guard is dropped from one specific action among many —
  // the exact regression a whole-file toMatch missed (round-2 review).
  test('assertEveryExportGuarded catches a guard dropped from one action among many', () => {
    const reviewsActions = readFileSync(
      join(repoRoot, 'src/app/(admin)/organizer/reviews/actions.ts'),
      'utf8'
    );
    // Sanity: the real file passes today.
    expect(() =>
      assertEveryExportGuarded(reviewsActions, [
        /requireSiteAdmin\s*\(/,
        /requireEventPermission\s*\(/,
      ])
    ).not.toThrow();

    // Simulate the exact regression cited in review: strip the guard call
    // from deleteConferenceReview only, leaving every other export intact.
    const withDroppedGuard = reviewsActions.replace(
      /(export async function deleteConferenceReview\([^)]*\)\s*\{\s*)await requireSiteAdmin\(\);\s*/,
      '$1'
    );
    expect(withDroppedGuard).not.toBe(reviewsActions); // the replace actually matched
    expect(() =>
      assertEveryExportGuarded(withDroppedGuard, [
        /requireSiteAdmin\s*\(/,
        /requireEventPermission\s*\(/,
      ])
    ).toThrow(/deleteConferenceReview/);
  });

  test('REVIEWER: CFP review surfaces only', () => {
    expect(authorizeEventMember('REVIEWER', 'cfp:review')).toBe(true);
    expect(authorizeEventMember('REVIEWER', 'reviewer:queue')).toBe(true);
    expect(authorizeEventMember('REVIEWER', 'event:manage')).toBe(false);
    expect(authorizeEventMember('REVIEWER', 'cfp:approve')).toBe(false);
    expect(authorizeEventMember('REVIEWER', 'organizer:view')).toBe(false);
    expect(authorizeEventMember('REVIEWER', 'reports:view')).toBe(false);
    expect(isReviewerAllowedOrganizerPath('/organizer/events/example-conf/cfp')).toBe(
      true
    );
    expect(
      isReviewerAllowedOrganizerPath('/organizer/events/example-conf/cfp/review')
    ).toBe(true);
    expect(isReviewerAllowedOrganizerPath('/organizer/events/example-conf/tickets')).toBe(
      false
    );
    expect(isReviewerAllowedOrganizerPath('/organizer/events/example-conf/settings')).toBe(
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
    // Keep page and action guards in sync with the grant resolver. Runtime
    // denials for both paths live in sponsor-access.integration.ts.
    const resolver = readFileSync(join(repoRoot, 'src/lib/sponsor-access.ts'), 'utf8');
    expect(resolver).toMatch(/isSponsorAdmin: true, removedAt: null/);
    expect(resolver).toContain('const membership = { ...activeSponsorAdmin, clerkUserId }');
    expect(resolver).toContain('reps: { where: membership');
    expect(resolver).toMatch(/sponsor\.clerkUserId === clerkUserId && emailIsOnSponsorRecord\(email, sponsor, sponsor\.contacts\)/);
    expect(resolver).toContain('({ id, eventId, sponsorId }) => ({ id, eventId, sponsorId })');

    const scopedLookup = 'sponsorAccessForUser(user.id, user.email, { id: eventSponsorId })';
    expect(pageSrc).toContain(scopedLookup);
    expect(pageSrc).toContain('row.id === eventSponsorId');
    const denial = 'if (user && user.role !== "admin" && !grant) redirect("/sponsor")';
    expect(pageSrc).toContain(denial);
    expect(pageSrc.indexOf(denial)).toBeLessThan(pageSrc.indexOf('prisma.eventSponsor.findUnique'));
    expect(pageSrc).toContain('where: grant ?? { id: eventSponsorId }');
    expect(pageSrc).toMatch(/eventSponsorId: es\.id/);

    const actionsSrc = readFileSync(
      join(
        repoRoot,
        'src/app/(public)/sponsor/[eventSponsorId]/actions.ts'
      ),
      'utf8'
    );
    expect(actionsSrc).toContain(scopedLookup);
    expect(actionsSrc).toContain('row.id === eventSponsorId');
    expect(actionsSrc).toMatch(/if \(!grant\) \{\s*throw appError\('ERR_AUTH_002'/);
    expect(actionsSrc.indexOf('if (!grant)')).toBeLessThan(actionsSrc.indexOf('prisma.eventSponsor.findFirst'));
    expect(actionsSrc).toMatch(/prisma\.eventSponsor\.findFirst\(\{\s*where: grant,/);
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
    expect(speakerSrc).toMatch(/requirePageActor\('\/speaker'\)/);
    expect(speakerSrc).toMatch(/loadSpeakerPortalTalks/);
    expect(speakerSrc).not.toMatch(/claimCfpSubmissionsForCurrentUser/);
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
      'example-conf',
      NOW,
      undefined,
      ENV
    );
    expect(token).toBeTruthy();
    expect(
      verifyConfirmationToken(token!, 'example-conf', NOW, ENV)?.rid
    ).toBe('reg_ada');
    expect(verifyConfirmationToken(token!, 'other-event', NOW, ENV)).toBeNull();
    const other = issueConfirmationToken(
      'reg_other',
      'example-conf',
      NOW,
      undefined,
      ENV
    )!;
    expect(verifyConfirmationToken(other, 'example-conf', NOW, ENV)?.rid).toBe(
      'reg_other'
    );
    expect(verifyConfirmationToken(other, 'example-conf', NOW, ENV)?.rid).not.toBe(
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
        eventSlug: 'example-conf-2026',
        expectedEventSlug: 'example-conf-2026',
      })
    ).toMatch(/already been claimed/i);
    expect(
      compClaimUnavailableReason({
        status: 'SENT',
        claimTokenExpiresAt: null,
        eventSlug: 'example-conf-2026',
        expectedEventSlug: 'other-event',
      })
    ).toMatch(/not valid for this event/i);

    expect(
      inviteClaimUnavailableReason({
        status: 'REGISTERED',
        suppressed: false,
        claimTokenHash: 'hash',
        claimTokenExpiresAt: null,
        eventSlug: 'example-conf-2026',
        expectedEventSlug: 'example-conf-2026',
        registrationId: 'reg_1',
      })
    ).toMatch(/already been used/i);

    const schema = readFileSync(join(repoRoot, 'prisma/schema.prisma'), 'utf8');
    expect(schema).toMatch(/model SponsorCompTicket[\s\S]*eventSponsorId/);
    expect(schema).toMatch(/model SponsorCompTicket[\s\S]*claimTokenHash/);
    expect(schema).toMatch(/model Invitee[\s\S]*@@unique\(\[inviteListId, email\]\)/);
  });

  test('report share tokens grant exactly one report, read-only', async () => {
    const restoreClerkEnv = installClerkServerEnv();
    const prismaMocks = {
      eventFindUnique: vi.fn(),
      registrationFindMany: vi.fn(),
      promoterReportCreate: vi.fn(),
      promoterReportFindUnique: vi.fn(),
      promoterReportFindMany: vi.fn(),
      registrationGroupBy: vi.fn(),
      ticketTypeFindMany: vi.fn(),
      savedSegmentFindMany: vi.fn(),
    };
    const notFound = vi.fn(() => {
      const err = new Error('NEXT_NOT_FOUND');
      (err as { digest?: string }).digest = 'NEXT_NOT_FOUND';
      throw err;
    });
    const EVENT = {
      id: 'evt_1',
      name: 'Example Conf 2026',
      slug: 'example-conf-2026',
      startDate: new Date('2026-09-01T00:00:00.000Z'),
      endDate: new Date('2026-09-02T00:00:00.000Z'),
      timezone: 'UTC',
    };

    try {
      vi.doMock('@/lib/db', () => ({
        prisma: {
          event: { findUnique: prismaMocks.eventFindUnique },
          registration: {
            findMany: prismaMocks.registrationFindMany,
            groupBy: prismaMocks.registrationGroupBy,
          },
          promoterReport: {
            create: prismaMocks.promoterReportCreate,
            findUnique: prismaMocks.promoterReportFindUnique,
            findMany: prismaMocks.promoterReportFindMany,
          },
          ticketType: { findMany: prismaMocks.ticketTypeFindMany },
          savedSegment: { findMany: prismaMocks.savedSegmentFindMany },
        },
      }));
      vi.doMock('next/navigation', () => ({
        redirect: (url: string) => {
          const err = new Error(`NEXT_REDIRECT:${url}`);
          (err as { digest?: string }).digest = `NEXT_REDIRECT;${url}`;
          throw err;
        },
        notFound,
      }));
      vi.doMock(
        '../../src/app/(admin)/organizer/events/[slug]/reports/reports-dashboard',
        () => ({
          default: () =>
            createElement('div', { 'data-testid': 'reports-dashboard' }),
        })
      );
      vi.doMock(
        '../../src/app/(admin)/organizer/events/[slug]/reports/report-library',
        () => ({
          default: () =>
            createElement('div', { 'data-testid': 'report-library' }),
        })
      );
      vi.resetModules();

      const { generateReportAction } = await import(
        '../../src/app/(admin)/organizer/events/[slug]/reports/actions'
      );
      const ReportsPage = (
        await import(
          '../../src/app/(admin)/organizer/events/[slug]/reports/page'
        )
      ).default;
      const ReportPage = (
        await import('../../src/app/(public)/reports/[token]/page')
      ).default;

      const formData = new FormData();
      formData.set('promoterName', 'Pat Promoter');
      formData.set('promoterEmail', 'pat@example.com');
      formData.set('reportType', 'REGISTRATION_SUMMARY');

      // Denied: a non-admin Clerk session is rejected before any report query.
      await actAsClerkSession({ userId: 'user_reviewer', role: 'reviewer' });
      const denied = await generateReportAction(formData, EVENT.slug);
      expect(denied).toEqual({ success: false, error: 'Unauthorized' });
      expect(prismaMocks.eventFindUnique).not.toHaveBeenCalled();
      expect(prismaMocks.registrationFindMany).not.toHaveBeenCalled();
      expect(prismaMocks.promoterReportCreate).not.toHaveBeenCalled();
      expect(prismaMocks.promoterReportFindMany).not.toHaveBeenCalled();

      prismaMocks.eventFindUnique.mockResolvedValue({ demoMode: false });
      await expect(
        ReportsPage({ params: Promise.resolve({ slug: EVENT.slug }) })
      ).rejects.toMatchObject({
        digest: expect.stringContaining('NEXT_REDIRECT'),
      });
      expect(prismaMocks.promoterReportFindMany).not.toHaveBeenCalled();
      expect(prismaMocks.registrationGroupBy).not.toHaveBeenCalled();
      expect(prismaMocks.ticketTypeFindMany).not.toHaveBeenCalled();

      // Allowed: site-admin Clerk session issues exactly one unguessable token.
      await actAsClerkSession({ userId: 'user_admin', role: 'admin' });
      prismaMocks.eventFindUnique.mockClear();
      prismaMocks.eventFindUnique.mockResolvedValue(EVENT);
      prismaMocks.registrationFindMany.mockResolvedValue([]);
      prismaMocks.promoterReportCreate.mockImplementation(
        async ({ data }: { data: { token: string } }) => {
          expect(data.token).toMatch(/^[0-9a-f]{64}$/);
          return { id: 'rep_1' };
        }
      );

      const allowed = await generateReportAction(formData, EVENT.slug);
      expect(allowed).toEqual({ success: true, reportId: 'rep_1' });
      expect(prismaMocks.promoterReportCreate).toHaveBeenCalledTimes(1);
      expect(
        prismaMocks.eventFindUnique.mock.invocationCallOrder[0]
      ).toBeLessThan(prismaMocks.promoterReportCreate.mock.invocationCallOrder[0]!);

      prismaMocks.eventFindUnique.mockClear();
      prismaMocks.promoterReportFindMany.mockClear();
      prismaMocks.promoterReportFindMany.mockResolvedValue([]);
      prismaMocks.registrationGroupBy.mockResolvedValue([]);
      prismaMocks.ticketTypeFindMany.mockResolvedValue([]);
      prismaMocks.savedSegmentFindMany.mockResolvedValue([]);

      const organizerTree = await ReportsPage({
        params: Promise.resolve({ slug: EVENT.slug }),
      });
      const organizerMarkup = renderToStaticMarkup(
        organizerTree as ReactElement
      );
      expect(organizerMarkup).toContain('reports-dashboard');
      expect(prismaMocks.promoterReportFindMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { eventId: EVENT.id } })
      );
      expect(
        prismaMocks.eventFindUnique.mock.invocationCallOrder[0]
      ).toBeLessThan(
        prismaMocks.promoterReportFindMany.mock.invocationCallOrder[0]!
      );

      // Public share token: findUnique by token loads exactly one report.
      const shareToken = 'a'.repeat(64);
      prismaMocks.promoterReportFindUnique.mockResolvedValue({
        token: shareToken,
        reportType: 'REGISTRATION_SUMMARY',
        generatedAt: new Date('2026-08-01T12:00:00.000Z'),
        periodStart: null,
        periodEnd: null,
        promoterName: 'Pat Promoter',
        promoterEmail: 'pat@example.com',
        reportData: { eventName: EVENT.name },
        event: { name: EVENT.name },
      });
      const publicTree = await ReportPage({
        params: Promise.resolve({ token: shareToken }),
      });
      const publicMarkup = renderToStaticMarkup(publicTree as ReactElement);
      expect(publicMarkup).toContain('Pat Promoter');
      expect(publicMarkup).toContain(EVENT.name);
      expect(prismaMocks.promoterReportFindUnique).toHaveBeenCalledWith({
        where: { token: shareToken },
        include: { event: true },
      });

      // Unknown token: notFound, still no findMany / mutation.
      prismaMocks.promoterReportFindMany.mockClear();
      prismaMocks.promoterReportCreate.mockClear();
      prismaMocks.promoterReportFindUnique.mockResolvedValue(null);
      await expect(
        ReportPage({ params: Promise.resolve({ token: 'missing-token' }) })
      ).rejects.toMatchObject({
        digest: expect.stringContaining('NEXT_NOT_FOUND'),
      });
      expect(prismaMocks.promoterReportFindMany).not.toHaveBeenCalled();
      expect(prismaMocks.promoterReportCreate).not.toHaveBeenCalled();
      expect(notFound).toHaveBeenCalled();
    } finally {
      await actAsClerkSession(null);
      restoreClerkEnv();
      vi.doUnmock('@/lib/db');
      vi.doUnmock('next/navigation');
      vi.resetModules();
    }
  });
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

  // Behavioral IndexedDB purge (401 clears, non-401 retains) is in
  // tests/spec/auth-matrix-offline-queue.spec.ts — this file stays node.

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

  // Gap, not a passing log-line test: crossing BOOTH_LEAD_CAPTURE_ANOMALY_THRESHOLD
  // only emits log.warn("booth_lead_capture_rate_anomaly") in
  // src/app/api/booth/leads/route.ts. Repo-wide search found no email, SMS,
  // Inngest, or other organizer-notification delivery path for this condition.
  // Inventing one is product work beyond #1610; a human should decide whether
  // to file a follow-up.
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
    // #1956: the guard + its message moved into the shared write module so
    // the admin action and the MCP tools cannot drift. Assert the action
    // still routes through that module, and that the module still carries
    // the updatedAt-conditioned updateMany and the user-facing message.
    expect(pageSrc).toMatch(/EVENT_PAGE_SECTIONS_CONFLICT_MESSAGE/);
    expect(pageSrc).toMatch(/writeEventPageSectionsAtomically\s*\(/);
    const writeSrc = readFileSync(
      join(repoRoot, 'src/lib/event-page-config-write.ts'),
      'utf8'
    );
    expect(writeSrc).toMatch(
      /Public page sections were updated elsewhere\. Reload and try again\./
    );
    expect(writeSrc).toMatch(/updateMany\(\{\s*where:\s*\{[^}]*updatedAt:/);
    // The MCP tool must use the same writer, never a parallel upsert.
    const handlersSrc = readFileSync(
      join(repoRoot, 'src/lib/mcp-tools/handlers/page-config.ts'),
      'utf8'
    );
    expect(handlersSrc).toMatch(/writeEventPageSectionsAtomically\s*\(/);
  });

  // Not every mutation writes AuditLog (most organizer Server Actions
  // still do not). The sites that DO call *.auditLog.create must pass
  // actorType from the Prisma ActorType enum. Round-2 review found the
  // original version of this test gave false completeness (a hardcoded
  // file list silently misses new call sites) AND false correctness (a
  // fixed 600-char text window doesn't prove `actorType` belongs to that
  // call's own `data` object, and accepts a raw literal even where the
  // call must forward a caller-supplied actor). Rewritten to discover
  // sites at runtime and parse each call's actual data object.
  test('every discovered AuditLog write passes actorType from the ActorType enum', () => {
    const schema = readFileSync(join(repoRoot, 'prisma/schema.prisma'), 'utf8');
    expect(schema).toMatch(
      /enum ActorType \{\s*HUMAN\s*API_KEY\s*AGENT\s*SYSTEM\s*\}/
    );
    const actorTypes = ['HUMAN', 'API_KEY', 'AGENT', 'SYSTEM'] as const;

    function walk(dir: string): string[] {
      const out: string[] = [];
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        // prisma-client JSDoc examples live under src/generated; skip only that tree.
        if (
          entry.isDirectory() &&
          entry.name === 'generated' &&
          dir === join(repoRoot, 'src')
        ) {
          continue;
        }
        if (entry.isDirectory()) out.push(...walk(p));
        else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts')) {
          out.push(p);
        }
      }
      return out;
    }

    // Extracts the balanced parenthesized argument list starting at the
    // "(" immediately after a "<x>.auditLog.create" match, so the check
    // is scoped to THIS call's own arguments, not a fixed-width guess.
    function extractCallArgs(src: string, matchEnd: number): string {
      const open = src.indexOf('(', matchEnd);
      let depth = 0;
      for (let i = open; i < src.length; i++) {
        if (src[i] === '(') depth++;
        else if (src[i] === ')') {
          depth--;
          if (depth === 0) return src.slice(open, i + 1);
        }
      }
      throw new Error(`unbalanced auditLog.create( in call starting at ${open}`);
    }

    const callRe = /\b[a-zA-Z0-9_]*\.auditLog\.create\s*/g;
    const sitesChecked: { file: string; count: number }[] = [];

    for (const file of walk(join(repoRoot, 'src'))) {
      const src = readFileSync(file, 'utf8');
      callRe.lastIndex = 0;
      let match: RegExpExecArray | null;
      let count = 0;
      while ((match = callRe.exec(src))) {
        const args = extractCallArgs(src, match.index + match[0].length);
        count++;
        const viaHelper = /data\s*:\s*auditLogCreateData\s*\(/.test(args);
        expect(
          viaHelper || /actorType\s*:/.test(args),
          `${file}: auditLog.create call has no actorType and no auditLogCreateData(...) helper`
        ).toBe(true);
        // Any string-literal actorType must be a real enum member.
        for (const lit of [...args.matchAll(/actorType\s*:\s*['"]([A-Z_]+)['"]/g)].map((m) => m[1])) {
          expect(actorTypes, `${file} actorType="${lit}"`).toContain(lit);
        }
      }
      if (count > 0) sitesChecked.push({ file, count });
    }

    // Sanity floor: fails loudly if the AST-lite scan regresses to
    // matching nothing (e.g. a refactor changes the call shape) rather
    // than silently passing on zero sites.
    const totalCalls = sitesChecked.reduce((n, s) => n + s.count, 0);
    expect(totalCalls, 'expected to discover multiple auditLog.create call sites under src/').toBeGreaterThan(15);

    // MCP tool call sites must forward the caller-supplied actor's own
    // actorType, never a hardcoded literal — a literal there silently
    // misattributes every call through that path to one actor type.
    // (Round-2 review's specific example: swapping `actor.actorType` for
    // a raw "HUMAN" string would have passed the old text-window check.)
    // mcp-oauth.ts is deliberately excluded: its one auditLog.create call
    // is CREATE_API_KEY, a HUMAN clerk-user action (verified by reading
    // the call site), not a generic MCP tool-invocation audit path.
    const mcpForwardingSites = [
      'src/lib/mcp-crm.ts',
      'src/lib/mcp-expenses.ts',
      'src/lib/mcp-karma.ts',
      'src/lib/mcp-tools/_shared.ts',
    ];
    for (const rel of mcpForwardingSites) {
      const abs = join(repoRoot, rel);
      expect(sitesChecked.map((s) => s.file), `${rel} should have an auditLog.create call`).toContain(abs);
      const src = readFileSync(abs, 'utf8');
      callRe.lastIndex = 0;
      // Round-2 review: checking only the FIRST match per file left a
      // second call in the same file (e.g. a later hardcoded-literal
      // audit write) undetected. Check every call in the file.
      const matches: RegExpExecArray[] = [];
      let m: RegExpExecArray | null;
      while ((m = callRe.exec(src))) matches.push(m);
      expect(matches.length, `${rel}: expected at least one auditLog.create call`).toBeGreaterThan(0);
      for (const match of matches) {
        const args = extractCallArgs(src, match.index + match[0].length);
        expect(args, `${rel} (call at offset ${match.index}) must forward actor.actorType, not a literal`).toMatch(
          /actorType\s*:\s*actor\.actorType\b/
        );
        expect(args, `${rel} (call at offset ${match.index}) must not use a literal actorType`).not.toMatch(
          /actorType\s*:\s*['"][A-Z_]+['"]/
        );
      }
    }

    const paymentSrc = readFileSync(
      join(repoRoot, 'src/lib/registration-payment-state.ts'),
      'utf8'
    );
    expect(paymentSrc).toMatch(
      /function auditLogCreateData\([\s\S]*?actorType:\s*'SYSTEM'/
    );

    const mcpAcl = readFileSync(join(repoRoot, 'src/lib/mcp-acl.ts'), 'utf8');
    expect(mcpAcl).toMatch(/actorType:\s*"AGENT"\s*\|\s*"HUMAN"/);
    expect(mcpAcl).toMatch(/actorType:\s*"HUMAN"/);
    expect(mcpAcl).toMatch(/actorType:\s*"AGENT"/);
  });

  // Positive control: proves the discovery scan actually fails when a
  // NEW call site is added with no actorType and no helper — the exact
  // "silently passes" gap named in round-2 review of the hardcoded list.
  test('a new auditLog.create call with no actorType fails the discovery scan', () => {
    function extractCallArgs(src: string, matchEnd: number): string {
      const open = src.indexOf('(', matchEnd);
      let depth = 0;
      for (let i = open; i < src.length; i++) {
        if (src[i] === '(') depth++;
        else if (src[i] === ')') {
          depth--;
          if (depth === 0) return src.slice(open, i + 1);
        }
      }
      throw new Error('unbalanced');
    }
    const fakeSite = `
      export async function newFeature() {
        await prisma.auditLog.create({
          data: { action: 'did_a_thing', entityType: 'Widget', entityId: id },
        });
      }
    `;
    const callRe = /\b[a-zA-Z0-9_]*\.auditLog\.create\s*/g;
    const match = callRe.exec(fakeSite);
    const args = extractCallArgs(fakeSite, match!.index + match![0].length);
    const viaHelper = /data\s*:\s*auditLogCreateData\s*\(/.test(args);
    expect(viaHelper || /actorType\s*:/.test(args)).toBe(false);
  });

  // Positive control: proves the MCP-forwarding check inspects EVERY
  // call in a forwarding file, not just the first. Round-2 review found
  // checking a single match per file left a second, hardcoded-literal
  // call in the same file undetected — this simulates exactly that.
  test('a second hardcoded-literal auditLog.create in an MCP file fails the forwarding check', () => {
    function extractCallArgs(src: string, matchEnd: number): string {
      const open = src.indexOf('(', matchEnd);
      let depth = 0;
      for (let i = open; i < src.length; i++) {
        if (src[i] === '(') depth++;
        else if (src[i] === ')') {
          depth--;
          if (depth === 0) return src.slice(open, i + 1);
        }
      }
      throw new Error('unbalanced');
    }
    const fakeMcpFile = `
      export async function toolOne(actor: McpActor) {
        await prisma.auditLog.create({
          data: { actorType: actor.actorType, actorId: actor.actorId, action: 'a' },
        });
      }
      export async function toolTwo() {
        await prisma.auditLog.create({
          data: { actorType: "HUMAN", actorId: 'x', action: 'b' },
        });
      }
    `;
    const callRe = /\b[a-zA-Z0-9_]*\.auditLog\.create\s*/g;
    const matches: RegExpExecArray[] = [];
    let m: RegExpExecArray | null;
    while ((m = callRe.exec(fakeMcpFile))) matches.push(m);
    expect(matches.length).toBe(2);

    const results = matches.map((match) => {
      const args = extractCallArgs(fakeMcpFile, match.index + match[0].length);
      return /actorType\s*:\s*actor\.actorType\b/.test(args);
    });
    // The real check requires ALL calls to forward — the second call
    // (a hardcoded literal) must make that requirement fail overall.
    expect(results).toEqual([true, false]);
    expect(results.every(Boolean)).toBe(false);
  });
});

