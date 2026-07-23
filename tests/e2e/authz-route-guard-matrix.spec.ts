/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Role-based route-guard matrix (#588).
 *
 * Motivation: PR #554's gap (organizer nav advertising pages that 403 for a
 * REVIEWER) passed unit tests because nothing exercised real Next.js route
 * guards + middleware. This suite hits a representative route set under each
 * persona and also asserts that every nav link rendered for a role is
 * actually reachable by that role.
 *
 * Auth simulation: see `tests/e2e/helpers/authz-session.ts`. No production
 * seams. Authenticated personas skip when Clerk keys are absent.
 */

import { expect, test, type Page } from '@playwright/test';
import {
  classifyRouteOutcome,
  clearBrowserSession,
  createClerkPersonaUser,
  deleteClerkUser,
  isClerkConfiguredForE2e,
  clerkSkipReason,
  signInWithClerkUser,
  type AuthzPersona,
  type CreatedClerkUser,
  type RouteOutcome,
} from './helpers/authz-session';
import {
  createAuthzEventFixture,
  destroyAuthzEventFixture,
  disconnectAuthzPrisma,
  isLocalDatabaseUrl,
  localDatabaseSkipReason,
  upsertEventMember,
  type AuthzEventFixture,
} from './helpers/authz-fixtures';

/** Representative routes from the issue (slug filled at runtime). */
type RouteKey =
  | 'event_dashboard'
  | 'event_cfp'
  | 'site_admin'
  | 'reviewer'
  | 'public_event';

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
 */
const MATRIX: Record<
  AuthzPersona,
  Record<RouteKey, RouteOutcome>
> = {
  anonymous: {
    event_dashboard: 'fail_closed',
    event_cfp: 'fail_closed',
    site_admin: 'fail_closed',
    reviewer: 'fail_closed',
    public_event: 'allow',
  },
  global_admin: {
    event_dashboard: 'allow',
    event_cfp: 'allow',
    site_admin: 'allow',
    reviewer: 'allow',
    public_event: 'allow',
  },
  event_reviewer: {
    event_dashboard: 'redirect_reviewer',
    event_cfp: 'unauthorized',
    site_admin: 'unauthorized',
    reviewer: 'allow',
    public_event: 'allow',
  },
  event_admin: {
    event_dashboard: 'unauthorized',
    event_cfp: 'unauthorized',
    site_admin: 'unauthorized',
    reviewer: 'allow',
    public_event: 'allow',
  },
  event_owner: {
    event_dashboard: 'unauthorized',
    event_cfp: 'unauthorized',
    site_admin: 'unauthorized',
    reviewer: 'allow',
    public_event: 'allow',
  },
};

function routesForSlug(slug: string): Record<RouteKey, string> {
  return {
    event_dashboard: `/organizer/events/${slug}`,
    event_cfp: `/organizer/events/${slug}/cfp`,
    site_admin: '/organizer/admin',
    reviewer: '/reviewer',
    public_event: `/events/${slug}`,
  };
}

const PERSONA_LABEL: Record<AuthzPersona, string> = {
  anonymous: 'anonymous',
  global_admin: 'global admin (Clerk role=admin)',
  event_reviewer: 'EventMember REVIEWER',
  event_admin: 'EventMember ADMIN',
  event_owner: 'EventMember OWNER',
};

