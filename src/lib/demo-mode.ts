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

/**
 * Product personas previewable in Demo Mode (#741).
 * Ordered for the role selector: organizer → staff → volunteer → sponsor → attendee.
 * (Replaces the earlier attendee/speaker/sponsor/reviewer/promoter set.)
 */
export const DEMO_ROLES = [
  'organizer',
  'staff',
  'volunteer',
  'sponsor',
  'attendee',
] as const;

export type DemoRole = (typeof DEMO_ROLES)[number];

/** Display labels for {@link DEMO_ROLES}. */
export const DEMO_ROLE_LABELS: Readonly<Record<DemoRole, string>> = {
  organizer: 'Organizer',
  staff: 'Staff',
  volunteer: 'Volunteer',
  sponsor: 'Sponsor',
  attendee: 'Attendee',
};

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
 * Projected through the demo allowlist — no mutation links, no secrets.
 * Labels are UI-only; default deep links live in {@link getDemoDefaultProfileHref}.
 */
export function getDemoRoleNav(role: DemoRole): DemoRoleNav {
  switch (role) {
    case 'organizer':
      return {
        items: [
          { label: 'Event overview (Demo)', href: 'overview' },
          { label: 'Schedule builder (Demo)', href: 'schedule' },
          { label: 'Tickets (Demo)', href: 'tickets' },
          { label: 'Reports (Demo)', href: 'reports' },
          { label: 'Settings (Demo)', href: 'settings' },
        ],
      };
    case 'staff':
      return {
        items: [
          { label: 'Check-in kiosk (Demo)', href: 'checkin' },
          { label: 'Attendee search (Demo)', href: 'search' },
          { label: 'Day-of ops (Demo)', href: 'ops' },
        ],
      };
    case 'volunteer':
      return {
        items: [
          { label: 'Volunteer shifts (Demo)', href: 'volunteers' },
          { label: 'My assignments (Demo)', href: 'assignments' },
          { label: 'Schedule (Demo)', href: 'schedule' },
        ],
      };
    case 'sponsor':
      return {
        items: [
          { label: 'Sponsors page (Demo)', href: 'sponsors' },
          { label: 'Sponsor dashboard (Demo)', href: 'sponsor-dashboard' },
          { label: 'Lead retrieval (Demo)', href: 'leads' },
        ],
      };
    case 'attendee':
    default:
      return {
        items: [
          { label: 'Schedule', href: 'schedule' },
          { label: 'Speakers', href: 'speakers' },
          { label: 'Sponsors', href: 'sponsors' },
          { label: 'Register (Demo)', href: 'register' },
          { label: 'My Ticket (Demo)', href: 'ticket' },
        ],
      };
  }
}

/**
 * Optional context for persona default-profile links (#1116).
 * When a representative EventSponsor id is known (server-resolved), sponsor
 * previews deep-link straight into that company's portal; otherwise the
 * pure client path uses a resolver under `/demo/role`.
 */
export type DemoDefaultProfileHrefOptions = {
  /** Representative EventSponsor id for the sponsor portal home. */
  eventSponsorId?: string | null;
};

/**
 * Score a demo EventSponsor for "most complete deliverables/benefits" (#1116).
 * Prefer paid / presenting tiers with the densest benefit checklist + booth.
 * Pure — safe for unit tests without Prisma.
 */
export function scoreDemoEventSponsorCompleteness(row: {
  paid: boolean;
  boothNumber: string | null;
  benefitStatusCount: number;
  tierDisplayOrder: number | null;
  tierName: string | null;
  eventStartDate: Date;
  eventEndDate: Date;
  now?: Date;
}): number {
  const now = row.now ?? new Date();
  // Prefer upcoming / in-progress events over past ones.
  const upcomingBoost =
    row.eventEndDate.getTime() >= now.getTime() - 24 * 60 * 60 * 1000
      ? 10_000
      : 0;
  // Sooner upcoming events slightly preferred among the future set.
  const startMs = row.eventStartDate.getTime();
  const proximity =
    startMs >= now.getTime()
      ? Math.max(
          0,
          1000 -
            Math.floor((startMs - now.getTime()) / (24 * 60 * 60 * 1000))
        )
      : 0;
  // Lower displayOrder = higher tier in seed (Presenting first).
  const tierBoost =
    row.tierDisplayOrder != null
      ? Math.max(0, 50 - row.tierDisplayOrder) * 20
      : 0;
  const paidBoost = row.paid ? 200 : 0;
  const boothBoost = row.boothNumber ? 50 : 0;
  const benefitBoost = row.benefitStatusCount * 25;
  const presentingBoost =
    row.tierName && /presenting/i.test(row.tierName) ? 300 : 0;
  return (
    upcomingBoost +
    proximity +
    tierBoost +
    paidBoost +
    boothBoost +
    benefitBoost +
    presentingBoost
  );
}

