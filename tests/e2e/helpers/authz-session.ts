/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Authenticated-session helper for role-based route-guard e2e (#588 / #690).
 *
 * ## Auth simulation pattern (do not invent alternatives)
 *
 * ConferenceOS has **no production auth bypass**. Sessions are read only via
 * Clerk (`auth()` / `currentUser()` from `@clerk/nextjs/server`) and
 * EventMember / CfpReviewer rows in the database. Existing e2e (smoke,
 * ticketing) only assert fail-closed / public / DB-backed public flows —
 * they never mint a signed-in browser session.
 *
 * This helper is the minimal authenticated-session path consistent with
 * that model:
 *
 * 1. **Anonymous** — empty browser context (no cookies). Always runnable.
 * 2. **Signed-in roles** — when real Clerk keys are present (same
 *    `isClerkConfigured` rules as `src/lib/auth.ts`), use `@clerk/backend`
 *    (already a runtime dependency) to:
 *      - create ephemeral users with the needed `publicMetadata.role`
 *      - establish a browser session on the app's own origin via Clerk's
 *        Playwright password sign-in helper with a testing token installed
 *        before navigation
 * 3. **Event-scoped roles** — seed `EventMember` rows with Prisma against
 *    the same `DATABASE_URL` the app uses (same fixture style as
 *    `ticketing-lists.spec.ts`).
 *
 * When Clerk keys are missing or placeholder:
 * - **Secret-free PR CI** — callers `test.skip` authenticated rows with a
 *   visible reason so untrusted/fork contexts stay green.
 * - **Protected lane (#690)** — set `AUTHZ_REQUIRE_REAL_CLERK=1`; missing
 *   credentials must **fail** (see `authz-require.ts`), never skip.
 *
 * ### Required env for authenticated rows
 * - `CLERK_SECRET_KEY` (non-placeholder)
 * - `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (non-placeholder)
 * - App under test must be built/started with the same keys
 * - `DATABASE_URL` for EventMember fixtures (localhost only for mutations)
 * - Optional: `AUTHZ_REQUIRE_REAL_CLERK=1` (protected CI only)
 */

import { createClerkClient, type User } from '@clerk/backend';
import {
  clerk,
  clerkSetup,
  setupClerkTestingToken,
} from '@clerk/testing/playwright';
import type { Page } from '@playwright/test';
import {
  assertAuthzClerkReadyOrThrow,
  clerkAuthzMissingReason,
  evaluateAuthzClerkGate,
  isClerkConfiguredFromEnv,
} from './authz-require';

/** Mirrors `isClerkConfigured` in `src/lib/auth.ts` / middleware. */
export function isClerkConfiguredForE2e(): boolean {
  return isClerkConfiguredFromEnv(process.env);
}

export function clerkSkipReason(): string {
  return clerkAuthzMissingReason();
}

export async function setupAuthzClerkTestingToken(page: Page): Promise<void> {
  if (!isClerkConfiguredForE2e()) return;
  await ensureClerkTestingSetupForWorker();
  await setupClerkTestingToken({ page });
}

let clerkWorkerSetup: Promise<void> | undefined;

async function ensureClerkTestingSetupForWorker(): Promise<void> {
  clerkWorkerSetup ??= clerkSetup();
  await clerkWorkerSetup;
}

function clerkHandshakeLoopMessage(action: string): string {
  if (process.env.BASE_URL?.startsWith('https://')) {
    return (
      `Clerk handshake redirect loop while ${action}. ` +
      'This looks like a Clerk dev-instance handshake loop. The HTTPS test ' +
      'origin is active, so the SameSite=None handshake-cookie hypothesis is ' +
      'not supported; inspect the Clerk handshake configuration or session ' +
      'state instead.'
    );
  }
  return (
    `Clerk handshake redirect loop while ${action}. ` +
    'This looks like a Clerk dev-instance handshake loop; likely cause: ' +
    'the SameSite=None handshake cookie is not being stored because the ' +
    'test origin is not HTTPS.'
  );
}

/**
 * For authenticated matrix rows: skip in secret-free CI, hard-fail when
 * `AUTHZ_REQUIRE_REAL_CLERK=1` and keys are missing/placeholder.
 */
export function enforceAuthzClerkOrSkip(
  skip: (condition: boolean, description?: string) => void
): void {
  const gate = evaluateAuthzClerkGate(process.env);
  if (gate.ok) return;
  if (gate.mode === 'fail') {
    assertAuthzClerkReadyOrThrow(process.env);
  }
  skip(true, gate.reason);
}

export type AuthzPersona =
  | 'anonymous'
  | 'global_admin'
  | 'event_reviewer'
  | 'event_admin'
  | 'event_owner';

export type CreatedClerkUser = {
  userId: string;
  email: string;
  password: string;
  /** Clerk publicMetadata.role (global), not EventMemberRole. */
  globalRole: string;
};

function requireClerkSecret(): string {
  const secret = process.env.CLERK_SECRET_KEY;
  if (!secret || secret.includes('placeholder')) {
    throw new Error(clerkSkipReason());
  }
  return secret;
}

export function createE2eClerkClient() {
  return createClerkClient({ secretKey: requireClerkSecret() });
}

function uniqueSuffix(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Create an ephemeral Clerk user for one e2e run. Callers should delete via
 * {@link deleteClerkUser} in afterAll/finally.
 */
export async function createClerkPersonaUser(opts: {
  /** Stable label used in email + lastName. */
  label: string;
  /** Clerk publicMetadata.role (e.g. admin, attendee). */
  globalRole: string;
}): Promise<CreatedClerkUser> {
  const clerk = createE2eClerkClient();
  const suffix = uniqueSuffix();
  const email = `e2e-authz-${opts.label}-${suffix}+clerk_test@example.com`;
  const password = `E2eAuthz!${suffix}Aa1`;

  const user: User = await clerk.users.createUser({
    emailAddress: [email],
    password,
    firstName: 'E2E',
    lastName: opts.label.slice(0, 32),
    publicMetadata: { role: opts.globalRole },
    skipPasswordChecks: true,
  });

  // Ensure primary email is marked verified so getCurrentUser / EventMember
  // email matching behaves like production verified accounts.
  try {
    const primary = user.emailAddresses[0];
    if (primary && primary.verification?.status !== 'verified') {
      await clerk.emailAddresses.updateEmailAddress(primary.id, {
        verified: true,
        primary: true,
      });
    }
  } catch {
    // Some instances auto-verify; non-fatal for admin-only rows.
  }

  return {
    userId: user.id,
    email: email.toLowerCase(),
    password,
    globalRole: opts.globalRole,
  };
}

export async function deleteClerkUser(userId: string): Promise<void> {
  try {
    const clerk = createE2eClerkClient();
    await clerk.users.deleteUser(userId);
  } catch {
    // Best-effort cleanup.
  }
}

/** Sign the Playwright page in as the given Clerk user. */
export async function signInWithClerkUser(
  page: Page,
  user: Pick<CreatedClerkUser, 'email'>,
  redirectPath = '/'
): Promise<void> {
  const baseURL =
    process.env.BASE_URL?.replace(/\/$/, '') ?? 'http://localhost:3000';
  const redirectUrl = redirectPath.startsWith('http')
    ? redirectPath
    : `${baseURL}${redirectPath.startsWith('/') ? '' : '/'}${redirectPath}`;

  try {
    await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
    await clerk.loaded({ page });
    const existingSession = await page.evaluate(() =>
      Boolean(window.Clerk?.session)
    );
    if (existingSession) {
      await clerk.signOut({ page });
      await page.waitForFunction(() => !window.Clerk?.session);
    }
    await clerk.signIn({
      page,
      emailAddress: user.email,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      /ERR_TOO_MANY_REDIRECTS|too many redirects/i.test(error.message)
    ) {
      throw new Error(clerkHandshakeLoopMessage('signing in'), {
        cause: error,
      });
    }
    throw error;
  }

  let response: Awaited<ReturnType<Page['goto']>>;
  try {
    response = await page.goto(redirectUrl, {
      waitUntil: 'domcontentloaded',
    });
  } catch (error) {
    if (
      error instanceof Error &&
      /ERR_TOO_MANY_REDIRECTS|too many redirects/i.test(error.message)
    ) {
      throw new Error(
        clerkHandshakeLoopMessage(`navigating to ${redirectPath}`),
        {
          cause: error,
        }
      );
    }
    throw error;
  }

  await clerk.loaded({ page });
  const sessionEstablished = await page.evaluate(() =>
    Boolean(window.Clerk?.session)
  );
  if (!sessionEstablished) {
    const authReason =
      response?.headers()['x-clerk-auth-reason'] ?? 'not provided';
    const signInState = await page.evaluate(() => ({
      signInStatus: window.Clerk?.client?.signIn?.status ?? 'not provided',
      firstFactorVerificationStatus:
        window.Clerk?.client?.signIn?.firstFactorVerification?.status ??
        'not provided',
    }));
    throw new Error(
      `Clerk sign-in completed without an active browser session ` +
        `(x-clerk-auth-reason=${authReason}; ` +
        `signIn.status=${signInState.signInStatus}; ` +
        `firstFactorVerification.status=${signInState.firstFactorVerificationStatus}; ` +
        `final URL=${page.url()}).`
    );
  }
}

/** Sign out Clerk and clear cookies so the next persona starts anonymous. */
export async function clearBrowserSession(page: Page): Promise<void> {
  const context = page.context();
  try {
    if (
      isClerkConfiguredForE2e() &&
      !page.isClosed() &&
      page.url() !== 'about:blank'
    ) {
      await clerk.loaded({ page });
      const hasSession = await page.evaluate(() => Boolean(window.Clerk?.session));
      if (hasSession) {
        await clerk.signOut({ page });
        await page.waitForFunction(() => !window.Clerk?.session);
      }
    }
  } finally {
    await context.clearCookies();
  }
}

export type RouteOutcome =
  'allow' | 'fail_closed' | 'unauthorized' | 'redirect_reviewer';

const FAIL_CLOSED_PATHS = ['/sign-in', '/setup-required'];

/**
 * Classify the page after navigating to `path` under the current session.
 * Does not assert — callers compare against the matrix expected outcome.
 */
export async function classifyRouteOutcome(
  page: Page,
  path: string
): Promise<RouteOutcome> {
  let response: Awaited<ReturnType<Page['goto']>>;
  try {
    response = await page.goto(path, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      /ERR_TOO_MANY_REDIRECTS|too many redirects/i.test(error.message)
    ) {
      throw new Error(clerkHandshakeLoopMessage(`navigating to ${path}`), {
        cause: error,
      });
    }
    throw error;
  }

  // Soft wait for client redirects (REVIEWER shell → /reviewer).
  await page
    .waitForLoadState('networkidle', { timeout: 5_000 })
    .catch(() => undefined);
  // Pure REVIEWER client shell calls router.replace('/reviewer') when the
  // server layout lacked a pathname header for this request.
  if (path.startsWith('/organizer/events/')) {
    await page
      .waitForURL(
        (url) => {
          const p = url.pathname;
          return (
            p === '/reviewer' ||
            p.startsWith('/reviewer/') ||
            p === '/unauthorized' ||
            p.startsWith('/sign-in') ||
            p === '/setup-required' ||
            p.startsWith(path.split('?')[0]!) ||
            p.includes('/organizer/')
          );
        },
        { timeout: 4_000 }
      )
      .catch(() => undefined);
  }

  const finalUrl = page.url();
  const pathname = new URL(finalUrl).pathname;
  const status = response?.status() ?? 0;

  if (
    FAIL_CLOSED_PATHS.some(
      (p) => pathname === p || pathname.startsWith(`${p}/`)
    )
  ) {
    return 'fail_closed';
  }

  if (pathname === '/unauthorized' || status === 403) {
    return 'unauthorized';
  }

  // #1358: the partner wizard returns HTTP 200 "Invitation unavailable"
  // when decideRedeem fails (email mismatch / replay). That is a denial,
  // not an allow. Scoped to /sponsor/onboarding/:id so existing organizer
  // and admin matrix cells are unchanged.
  if (/\/sponsor\/onboarding\/[^/]+/.test(path)) {
    const unavailable = page.getByRole('heading', {
      name: /invitation unavailable/i,
    });
    if ((await unavailable.count()) > 0) {
      return 'unauthorized';
    }
  }

  // Pure REVIEWER non-CFP organizer paths redirect to the public portal.
  const requestedOrganizer =
    path.startsWith('/organizer') && !path.includes('/cfp');
  if (
    requestedOrganizer &&
    (pathname === '/reviewer' || pathname.startsWith('/reviewer/'))
  ) {
    return 'redirect_reviewer';
  }

  // Layout may bounce REVIEWER off non-CFP even when path had trailing junk.
  if (
    path.includes('/organizer/events/') &&
    !/\/cfp(?:\/|$)/.test(path) &&
    (pathname === '/reviewer' || pathname.startsWith('/reviewer/'))
  ) {
    return 'redirect_reviewer';
  }

  if (status >= 500) {
    throw new Error(
      `Unexpected ${status} for ${path} (final ${pathname}). Server error is not a matrix outcome.`
    );
  }

  return 'allow';
}