test.describe('authz route-guard matrix (#588)', () => {
  test.describe.configure({ mode: 'serial' });

  let fixture: AuthzEventFixture | undefined;
  const users: Partial<Record<AuthzPersona, CreatedClerkUser>> = {};

  test.beforeAll(async () => {
    // Anonymous-only paths do not need fixtures; create event when we can.
    if (!isLocalDatabaseUrl(process.env.DATABASE_URL)) {
      return;
    }
    const unique = `${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    fixture = await createAuthzEventFixture(unique);

    if (!isClerkConfiguredForE2e()) {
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
    for (const user of Object.values(users)) {
      if (user?.userId) {
        await deleteClerkUser(user.userId);
      }
    }
    await destroyAuthzEventFixture(fixture?.eventId);
    await disconnectAuthzPrisma();
  });

  test('anonymous matrix: protected routes fail closed; public event allows', async ({
    page,
    context,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'desktop-chrome',
      'Authz matrix runs once on desktop-chrome'
    );

    await clearBrowserSession(context);

    // Prefer fixture slug; fall back to seeded public event when DB fixtures
    // were skipped so anonymous public + fail-closed still exercise in CI.
    const slug = fixture?.slug ?? 'all-things-ai-2027';
    const routes = routesForSlug(slug);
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
    test(`${PERSONA_LABEL[persona]} matrix`, async ({ page, context }, testInfo) => {
      test.skip(
        testInfo.project.name !== 'desktop-chrome',
        'Authz matrix runs once on desktop-chrome'
      );
      test.skip(!isClerkConfiguredForE2e(), clerkSkipReason());
      test.skip(
        !isLocalDatabaseUrl(process.env.DATABASE_URL),
        localDatabaseSkipReason()
      );
      test.skip(!fixture, 'Authz event fixture was not created');
      test.skip(!users[persona], `Clerk user for ${persona} was not created`);

      await clearBrowserSession(context);
      await signInWithClerkUser(page, users[persona]!.userId, '/');

      const routes = routesForSlug(fixture!.slug);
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

  test('nav links rendered for a role are reachable ( #554 regression )', async ({
    page,
    context,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'desktop-chrome',
      'Authz matrix runs once on desktop-chrome'
    );
    test.skip(!isClerkConfiguredForE2e(), clerkSkipReason());
    test.skip(
      !isLocalDatabaseUrl(process.env.DATABASE_URL),
      localDatabaseSkipReason()
    );
    test.skip(!fixture, 'Authz event fixture was not created');
    test.skip(!users.global_admin, 'global admin user missing');
    test.skip(!users.event_reviewer, 'event reviewer user missing');
    test.skip(!users.event_admin, 'event admin user missing');

    const slug = fixture!.slug;

    // ── Global admin: every organizer event-nav link must not dead-end ──
    await clearBrowserSession(context);
    await signInWithClerkUser(
      page,
      users.global_admin!.userId,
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

    // ── EventMember REVIEWER: if layout ever admits them onto a CFP shell,
    // nav must not advertise pages that 403. Today nav is empty for members.
    await clearBrowserSession(context);
    await signInWithClerkUser(page, users.event_reviewer!.userId, '/');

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

    // ── EventMember ADMIN: same nav reachability contract ──
    await clearBrowserSession(context);
    await signInWithClerkUser(page, users.event_admin!.userId, '/');
    // Dashboard will unauthorized at page level; still check any rendered nav.
    await page.goto(`/organizer/events/${slug}`, {
      waitUntil: 'domcontentloaded',
    });
    await page
      .waitForLoadState('networkidle', { timeout: 5_000 })
      .catch(() => undefined);
    const memberAdminNav = await collectEventNavHrefs(page);
    for (const href of memberAdminNav) {
      const outcome = await classifyRouteOutcome(page, href);
      expect(
        outcome,
        `EventMember ADMIN nav dead-end: ${href} → ${outcome}`
      ).not.toBe('unauthorized');
    }
  });
});

/**
 * Collect hrefs from the event workspace sidebar nav (desktop + mobile
 * share the same link list via NavContent). Empty when mode is member and
 * isOrganizerNavReachableForEventMember returns false for every segment.
 */
async function collectEventNavHrefs(page: Page): Promise<string[]> {
  const nav = page.locator(
    'nav[aria-label="Event pages"], nav[aria-label="Event navigation"]'
  );
  if ((await nav.count()) === 0) {
    // Fallback: any organizer sidebar links under the event path.
    const links = page.locator('a[href*="/organizer/events/"]');
    const hrefs = await links.evaluateAll((els) =>
      els
        .map((el) => el.getAttribute('href'))
        .filter((h): h is string => Boolean(h))
    );
    return [...new Set(hrefs)].filter(
      (h) => h.startsWith('/organizer/events/') && !h.includes('#')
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