/**
 * Deep link into each persona's default home experience for Demo Mode (#741, #1116).
 * Pure / UI-only — never grants auth. Callers that need the demo session
 * cookie (organizer/staff backend) should call {@link setDemoSessionClient}
 * before navigation.
 *
 * Destinations are each role's real product home where one exists:
 * - organizer → cross-event organizer console (`/organizer`)
 * - staff → check-in staff home (`/checkin`), not a single tool page
 * - volunteer → event volunteer shifts surface (no personal volunteer portal yet)
 * - sponsor → that sponsor's portal (`/sponsor/[eventSponsorId]`) when resolved
 * - attendee → private profile (`/profile`); requires a real session today
 */
export function getDemoDefaultProfileHref(
  role: DemoRole,
  eventSlug: string,
  options?: DemoDefaultProfileHrefOptions
): string {
  switch (role) {
    case 'organizer':
      // Cross-event organizer home (post-login admin landing → events list).
      return '/organizer';
    case 'staff':
      // CHECKIN-role home is the event picker, not the kiosk for one event.
      return '/checkin';
    case 'volunteer':
      // Product has no personal volunteer dashboard yet; the event volunteer
      // shifts/signup surface is the volunteer-facing home.
      return `/events/${eventSlug}/volunteers?demo=volunteer`;
    case 'sponsor': {
      const id =
        typeof options?.eventSponsorId === 'string'
          ? options.eventSponsorId.trim()
          : '';
      if (id.length > 0 && /^[a-zA-Z0-9_-]{8,128}$/.test(id)) {
        return `/sponsor/${id}`;
      }
      // Client-safe fallback: server route resolves a representative
      // EventSponsor for this event and redirects to `/sponsor/[id]`.
      return `/demo/role?role=sponsor&event=${encodeURIComponent(eventSlug)}`;
    }
    case 'attendee':
    default:
      // Attendee post-sign-in home (ROLE_HOME_PATHS.attendee). Demo mode does
      // not mint a Clerk session — unsigned visitors still hit the real
      // sign-in wall (documented gap for #1116).
      return '/profile';
  }
}

