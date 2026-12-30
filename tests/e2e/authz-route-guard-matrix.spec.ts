/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Role-based route-guard matrix (#588 / #690).
 *
 * Motivation: PR #554's gap (organizer nav advertising pages that 403 for a
 * REVIEWER) passed unit tests because nothing exercised real Next.js route
 * guards + middleware. This suite hits a representative route set under each
 * persona and also asserts that every nav link rendered for a role is
 * actually reachable by that role.
 *
 * Auth simulation: see `tests/e2e/helpers/authz-session.ts`. No production
 * seams.
 *
 * - Secret-free PR CI: authenticated personas **skip** when Clerk keys are
 *   absent (anonymous fail-closed still always runs).
 * - Protected `clerk-authz-ci` lane (#690): set `AUTHZ_REQUIRE_REAL_CLERK=1`
 *   so missing credentials **fail** rather than skip. Cross-event denial is
 *   covered when fixtures are available.
 * - Partner-onboarding rows (#1358 / #1356 M4): a redeemed partner-invite
 *   session reaches only its own `/sponsor/onboarding/:inviteId` wizard;
 *   existing personas are denied that wizard. `/partner-onboarding/redeem`
 *   stays public.
 */

import { expect, test, type Page } from '@playwright/test';
import {
  classifyRouteOutcome,
  clearBrowserSession,
  createClerkPersonaUser,
  deleteClerkUser,
  enforceAuthzClerkOrSkip,
  isClerkConfiguredForE2e,
  signInWithClerkUser,
  setupAuthzClerkTestingToken,
  type AuthzPersona,
  type CreatedClerkUser,
  type RouteOutcome,
} from './helpers/authz-session';
import {
  assertAuthzClerkReadyOrThrow,
  isAuthzRequireRealClerk,
} from './helpers/authz-require';
import {
  createAuthzEventFixture,
  createAuthzPartnerOnboardingFixture,
  destroyAuthzEventFixture,
  destroyAuthzPartnerInviteReceipts,
  destroyAuthzSponsors,
  disconnectAuthzPrisma,
  isLocalDatabaseUrl,
  localDatabaseSkipReason,
  upsertEventMember,
  type AuthzEventFixture,
  type AuthzPartnerInviteFixture,
} from './helpers/authz-fixtures';
import {
  runAnonymousVolunteerOrganizerDenial,
  runOwnerVolunteerInterestJourney,
  runReviewerVolunteerOrganizerDenial,
} from './helpers/volunteer-journey';

/** Representative routes from the issue (slug filled at runtime). */
type RouteKey =
  | 'event_dashboard'
  | 'crm_pipeline'
  | 'event_cfp'
  | 'site_admin'
  | 'reviewer'
  | 'public_event'
  | 'site_admin_integrations'
  | 'site_admin_esp'
  | 'event_integrations'
  | 'event_esp'
  | 'partner_wizard'
  | 'partner_redeem';

/**
 * Expected outcomes match production guards after #446 / #554:
 *
 * - Middleware + requireAuth fail closed for anonymous (sign-in / setup-required).
 * - Global Clerk admin: full organizer + reviewer surfaces.
 * - EventMember REVIEWER: non-CFP organizer → /reviewer; CFP page still
 *   requireAdminOrDemoEvent → unauthorized; site admin denied; /reviewer ok.
 * - EventMember OWNER/ADMIN: layout admits mode:member, but child pages still
 *   use requireAdminOrDemoEvent (admin|demo only) → unauthorized on organizer
 *   pages; nav is empty so no dead-end tabs; /reviewer ok via dual-model.
 * - Public event page: always allow for every persona.
 * - Integration config surfaces (#658 — site-admin, not per-event): both
 *   event-level pages (`event_integrations`, `event_esp`) call
 *   `requireAdmin()` directly (verified in source, not `requireAdminOrDemoEvent`),
 *   same as the two site-admin hubs (`site_admin_integrations`, `site_admin_esp`).
 *   `site_admin` itself actually uses `requireAuthorized('organizer:admin')`,
 *   a *different* call — but with the same effective outcome (only the
 *   global Clerk admin role passes it), so all 4 new routes' `anonymous`/
 *   `global_admin`/`event_admin`/`event_owner` rows correctly mirror
 *   `site_admin`'s. **`event_reviewer` is the one row that does NOT
 *   mirror `site_admin`, and does NOT mirror `event_cfp` either**: the
 *   event workspace *layout* (`requireEventWorkspaceAccess`, called before
 *   any child page's own guard) redirects a pure REVIEWER to `/reviewer`
 *   for every non-CFP organizer path — `event_integrations`/`event_esp`
 *   never even reach their own `requireAdmin()` call for that persona, so
 *   they get `redirect_reviewer` like `event_dashboard`, not `unauthorized`
 *   like `event_cfp` (whose extra page-level guard is irrelevant here since
 *   the layout redirect fires first). The two SITE-admin routes have no
 *   event-scoped layout in front of them, so they correctly stay
 *   `unauthorized` for `event_reviewer`, matching `site_admin`.
 * - Partner wizard (#1358): `/sponsor/onboarding/:inviteId` is protected.
 *   Anonymous fail-closes. Signed-in personas whose email is not bound to
 *   that invite get the 200 "Invitation unavailable" page, classified as
 *   `unauthorized`. `/partner-onboarding/redeem` is public (`allow`).
 */
const MATRIX: Record<AuthzPersona, Record<RouteKey, RouteOutcome>> = {
  anonymous: {
    event_dashboard: 'fail_closed',
    crm_pipeline: 'fail_closed',
    event_cfp: 'fail_closed',
    site_admin: 'fail_closed',
    reviewer: 'fail_closed',
    public_event: 'allow',
    site_admin_integrations: 'fail_closed',
    site_admin_esp: 'fail_closed',
    event_integrations: 'fail_closed',
    event_esp: 'fail_closed',
    partner_wizard: 'fail_closed',
    partner_redeem: 'allow',
  },
  global_admin: {
    event_dashboard: 'allow',
    crm_pipeline: 'allow',
    event_cfp: 'allow',
    site_admin: 'allow',
    reviewer: 'allow',
    public_event: 'allow',
    site_admin_integrations: 'allow',
    site_admin_esp: 'allow',
    event_integrations: 'allow',
    event_esp: 'allow',
    // Admin role is allowed by the wizard page only after decideRedeem
    // binds the session email to this invite. The matrix invite is bound
    // to the partner persona, so admin is denied this surface.
    partner_wizard: 'unauthorized',
    partner_redeem: 'allow',
  },
  event_reviewer: {
    event_dashboard: 'redirect_reviewer',
    crm_pipeline: 'redirect_reviewer',
    event_cfp: 'unauthorized',
    site_admin: 'unauthorized',
    reviewer: 'allow',
    public_event: 'allow',
    site_admin_integrations: 'unauthorized',
    site_admin_esp: 'unauthorized',
    // NOT 'unauthorized': the event-workspace layout's own
    // requireEventWorkspaceAccess() redirects a pure REVIEWER to
    // /reviewer for any non-CFP path before this page's requireAdmin()
    // ever runs — same as event_dashboard, not event_cfp.
    event_integrations: 'redirect_reviewer',
    event_esp: 'redirect_reviewer',
    partner_wizard: 'unauthorized',
    partner_redeem: 'allow',
  },
  event_admin: {
    event_dashboard: 'unauthorized',
    crm_pipeline: 'unauthorized',
    event_cfp: 'unauthorized',
    site_admin: 'unauthorized',
    reviewer: 'allow',
    public_event: 'allow',
    site_admin_integrations: 'unauthorized',
    site_admin_esp: 'unauthorized',
    event_integrations: 'unauthorized',
    event_esp: 'unauthorized',
    partner_wizard: 'unauthorized',
    partner_redeem: 'allow',
  },
  event_owner: {
    event_dashboard: 'unauthorized',
    crm_pipeline: 'unauthorized',
    event_cfp: 'unauthorized',
    site_admin: 'unauthorized',
    reviewer: 'allow',
    public_event: 'allow',
    site_admin_integrations: 'unauthorized',
    site_admin_esp: 'unauthorized',
    event_integrations: 'unauthorized',
    event_esp: 'unauthorized',
    partner_wizard: 'unauthorized',
    partner_redeem: 'allow',
  },
};

function routesForSlug(
  slug: string,
  partnerInviteId?: string
): Record<RouteKey, string> {
  return {
    event_dashboard: `/organizer/events/${slug}`,
    crm_pipeline: `/organizer/events/${slug}/crm/pipeline`,
    event_cfp: `/organizer/events/${slug}/cfp`,
    site_admin: '/organizer/admin',
    reviewer: '/reviewer',
    public_event: `/events/${slug}`,
    site_admin_integrations: '/organizer/admin/integrations',
    site_admin_esp: '/organizer/admin/esp',
    event_integrations: `/organizer/events/${slug}/integrations`,
    event_esp: `/organizer/events/${slug}/esp`,
    partner_wizard: partnerInviteId
      ? `/sponsor/onboarding/${partnerInviteId}`
      : '/sponsor/onboarding',
    partner_redeem: '/partner-onboarding/redeem',
  };
}

const PERSONA_LABEL: Record<AuthzPersona, string> = {
  anonymous: 'anonymous',
  global_admin: 'global admin (Clerk role=admin)',
  event_reviewer: 'EventMember REVIEWER',
  event_admin: 'EventMember ADMIN',
  event_owner: 'EventMember OWNER',
};

async function expectNoHorizontalOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: Math.max(
      document.documentElement.scrollWidth,
      document.body.scrollWidth
    ),
  }));
  expect(widths.document).toBeLessThanOrEqual(widths.viewport + 1);
}

