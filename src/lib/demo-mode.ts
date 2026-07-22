/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Demo Mode — read-only persona simulation (issue #236).
 *
 * SECURITY MODEL:
 * - The `?demo` query param and demo role selection are UI-only. They never
 *   interact with Clerk sessions, JWTs, `publicMetadata.role`, cookies that
 *   carry identity, or auth tokens.
 * - Every demo read passes through `projectEventForDemoRole()` which returns
 *   only explicitly allowlisted, redacted fields. No raw Prisma objects
 *   reach the demo client.
 * - All mutations are rejected server-side via the guard in
 *   `./demo-mode-guard.ts` (`assertNotDemoEvent` / `assertNotDemoEventBySlug` /
 *   `checkDemoEvent` / `checkDemoEventBySlug`), which reads the event's
 *   `demoMode` column directly from the database — NOT any client-supplied
 *   parameter. This makes the guard unforggeable: an attacker cannot craft a
 *   POST or Server Action that bypasses it, because the server checks the DB
 *   flag, not the request body or query string. The guard is wired into every
 *   public-facing mutation endpoint (Server Actions and API routes).
 *   Admin Server Actions gated by `requireAdmin()` and API routes gated by
 *   `validateApiKey()` are exempt because demo visitors cannot obtain Clerk
 *   admin sessions or API keys. Disabled buttons alone are insufficient.
 * - Demo role selection is event-scoped. Cross-event isolation is enforced
 *   by requiring an `eventSlug` on every projection call.
 */

import type { Event } from '@prisma/client';

// ─── Types ───────────────────────────────────────────────

/** Product-supported event roles that a visitor can preview in Demo Mode. */
export const DEMO_ROLES = [
  'attendee',
  'speaker',
  'sponsor',
  'reviewer',
  'promoter',
] as const;

export type DemoRole = (typeof DEMO_ROLES)[number];

/** A safe, redacted projection of an event for Demo Mode consumption. */
export interface DemoEventProjection {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  startDate: string;
  endDate: string;
  venue: {
    name: string;
    city: string;
    state: string;
  } | null;
  tracks: { id: string; name: string }[];
  // Sessions: only public, published sessions — no speaker PII, no private notes
  sessions: {
    id: string;
    title: string;
    startTime: string;
    endTime: string;
    trackId: string | null;
    roomName: string | null;
    sessionType: string | null;
  }[];
  // Role-specific view: which navigation items this role would see
  roleNav: DemoRoleNav;
  // Synthetic placeholder — never a real registration count or PII
  demoRegistrationsCount: number;
}

export interface DemoRoleNav {
  items: { label: string; href: string }[];
}

// ─── Helpers ─────────────────────────────────────────────

/** Returns true if the given string is a valid demo role. */
export function isDemoRole(value: unknown): value is DemoRole {
  return (
    typeof value === 'string' &&
    (DEMO_ROLES as readonly string[]).includes(value)
  );
}

/**
 * Parse a demo role from a URL search param or any unknown input.
 * Returns null for invalid/missing values — never throws.
 */
export function parseDemoRole(value: string | null | undefined): DemoRole | null {
  if (!value) return null;
  return isDemoRole(value) ? value : null;
}

/**
 * Returns true if `?demo` is present in the search params (any value).
 * The flag is UI-only: it opens the demo discovery view but never grants
 * auth or access.
 */
export function isDemoFlagActive(searchParams: { demo?: string | string[] } | null | undefined): boolean {
  if (!searchParams) return false;
  return searchParams.demo !== undefined;
}

// ─── Queries (server-side only) ──────────────────────────
//
// Server-only query functions (getDemoEnabledEvents, isEventDemoEnabled)
// live in `./demo-mode-server.ts` to keep this module client-safe (no
// Prisma import). Import them from there in server components and actions.

// ─── Helpers ─────────────────────────────────────────────

/**
 * Returns the navigation items a given role would see in the real app.
 * This is reused from the real permission semantics, but projected through
 * the demo allowlist — no admin-only items, no mutation links.
 */
export function getDemoRoleNav(role: DemoRole): DemoRoleNav {
  const baseNav = [
    { label: 'Schedule', href: 'schedule' },
    { label: 'Speakers', href: 'speakers' },
    { label: 'Sponsors', href: 'sponsors' },
  ];

  switch (role) {
    case 'speaker':
      return {
        items: [
          ...baseNav,
          { label: 'My Sessions (Demo)', href: 'sessions' },
          { label: 'Speaker Resources (Demo)', href: 'resources' },
        ],
      };
    case 'sponsor':
      return {
        items: [
          ...baseNav,
          { label: 'Sponsor Dashboard (Demo)', href: 'sponsor-dashboard' },
          { label: 'Lead Retrieval (Demo)', href: 'leads' },
        ],
      };
    case 'reviewer':
      return {
        items: [
          ...baseNav,
          { label: 'CFP Review (Demo)', href: 'cfp-review' },
          { label: 'Session Feedback (Demo)', href: 'feedback' },
        ],
      };
    case 'promoter':
      return {
        items: [
          ...baseNav,
          { label: 'Promoter Report (Demo)', href: 'promoter-report' },
          { label: 'Affiliate Links (Demo)', href: 'affiliate' },
        ],
      };
    case 'attendee':
    default:
      return {
        items: [
          ...baseNav,
          { label: 'Register (Demo)', href: 'register' },
          { label: 'My Ticket (Demo)', href: 'ticket' },
        ],
      };
  }
}

/**
 * The core projection function. Takes a raw Event (with relations) and a demo
 * role, returns ONLY allowlisted, redacted fields. This is the single choke
 * point through which all demo data flows.
 *
 * NEVER expose: keys, tokens, integration settings, finance/billing, exports,
 * private messages, attendee PII, email, phone, credentials, proprietary
 * event data, or raw unrestricted DB objects.
 */
export function projectEventForDemoRole(
  event: Event & {
    venue?: { name: string; city: string; state: string } | null;
    tracks?: { id: string; name: string }[];
    sessions?: {
      id: string;
      title: string;
      startTime: Date;
      endTime: Date;
      trackId: string | null;
      isPublished: boolean;
      room?: { name: string } | null;
      sessionType?: string | null;
    }[];
  },
  role: DemoRole
): DemoEventProjection {
  // Only published sessions — no drafts, no private notes
  const safeSessions = (event.sessions ?? [])
    .filter((s) => s.isPublished)
    .map((s) => ({
      id: s.id,
      title: s.title,
      startTime: s.startTime.toISOString(),
      endTime: s.endTime.toISOString(),
      trackId: s.trackId,
      roomName: s.room?.name ?? null,
      sessionType: s.sessionType ?? null,
    }));

  return {
    id: event.id,
    slug: event.slug,
    name: event.name,
    description: event.description,
    startDate: event.startDate.toISOString(),
    endDate: event.endDate.toISOString(),
    venue: event.venue
      ? {
          name: event.venue.name,
          city: event.venue.city,
          state: event.venue.state,
        }
      : null,
    tracks: (event.tracks ?? []).map((t) => ({ id: t.id, name: t.name })),
    sessions: safeSessions,
    roleNav: getDemoRoleNav(role),
    // Synthetic placeholder — never a real count or PII
    demoRegistrationsCount: 0,
  };
}


/**
 * Organizer backend links shown in the Demo bar when Demo Mode is active.
 * These routes are page-gated by requireAdminOrDemoEvent (read-only for
 * non-admins when Event.demoMode === true). Mutations stay admin-only.
 */
export function getDemoOrganizerNav(eventSlug: string): { label: string; href: string }[] {
  const base = `/organizer/events/${eventSlug}`;
  return [
    { label: 'Analytics', href: `${base}/analytics` },
    { label: 'Budget', href: `${base}/expenses` },
    { label: 'Revenue', href: `${base}/revenue` },
    { label: 'Schedule', href: `${base}/schedule` },
    { label: 'Sponsors', href: `${base}/sponsorship` },
    { label: 'CFP', href: `${base}/cfp` },
    { label: 'Scholarships', href: `${base}/scholarships` },
    { label: 'Settings', href: `${base}/settings` },
  ];
}

// ─── Mutation rejection ──────────────────────────────────

/**
 * @deprecated This function is retained for backward compatibility with
 * existing tests but is NOT the authoritative mutation guard. The real
 * server-side enforcement lives in `./demo-mode-guard.ts` — it reads the
 * event's `demoMode` column from the database, not any client-supplied
 * parameter, making it unforggeable. This function relied on a client-supplied
 * `demoRole` param which could be omitted or forged, so it was never wired
 * into production code.
 *
 * See `assertNotDemoEvent` / `assertNotDemoEventBySlug` / `checkDemoEvent` /
 * `checkDemoEventBySlug` in `./demo-mode-guard.ts` for the active guard.
 */
export function rejectIfDemoMode(
  demoRole: DemoRole | null
): { rejected: true; status: 403; message: string } | { rejected: false } {
  if (demoRole !== null) {
    return {
      rejected: true,
      status: 403,
      message: 'Mutations are not permitted in Demo Mode.',
    };
  }
  return { rejected: false };
}

/**
 * Extracts and validates a demo role from request-like input.
 * Used by API routes and Server Actions to determine if a mutation should be
 * rejected. Returns null if no valid demo role is present — meaning the
 * request is NOT a demo request and should proceed through normal auth.
 */
export function extractDemoRoleFromRequest(input: {
  demoRole?: string | null;
  demo?: string | null;
}): DemoRole | null {
  // Check demoRole first (explicit param), then fall back to demo flag
  if (input.demoRole) {
    return parseDemoRole(input.demoRole);
  }
  if (input.demo) {
    return parseDemoRole(input.demo);
  }
  return null;
}

// ─── Constants for client-side persistence ───────────────

/**
 * localStorage key for persisting the selected demo role within a session.
 * This is CLIENT-SIDE ONLY — never sent to the server as authentication.
 * The server enforces demo mode via the DB-flag guard in
 * `./demo-mode-guard.ts`, not via this client-side state.
 */
export const DEMO_ROLE_STORAGE_KEY = 'cos-demo-role';

/**
 * UI-only demo SESSION cookies. Presence means "show the orange demo
 * indicator sitewide" (including sitewide backend pages like /organizer,
 * /organizer/venues). These cookies never grant access, never affect
 * requireAdminOrDemoEvent / demoMode DB checks, and are not identity.
 *
 * - cos-demo-session=1  → demo session active
 * - cos-demo-event-slug → optional slug of the event being previewed
 */
export const DEMO_SESSION_COOKIE = 'cos-demo-session';
export const DEMO_EVENT_SLUG_COOKIE = 'cos-demo-event-slug';
/** Canonical value for {@link DEMO_SESSION_COOKIE}. */
export const DEMO_SESSION_COOKIE_VALUE = '1';
/** Max-Age for demo session cookies (7 days). UI signal only. */
export const DEMO_SESSION_COOKIE_MAX_AGE_SEC = 60 * 60 * 24 * 7;

/**
 * Returns true when the demo-session cookie value indicates an active
 * demo session. Pure / UI-only — never use for auth decisions.
 */
export function isDemoSessionCookieActive(
  value: string | null | undefined
): boolean {
  if (value == null) return false;
  const v = value.trim().toLowerCase();
  return v === DEMO_SESSION_COOKIE_VALUE || v === 'true' || v === 'yes';
}

/**
 * Parse and lightly validate an event slug from the demo event-slug cookie.
 * Returns null for missing/invalid values. Pure / UI-only.
 */
export function parseDemoEventSlugCookie(
  value: string | null | undefined
): string | null {
  if (!value) return null;
  const slug = value.trim();
  // Event slugs are lowercase kebab-case identifiers (see createEvent).
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  if (slug.length > 120) return null;
  return slug;
}

/**
 * Whether the sitewide compact demo bar should hide because an
 * event-scoped layout already renders the full DemoRoleSelector for the
 * same demo event (avoid double bars). Pure path check.
 */
export function shouldSuppressSitewideDemoBar(
  pathname: string | null | undefined,
  cookieEventSlug: string | null | undefined
): boolean {
  if (!pathname) return false;
  const eventMatch = pathname.match(/^\/events\/([^/]+)/);
  const organizerMatch = pathname.match(/^\/organizer\/events\/([^/]+)/);
  const pathSlug = eventMatch?.[1] ?? organizerMatch?.[1] ?? null;
  if (!pathSlug) return false;
  // On the previewed demo event's pages the event layout owns the full bar.
  if (cookieEventSlug && pathSlug === cookieEventSlug) return true;
  // Without a slug cookie, suppress on any event-scoped path so we never
  // stack two bars when demoMode event layouts render DemoRoleSelector.
  if (!cookieEventSlug) return true;
  return false;
}

/**
 * Build Set-Cookie attribute strings for activating a demo session.
 * Client and tests can apply these; never used for authorization.
 */
export function buildDemoSessionCookieWrites(eventSlug?: string | null): {
  session: string;
  eventSlug: string | null;
} {
  const base = `path=/; max-age=${DEMO_SESSION_COOKIE_MAX_AGE_SEC}; samesite=lax`;
  const session = `${DEMO_SESSION_COOKIE}=${DEMO_SESSION_COOKIE_VALUE}; ${base}`;
  const parsed = eventSlug ? parseDemoEventSlugCookie(eventSlug) : null;
  return {
    session,
    eventSlug: parsed
      ? `${DEMO_EVENT_SLUG_COOKIE}=${encodeURIComponent(parsed)}; ${base}`
      : null,
  };
}

/** Build Set-Cookie strings that clear the demo session (max-age=0). */
export function buildDemoSessionCookieClears(): {
  session: string;
  eventSlug: string;
} {
  const base = 'path=/; max-age=0; samesite=lax';
  return {
    session: `${DEMO_SESSION_COOKIE}=; ${base}`,
    eventSlug: `${DEMO_EVENT_SLUG_COOKIE}=; ${base}`,
  };
}

/**
 * Client-side: set demo session cookies. Call when landing on a demoMode
 * event page or selecting a demo role. UI indicator only.
 */
export function setDemoSessionClient(eventSlug?: string | null): void {
  if (typeof document === 'undefined') return;
  const writes = buildDemoSessionCookieWrites(eventSlug);
  document.cookie = writes.session;
  if (writes.eventSlug) {
    document.cookie = writes.eventSlug;
  }
}

/**
 * Client-side: clear demo session cookies (and the role localStorage key).
 * Called by Exit controls.
 */
export function clearDemoSessionClient(): void {
  if (typeof document === 'undefined') return;
  const clears = buildDemoSessionCookieClears();
  document.cookie = clears.session;
  document.cookie = clears.eventSlug;
  try {
    window.localStorage.removeItem(DEMO_ROLE_STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
}