/** All default-profile links for a demo event (ordered like {@link DEMO_ROLES}). */
export function getDemoDefaultProfileLinks(
  eventSlug: string,
  options?: DemoDefaultProfileHrefOptions
): { role: DemoRole; label: string; href: string }[] {
  return DEMO_ROLES.map((role) => ({
    role,
    label: DEMO_ROLE_LABELS[role],
    href: getDemoDefaultProfileHref(role, eventSlug, options),
  }));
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
 * Options for demo session cookie builders (client UI cookies only).
 * Prefer passing `secure` explicitly in unit tests so helpers stay pure
 * and do not depend on jsdom `location`.
 */
export type DemoSessionCookieOptions = {
  /**
   * When true, appends `; Secure` so the cookie is only sent over HTTPS
   * (CWE-614). Client helpers derive this from `location.hostname`.
   */
  secure?: boolean;
};

/**
 * Whether a hostname should receive Secure demo cookies.
 * Localhost and loopback stay insecure so local HTTP dev still works.
 */
export function isSecureDemoCookieHost(
  hostname: string | null | undefined
): boolean {
  if (!hostname) return false;
  const host = hostname.toLowerCase();
  return host !== 'localhost' && host !== '127.0.0.1';
}

/**
 * Derive Secure for browser client helpers from `location.hostname`.
 * SSR / non-browser: Secure off (no location).
 */
export function shouldSecureDemoSessionCookie(): boolean {
  if (typeof location === 'undefined') return false;
  return isSecureDemoCookieHost(location.hostname);
}

/**
 * Build Set-Cookie attribute strings for activating a demo session.
 * Client and tests can apply these; never used for authorization.
 */
export function buildDemoSessionCookieWrites(
  eventSlug?: string | null,
  options?: DemoSessionCookieOptions
): {
  session: string;
  eventSlug: string | null;
} {
  const secureSuffix = options?.secure ? '; Secure' : '';
  const base = `path=/; max-age=${DEMO_SESSION_COOKIE_MAX_AGE_SEC}; samesite=lax${secureSuffix}`;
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
export function buildDemoSessionCookieClears(
  options?: DemoSessionCookieOptions
): {
  session: string;
  eventSlug: string;
} {
  const secureSuffix = options?.secure ? '; Secure' : '';
  const base = `path=/; max-age=0; samesite=lax${secureSuffix}`;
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
  const writes = buildDemoSessionCookieWrites(eventSlug, {
    secure: shouldSecureDemoSessionCookie(),
  });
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
  const clears = buildDemoSessionCookieClears({
    secure: shouldSecureDemoSessionCookie(),
  });
  document.cookie = clears.session;
  document.cookie = clears.eventSlug;
  try {
    window.localStorage.removeItem(DEMO_ROLE_STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
}


// ── Deep-link interstitial (#1068) ──────────────────────────────────────────

/**
 * Path of the public demo-preview interstitial (no Clerk, no organizer shell).
 * Cold shared links land here before cos-demo-session is set.
 */
export const DEMO_PREVIEW_INTERSTITIAL_PATH = '/demo-preview';

/**
 * Extract event slug from an event-scoped organizer pathname, or null.
 * Matches `/organizer/events/:slug` and nested paths; excludes list/new.
 */
export function extractOrganizerEventSlug(
  pathname: string | null | undefined
): string | null {
  if (!pathname) return null;
  const m = pathname.match(/^\/organizer\/events\/([^/]+)(?:\/|$)/);
  if (!m) return null;
  const slug = m[1] ?? '';
  if (slug === 'new') return null;
  return parseDemoEventSlugCookie(slug);
}

/**
 * True for event-scoped organizer workspace paths that may be demo-previewed
 * (not the sitewide events index or new-event form).
 */
export function isEventScopedOrganizerPath(
  pathname: string | null | undefined
): boolean {
  return extractOrganizerEventSlug(pathname) != null;
}

/**
 * Validate a post-interstitial return path. Must be a same-origin relative
 * path under an allowed demo-preview destination (open redirect defense).
 *
 * Allowed (#1068, #1116):
 * - event-scoped organizer workspace for the given event
 * - cross-event organizer home (`/organizer`, `/organizer/events`)
 * - staff check-in home (`/checkin`, `/checkin/:slug`)
 * - sponsor portal (`/sponsor`, `/sponsor/:id`)
 * - attendee profile (`/profile`)
 * - volunteer public shifts for the same event
 */
export function isSafeDemoPreviewNextPath(
  next: string | null | undefined,
  eventSlug: string
): boolean {
  if (!next || typeof next !== 'string') return false;
  if (!next.startsWith('/')) return false;
  if (next.startsWith('//')) return false;
  if (next.includes('\\') || next.includes('\0')) return false;
  // Block scheme-relative / protocol tricks
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(next)) return false;
  const pathOnly = next.split('?')[0]?.split('#')[0] ?? '';
  // Interstitial itself is not a useful destination
  if (pathOnly === DEMO_PREVIEW_INTERSTITIAL_PATH) return false;
  if (pathOnly === '/demo/role') return false;

  const expectedPrefix = `/organizer/events/${eventSlug}`;
  if (
    pathOnly === expectedPrefix ||
    pathOnly.startsWith(`${expectedPrefix}/`)
  ) {
    if (pathOnly === `${expectedPrefix}/demo-preview`) return false;
    return true;
  }

  // Cross-event organizer home (not venues/admin/new — those stay admin-only).
  if (
    pathOnly === '/organizer' ||
    pathOnly === '/organizer/events'
  ) {
    return true;
  }

  // Staff check-in home / kiosk picker.
  if (pathOnly === '/checkin' || pathOnly.startsWith('/checkin/')) {
    // Only allow the event's own kiosk path or the index.
    if (pathOnly === '/checkin') return true;
    return pathOnly === `/checkin/${eventSlug}`;
  }

  // Sponsor company portal (id is opaque; page gate enforces demoMode).
  if (pathOnly === '/sponsor' || /^\/sponsor\/[a-zA-Z0-9_-]{8,128}$/.test(pathOnly)) {
    return true;
  }

  // Attendee private profile hub.
  if (pathOnly === '/profile' || pathOnly.startsWith('/profile/')) {
    return true;
  }

  // Volunteer-facing shifts surface for this event.
  if (pathOnly === `/events/${eventSlug}/volunteers`) {
    return true;
  }

  return false;
}

/**
 * Build interstitial URL for a cold visitor who hit an organizer deep link.
 */
export function buildDemoPreviewInterstitialPath(
  eventSlug: string,
  nextPath: string
): string {
  const slug = parseDemoEventSlugCookie(eventSlug);
  if (!slug) return DEMO_PREVIEW_INTERSTITIAL_PATH;
  const params = new URLSearchParams();
  params.set('event', slug);
  if (isSafeDemoPreviewNextPath(nextPath, slug)) {
    params.set('next', nextPath);
  } else {
    params.set('next', `/organizer/events/${slug}`);
  }
  return `${DEMO_PREVIEW_INTERSTITIAL_PATH}?${params.toString()}`;
}