test.describe('authz route-guard matrix (#588 / #690)', () => {
  test.describe.configure({ mode: 'serial', timeout: 180_000 });

  /** Primary event — EventMember rows are scoped here only. */
  let fixture: AuthzEventFixture | undefined;
  /** Second event with no memberships — cross-event denial target (#690). */
  let otherEvent: AuthzEventFixture | undefined;
  /** Sponsor-free event for responsive CRM empty-state coverage (#1697). */
  let crmEvent: AuthzEventFixture | undefined;
  /** Redeemed invite bound to the partner persona on event A (#1358). */
  let partnerInvite: AuthzPartnerInviteFixture | undefined;
  /** Redeemed invite bound to a different email on event B (#1358 M4). */
  let foreignPartnerInvite: AuthzPartnerInviteFixture | undefined;
  let ungrantedPartnerInvite: AuthzPartnerInviteFixture | undefined;
  const users: Partial<Record<AuthzPersona, CreatedClerkUser>> = {};
  let partnerUser: CreatedClerkUser | undefined;
  const createdUserIds: string[] = [];

  test.beforeAll(async () => {
    // Protected lane: fail before suite setup if Clerk keys are missing.
    // Secret-free CI still creates DB fixtures and runs anonymous rows.
    if (isAuthzRequireRealClerk()) {
      assertAuthzClerkReadyOrThrow();
      if (!isLocalDatabaseUrl(process.env.DATABASE_URL)) {
        throw new Error(
          'AUTHZ_REQUIRE_REAL_CLERK=1 requires DATABASE_URL on localhost/127.0.0.1 ' +
            '(CI Postgres service). ' +
            localDatabaseSkipReason()
        );
      }
    }

    // Anonymous-only paths do not need fixtures; create events when we can.
    if (!isLocalDatabaseUrl(process.env.DATABASE_URL)) {
      return;
    }
    const unique = `${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    fixture = await createAuthzEventFixture(unique, 'a');
    otherEvent = await createAuthzEventFixture(unique, 'b');
    crmEvent = await createAuthzEventFixture(unique, 'crm-responsive');

    if (isClerkConfiguredForE2e()) {
      partnerUser = await createClerkPersonaUser({
        label: 'partner',
        globalRole: 'sponsor',
      });
      createdUserIds.push(partnerUser.userId);
    }

    partnerInvite = await createAuthzPartnerOnboardingFixture({
      eventId: fixture.eventId,
      email: partnerUser?.email ?? `e2e-authz-partner-a-${unique}@example.com`,
      clerkUserId: partnerUser?.userId ?? null,
      label: 'a',
    });
    ungrantedPartnerInvite = await createAuthzPartnerOnboardingFixture({
      eventId: fixture.eventId,
      email: partnerUser?.email ?? `e2e-authz-partner-a-${unique}@example.com`,
      clerkUserId: partnerUser?.userId ?? null,
      label: 'ungranted',
      omitMembership: true,
    });
    foreignPartnerInvite = await createAuthzPartnerOnboardingFixture({
      eventId: otherEvent.eventId,
      email: `e2e-authz-partner-b-${unique}@example.com`,
      clerkUserId: null,
      label: 'b',
    });

    if (!isClerkConfiguredForE2e()) {
      // Require mode already threw above; secret-free CI continues anonymous-only.
      return;
    }

    users.global_admin = await createClerkPersonaUser({
      label: 'gadmin',
      globalRole: 'admin',
    });
    users.event_reviewer = await createClerkPersonaUser({
      label: 'ereviewer',
      globalRole: 'attendee',
    });
    users.event_admin = await createClerkPersonaUser({
      label: 'eadmin',
      globalRole: 'attendee',
    });
    users.event_owner = await createClerkPersonaUser({
      label: 'eowner',
      globalRole: 'attendee',
    });
    for (const u of Object.values(users)) {
      if (u?.userId) createdUserIds.push(u.userId);
    }

    // Memberships ONLY on event A — event B stays empty for cross-event denials.
    await upsertEventMember({
      eventId: fixture.eventId,
      email: users.event_reviewer.email,
      userId: users.event_reviewer.userId,
      role: 'REVIEWER',
    });
    await upsertEventMember({
      eventId: fixture.eventId,
      email: users.event_admin.email,
      userId: users.event_admin.userId,
      role: 'ADMIN',
    });
    await upsertEventMember({
      eventId: fixture.eventId,
      email: users.event_owner.email,
      userId: users.event_owner.userId,
      role: 'OWNER',
    });
  });

  test.afterAll(async () => {
    // Deterministic cleanup: Clerk users first, then both event fixtures.
    const ids = new Set(createdUserIds);
    for (const user of Object.values(users)) {
      if (user?.userId) ids.add(user.userId);
    }
    for (const userId of ids) {
      await deleteClerkUser(userId);
    }
    await destroyAuthzPartnerInviteReceipts([partnerInvite?.inviteId, ungrantedPartnerInvite?.inviteId, foreignPartnerInvite?.inviteId]);
    await destroyAuthzEventFixture(fixture?.eventId);
    await destroyAuthzEventFixture(otherEvent?.eventId);
    await destroyAuthzEventFixture(crmEvent?.eventId);
    await destroyAuthzSponsors([
      partnerInvite?.sponsorId,
      ungrantedPartnerInvite?.sponsorId,
      foreignPartnerInvite?.sponsorId,
    ]);
    await disconnectAuthzPrisma();
  });

  test('anonymous matrix: protected routes fail closed; public event allows', async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'desktop-chrome',
      'Authz matrix runs once on desktop-chrome'
    );

    await clearBrowserSession(page);
    await setupAuthzClerkTestingToken(page);

    // Prefer fixture slug; fall back to seeded public event when DB fixtures
    // were skipped so anonymous public + fail-closed still exercise in CI.
    const slug = fixture?.slug ?? 'example-conf-2027';
    const routes = routesForSlug(slug, partnerInvite?.inviteId);
    const expected = MATRIX.anonymous;

    for (const key of Object.keys(expected) as RouteKey[]) {
      // Public event for ephemeral DRAFT fixtures is still reachable; for
      // the seed fallback the page is known-good from smoke e2e.
      if (key === 'public_event' && !fixture) {
        // Seeded event may be missing if seed wasn't run — probe generically.
      }
      const outcome = await classifyRouteOutcome(page, routes[key]);
      expect(
        outcome,
        `anonymous × ${key} (${routes[key]}) expected ${expected[key]}, got ${outcome}`
      ).toBe(expected[key]);
    }
  });

  for (const persona of [
    'global_admin',
    'event_reviewer',
    'event_admin',
    'event_owner',
  ] as const) {
    test(`${PERSONA_LABEL[persona]} matrix`, async ({
      page,
    }, testInfo) => {
      test.skip(
        testInfo.project.name !== 'desktop-chrome',
        'Authz matrix runs once on desktop-chrome'
      );
      enforceAuthzClerkOrSkip(test.skip.bind(test));
      if (isAuthzRequireRealClerk()) {
        if (!isLocalDatabaseUrl(process.env.DATABASE_URL)) {
          throw new Error(localDatabaseSkipReason());
        }
        if (!fixture) {
          throw new Error(
            'Authz event fixture was not created under AUTHZ_REQUIRE_REAL_CLERK=1'
          );
        }
        if (!users[persona]) {
          throw new Error(
            `Clerk user for ${persona} was not created under AUTHZ_REQUIRE_REAL_CLERK=1`
          );
        }
        if (!partnerInvite) {
          throw new Error(
            'Partner invite fixture was not created under AUTHZ_REQUIRE_REAL_CLERK=1'
          );
        }
      } else {
        test.skip(
          !isLocalDatabaseUrl(process.env.DATABASE_URL),
          localDatabaseSkipReason()
        );
        test.skip(!fixture, 'Authz event fixture was not created');
        test.skip(!users[persona], `Clerk user for ${persona} was not created`);
        test.skip(!partnerInvite, 'Partner invite fixture was not created');
      }

      await clearBrowserSession(page);
      await setupAuthzClerkTestingToken(page);
      await signInWithClerkUser(page, users[persona]!, '/');

      const routes = routesForSlug(fixture!.slug, partnerInvite?.inviteId);
      const expected = MATRIX[persona];

      for (const key of Object.keys(expected) as RouteKey[]) {
        const outcome = await classifyRouteOutcome(page, routes[key]);
        expect(
          outcome,
          `${persona} × ${key} (${routes[key]}) expected ${expected[key]}, got ${outcome}`
        ).toBe(expected[key]);
      }
    });
  }

  test('partner-invite session reaches only its own onboarding wizard (#1358 M4)', async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'desktop-chrome',
      'Authz matrix runs once on desktop-chrome'
    );
    enforceAuthzClerkOrSkip(test.skip.bind(test));
    if (isAuthzRequireRealClerk()) {
      if (!isLocalDatabaseUrl(process.env.DATABASE_URL)) {
        throw new Error(localDatabaseSkipReason());
      }
      if (!fixture || !otherEvent || !partnerInvite || !foreignPartnerInvite || !ungrantedPartnerInvite) {
        throw new Error(
          'Partner-onboarding fixtures required under AUTHZ_REQUIRE_REAL_CLERK=1'
        );
      }
      if (!partnerUser) {
        throw new Error(
          'Partner Clerk persona was not created under AUTHZ_REQUIRE_REAL_CLERK=1'
        );
      }
    } else {
      test.skip(
        !isLocalDatabaseUrl(process.env.DATABASE_URL),
        localDatabaseSkipReason()
      );
      test.skip(!fixture || !partnerInvite, 'Partner invite fixture was not created');
      test.skip(
        !foreignPartnerInvite,
        'Foreign partner invite fixture was not created'
      );
      test.skip(!partnerUser, 'Partner Clerk persona was not created');
    }
    if (!ungrantedPartnerInvite) {
      throw new Error('Ungranted partner invite fixture was not created');
    }

    await clearBrowserSession(page);
    await setupAuthzClerkTestingToken(page);
    await signInWithClerkUser(page, partnerUser!, '/');

    const ownWizard = await classifyRouteOutcome(page, partnerInvite!.wizardPath);
    expect(
      ownWizard,
      `partner-invite must allow own wizard ${partnerInvite!.wizardPath} (got ${ownWizard})`
    ).toBe('allow');

    const ungranted = await classifyRouteOutcome(page, ungrantedPartnerInvite.wizardPath);
    expect(ungranted, 'redeemed invite with same Clerk subject/email but no scoped grant').toBe('unauthorized');

    const organizerRoutes: RouteKey[] = ['event_dashboard', 'site_admin'];
    const ownOrganizer = routesForSlug(fixture!.slug, partnerInvite!.inviteId);
    for (const key of organizerRoutes) {
      const outcome = await classifyRouteOutcome(page, ownOrganizer[key]);
      expect(
        outcome,
        `partner-invite must not allow ${key} (${ownOrganizer[key]}); got ${outcome}`
      ).not.toBe('allow');
    }

    const foreignOutcome = await classifyRouteOutcome(
      page,
      foreignPartnerInvite!.wizardPath
    );
    expect(
      foreignOutcome,
      `partner-invite must be denied the other org wizard ` +
        `${foreignPartnerInvite!.wizardPath}; got ${foreignOutcome}`
    ).toBe('unauthorized');

    const redeemOutcome = await classifyRouteOutcome(
      page,
      '/partner-onboarding/redeem'
    );
    expect(
      redeemOutcome,
      `partner redeem path is public (got ${redeemOutcome})`
    ).toBe('allow');
  });

  test('cross-event: EventMember of A denied privileged routes on B (#690)', async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'desktop-chrome',
      'Authz matrix runs once on desktop-chrome'
    );
    enforceAuthzClerkOrSkip(test.skip.bind(test));
    if (isAuthzRequireRealClerk()) {
      if (!isLocalDatabaseUrl(process.env.DATABASE_URL)) {
        throw new Error(localDatabaseSkipReason());
      }
      if (!fixture || !otherEvent) {
        throw new Error(
          'Primary + other event fixtures required under AUTHZ_REQUIRE_REAL_CLERK=1'
        );
      }
      if (!users.event_admin || !users.event_reviewer || !users.global_admin) {
        throw new Error(
          'Clerk personas missing under AUTHZ_REQUIRE_REAL_CLERK=1'
        );
      }
    } else {
      test.skip(
        !isLocalDatabaseUrl(process.env.DATABASE_URL),
        localDatabaseSkipReason()
      );
      test.skip(
        !fixture || !otherEvent,
        'Cross-event fixtures were not created'
      );
      test.skip(!users.event_admin, 'event admin user missing');
      test.skip(!users.event_reviewer, 'event reviewer user missing');
      test.skip(!users.global_admin, 'global admin user missing');
    }

    const foreign = routesForSlug(otherEvent!.slug);
    await setupAuthzClerkTestingToken(page);
    // Membership is only on event A. Privileged routes on B must never `allow`
    // for event-scoped personas (unauthorized / redirect_reviewer / fail_closed).
    const denialPersonas: Array<{
      key: 'event_admin' | 'event_reviewer';
      privileged: RouteKey[];
    }> = [
      {
        key: 'event_admin',
        privileged: [
          'event_dashboard',
          'crm_pipeline',
          'event_cfp',
          'site_admin',
        ],
      },
      {
        key: 'event_reviewer',
        privileged: [
          'event_dashboard',
          'crm_pipeline',
          'event_cfp',
          'site_admin',
        ],
      },
    ];

    for (const { key, privileged } of denialPersonas) {
      await clearBrowserSession(page);
      await signInWithClerkUser(page, users[key]!, '/');
      for (const routeKey of privileged) {
        const outcome = await classifyRouteOutcome(page, foreign[routeKey]);
        expect(
          outcome,
          `${key} must not allow cross-event privileged ${routeKey} on B ` +
            `(${foreign[routeKey]}); got ${outcome}`
        ).not.toBe('allow');
      }
      // Public surface of foreign event remains reachable.
      const publicOutcome = await classifyRouteOutcome(
        page,
        foreign.public_event
      );
      expect(
        publicOutcome,
        `${key} public event B should allow (got ${publicOutcome})`
      ).toBe('allow');
    }

    // Site admin (global Clerk admin) may manage any event — control row.
    await clearBrowserSession(page);
    await signInWithClerkUser(page, users.global_admin!, '/');
    for (const routeKey of [
      'event_dashboard',
      'crm_pipeline',
      'event_cfp',
      'site_admin',
    ] as RouteKey[]) {
      const outcome = await classifyRouteOutcome(page, foreign[routeKey]);
      expect(
        outcome,
        `global admin should allow ${routeKey} on event B (got ${outcome})`
      ).toBe('allow');
    }
  });

  test('CRM sponsorship workspace remains keyboard-safe across responsive viewports (#1697)', async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'desktop-chrome',
      'Protected authz lane exercises all responsive viewports in one browser'
    );
    enforceAuthzClerkOrSkip(test.skip.bind(test));
    if (isAuthzRequireRealClerk()) {
      if (!isLocalDatabaseUrl(process.env.DATABASE_URL)) {
        throw new Error(localDatabaseSkipReason());
      }
      if (!crmEvent || !users.global_admin) {
        throw new Error(
          'Sponsor-free CRM event fixture and global admin are required under AUTHZ_REQUIRE_REAL_CLERK=1'
        );
      }
    } else {
      test.skip(
        !isLocalDatabaseUrl(process.env.DATABASE_URL),
        localDatabaseSkipReason()
      );
      test.skip(!crmEvent, 'CRM responsive event fixture was not created');
      test.skip(!users.global_admin, 'global admin user missing');
    }

    await clearBrowserSession(page);
    await setupAuthzClerkTestingToken(page);
    await signInWithClerkUser(page, users.global_admin!, '/');

    const pipelinePath = `/organizer/events/${crmEvent!.slug}/crm/pipeline`;
    const viewports = [
      { name: 'desktop', width: 1280, height: 800 },
      { name: 'tablet', width: 820, height: 1180 },
      { name: 'mobile', width: 390, height: 844 },
    ] as const;

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.goto(pipelinePath, { waitUntil: 'domcontentloaded' });

      await expect(
        page.getByRole('heading', { name: crmEvent!.name })
      ).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Sponsorship portfolio' })
      ).toBeVisible();
      await expect(
        page.getByText('No event sponsorship deals yet.')
      ).toBeVisible();

      const modeNav = page.getByRole('navigation', {
        name: 'Sponsorship workspace mode',
      });
      const portfolioLink = modeNav.getByRole('link', { name: 'Portfolio' });
      const revenueLink = modeNav.getByRole('link', {
        name: 'Revenue cockpit',
      });
      await expect(portfolioLink).toHaveAttribute('aria-current', 'page');

      await revenueLink.focus();
      await expect(revenueLink).toBeFocused();
      await page.keyboard.press('Enter');
      await expect.poll(() => new URL(page.url()).searchParams.get('mode')).toBe(
        'revenue'
      );
      await expect(
        page.getByRole('heading', { name: 'Revenue cockpit' })
      ).toBeVisible();
      await expect(
        page.getByText('No qualified sponsorship deals yet.')
      ).toBeVisible();

      const revenueModeNav = page.getByRole('navigation', {
        name: 'Sponsorship workspace mode',
      });
      const revenuePortfolioLink = revenueModeNav.getByRole('link', {
        name: 'Portfolio',
      });
      const activeRevenueLink = revenueModeNav.getByRole('link', {
        name: 'Revenue cockpit',
      });
      await expect(activeRevenueLink).toHaveAttribute('aria-current', 'page');
      await revenuePortfolioLink.focus();
      await expect(revenuePortfolioLink).toBeFocused();
      await page.keyboard.press('Enter');
      await expect.poll(() => new URL(page.url()).searchParams.get('mode')).toBe(
        null
      );
      await expect(
        page.getByRole('heading', { name: 'Sponsorship portfolio' })
      ).toBeVisible();

      await expectNoHorizontalOverflow(page);
      const currentModeNav = page.getByRole('navigation', {
        name: 'Sponsorship workspace mode',
      });
      for (const link of [
        currentModeNav.getByRole('link', { name: 'Portfolio' }),
        currentModeNav.getByRole('link', { name: 'Revenue cockpit' }),
      ]) {
        const box = await link.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
        expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      }

      const screenshot = await page.screenshot({ fullPage: true });
      await testInfo.attach(`crm-workspace-${viewport.name}`, {
        body: screenshot,
        contentType: 'image/png',
      });
    }
  });

  test('nav links rendered for a role are reachable ( #554 regression )', async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'desktop-chrome',
      'Authz matrix runs once on desktop-chrome'
    );
    enforceAuthzClerkOrSkip(test.skip.bind(test));
    if (isAuthzRequireRealClerk()) {
      if (!isLocalDatabaseUrl(process.env.DATABASE_URL)) {
        throw new Error(localDatabaseSkipReason());
      }
      if (!fixture) {
        throw new Error(
          'Authz event fixture was not created under AUTHZ_REQUIRE_REAL_CLERK=1'
        );
      }
      if (!users.global_admin || !users.event_reviewer || !users.event_admin) {
        throw new Error(
          'Required Clerk personas missing under AUTHZ_REQUIRE_REAL_CLERK=1'
        );
      }
    } else {
      test.skip(
        !isLocalDatabaseUrl(process.env.DATABASE_URL),
        localDatabaseSkipReason()
      );
      test.skip(!fixture, 'Authz event fixture was not created');
      test.skip(!users.global_admin, 'global admin user missing');
      test.skip(!users.event_reviewer, 'event reviewer user missing');
      test.skip(!users.event_admin, 'event admin user missing');
    }

    const slug = fixture!.slug;

    // ── Global admin: every organizer event-nav link must not dead-end ──
    await clearBrowserSession(page);
    await setupAuthzClerkTestingToken(page);
    await signInWithClerkUser(
      page,
      users.global_admin!,
      `/organizer/events/${slug}/analytics`
    );
    await page.goto(`/organizer/events/${slug}/analytics`, {
      waitUntil: 'domcontentloaded',
    });
    await expect(page).not.toHaveURL(/\/(sign-in|setup-required|unauthorized)/);

    const adminNavHrefs = await collectEventNavHrefs(page);
    expect(
      adminNavHrefs.length,
      'global admin should see organizer event nav tabs'
    ).toBeGreaterThan(0);

    for (const href of adminNavHrefs) {
      const outcome = await classifyRouteOutcome(page, href);
      expect(
        outcome,
        `global admin nav link ${href} must be reachable (got ${outcome})`
      ).toBe('allow');
    }

    await page.goto(`/organizer/events/${slug}/projects`, {
      waitUntil: 'domcontentloaded',
    });
    const teamLink = page.getByRole('link', { name: /team/i });
    await expect(teamLink, 'global admin must see the Team link').toBeVisible();
    await expect(teamLink).toHaveAttribute(
      'href',
      `/organizer/events/${slug}/projects/team`
    );
    await teamLink.click();
    await page.waitForURL(`**/organizer/events/${slug}/projects/team`);
    await expect(
      page.getByRole('heading', { name: 'Team', level: 1 }),
      'global admin must actually land on the Team page'
    ).toBeVisible();

    // ── EventMember REVIEWER: if layout ever admits them onto a CFP shell,
    // nav must not advertise pages that 403. Reviewer nav stays empty; their
    // bounded workflow remains the public /reviewer portal.
    await clearBrowserSession(page);
    await signInWithClerkUser(page, users.event_reviewer!, '/');

    // Force a CFP organizer URL — layout may admit REVIEWER; page may 403.
    await page.goto(`/organizer/events/${slug}/cfp`, {
      waitUntil: 'domcontentloaded',
    });
    await page
      .waitForLoadState('networkidle', { timeout: 5_000 })
      .catch(() => undefined);

    const reviewerNav = await collectEventNavHrefs(page);
    for (const href of reviewerNav) {
      const outcome = await classifyRouteOutcome(page, href);
      expect(
        outcome,
        `REVIEWER nav dead-end at unauthorized: ${href} → ${outcome}`
      ).not.toBe('unauthorized');
      expect(
        ['allow', 'redirect_reviewer'] as RouteOutcome[],
        `REVIEWER nav must resolve allow or redirect_reviewer: ${href} → ${outcome}`
      ).toContain(outcome);
    }

    // ── EventMember ADMIN: only event-scoped guarded pages are advertised ──
    await clearBrowserSession(page);
    await signInWithClerkUser(page, users.event_admin!, '/');
    await page.goto(`/organizer/events/${slug}/projects`, {
      waitUntil: 'domcontentloaded',
    });
    await page
      .waitForLoadState('networkidle', { timeout: 5_000 })
      .catch(() => undefined);
    const memberAdminNav = await collectEventNavHrefs(page);
    expect(memberAdminNav).toEqual([
      `/organizer/events/${slug}/speaker-cards`,
      `/organizer/events/${slug}/community-applications`,
      `/organizer/events/${slug}/projects`,
    ]);
    for (const href of memberAdminNav) {
      const outcome = await classifyRouteOutcome(page, href);
      expect(
        outcome,
        `EventMember ADMIN nav dead-end: ${href} → ${outcome}`
      ).toBe('allow');
    }

    const teamHref = `/organizer/events/${slug}/projects/team`;
    const memberTeamOutcome = await classifyRouteOutcome(page, teamHref);
    expect(
      memberTeamOutcome,
      'EventMember ADMIN must not reach projects/team directly'
    ).toBe('unauthorized');
    expect(
      new URL(page.url()).pathname,
      'must land on /unauthorized'
    ).toBe('/unauthorized');
  });
});

/**
 * Collect hrefs from the event workspace sidebar nav (desktop + mobile
 * share the same link list via NavContent). REVIEWER stays empty; OWNER/ADMIN
 * only receive segments with matching event-scoped page guards.
 */
async function collectEventNavHrefs(page: Page): Promise<string[]> {
  // A denied viewer correctly lands outside the event workspace entirely
  // (e.g. REVIEWER redirected to /unauthorized from a page their role can't
  // reach) — no sidebar nav is ever mounted there, and that is not the
  // "markup changed" failure this function guards against. Only pages that
  // are supposed to render the workspace shell get the fail-closed throw.
  if (new URL(page.url()).pathname === '/unauthorized') {
    return [];
  }

  const nav = page.locator(
    '#event-desktop-navigation, #event-mobile-navigation-dialog #event-mobile-navigation'
  );
  const navCount = await nav.count();
  if (navCount === 0) {
    throw new Error(
      'collectEventNavHrefs: found neither #event-desktop-navigation nor ' +
        '#event-mobile-navigation-dialog #event-mobile-navigation. The organizer sidebar nav ' +
        'markup may have changed — refusing to fall back to a page-wide link scrape, which is ' +
        'how this exact class of bug (#1963) went undetected.'
    );
  }

  const hrefs = await nav
    .first()
    .locator('a[href]')
    .evaluateAll((els) =>
      els
        .map((el) => el.getAttribute('href'))
        .filter((h): h is string => Boolean(h))
    );
  return [...new Set(hrefs)];
}

/**
 * Clerk-independent oracle for collectEventNavHrefs (#1963). Static HTML via
 * page.setContent — no Clerk, no DB, no dev server. The positive case is the
 * assertion that would have caught the original page-wide scrape defect.
 */
test.describe('collectEventNavHrefs selector oracle (#1963)', () => {
  const NAV_ANALYTICS = '/organizer/events/acme-2027/analytics';
  const NAV_PROJECTS = '/organizer/events/acme-2027/projects';
  const DECOY_TEAM = '/organizer/events/acme-2027/projects/team';
  const PUBLIC_COLLISION = '/public-event-mobile';

  test('returns only sidebar nav hrefs and excludes in-page decoy links', async ({
    page,
  }) => {
    await page.setContent(`
      <aside aria-label="Acme 2027 event navigation">
        <nav id="event-desktop-navigation" aria-label="Acme 2027 event pages">
          <a href="${NAV_ANALYTICS}">Analytics</a>
          <a href="${NAV_PROJECTS}">Projects</a>
        </nav>
      </aside>
      <a href="${DECOY_TEAM}">Team</a>
    `);

    const hrefs = await collectEventNavHrefs(page);
    expect(hrefs).toEqual([NAV_ANALYTICS, NAV_PROJECTS]);
    expect(hrefs).not.toContain(DECOY_TEAM);
  });

  test('throws when neither organizer nav id is present (fail closed)', async ({
    page,
  }) => {
    await page.setContent(`
      <a href="${DECOY_TEAM}">Team</a>
    `);

    await expect(collectEventNavHrefs(page)).rejects.toThrow(
      /refusing to fall back to a page-wide link scrape/
    );
  });

  test('matches only #event-mobile-navigation inside #event-mobile-navigation-dialog', async ({
    page,
  }) => {
    await page.setContent(`
      <nav id="event-mobile-navigation" aria-label="Event navigation mobile">
        <a href="${PUBLIC_COLLISION}">Public collision</a>
      </nav>
      <aside id="event-mobile-navigation-dialog" aria-label="Acme 2027 event navigation">
        <nav id="event-mobile-navigation" aria-label="Acme 2027 event pages">
          <a href="${NAV_ANALYTICS}">Analytics</a>
        </nav>
      </aside>
    `);

    const hrefs = await collectEventNavHrefs(page);
    expect(hrefs).toEqual([NAV_ANALYTICS]);
    expect(hrefs).not.toContain(PUBLIC_COLLISION);
  });

  test('returns empty (does not throw) when a denied viewer lands on /unauthorized', async ({
    page,
  }) => {
    // A denied viewer (e.g. REVIEWER redirected out of a CFP page they can't
    // reach) lands entirely outside the event workspace shell — no sidebar
    // nav is ever mounted there. That is a correct "nothing advertised"
    // outcome, not the "markup changed" case the fail-closed throw guards
    // against (round-2 finding).
    await page.route('**/unauthorized', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' })
    );
    await page.goto('https://example.test/unauthorized');

    const hrefs = await collectEventNavHrefs(page);
    expect(hrefs).toEqual([]);
  });
});

// Registered outside the serial matrix so the existing rows keep their order.
// The protected workflow runs this file only, so the journey has to live here.
test('volunteer interest owner configures the program and works the same profile', async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  test.skip(testInfo.project.name !== 'desktop-chrome', 'desktop-chrome only');
  enforceAuthzClerkOrSkip(test.skip.bind(test));
  test.skip(!isLocalDatabaseUrl(process.env.DATABASE_URL), localDatabaseSkipReason());
  await runOwnerVolunteerInterestJourney(page, testInfo);
});

test('volunteer interest anonymous organizer route fails closed', async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  test.skip(testInfo.project.name !== 'desktop-chrome', 'desktop-chrome only');
  test.skip(!isLocalDatabaseUrl(process.env.DATABASE_URL), localDatabaseSkipReason());
  await runAnonymousVolunteerOrganizerDenial(page);
});

test('volunteer interest reviewer is redirected away from the organizer page', async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  test.skip(testInfo.project.name !== 'desktop-chrome', 'desktop-chrome only');
  enforceAuthzClerkOrSkip(test.skip.bind(test));
  test.skip(!isLocalDatabaseUrl(process.env.DATABASE_URL), localDatabaseSkipReason());
  await runReviewerVolunteerOrganizerDenial(page);
});
