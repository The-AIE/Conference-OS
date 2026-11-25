/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { NextRequest } from "next/server";
import {
  DEMO_SESSION_COOKIE,
  extractOrganizerEventSlug,
  isDemoSessionCookieActive,
} from "@/lib/demo-mode";

/**
 * Routes that require authentication (Tier C). Everything else — including
 * unknown paths — falls through to Next.js so mistyped URLs return 404
 * instead of a silent bounce to /sign-in (#385).
 *
 * Do not list public content here. Event icons, health checks, tokenized
 * claim/transfer/verify links, and public event pages are intentionally
 * absent so they stay reachable without auth.
 */
const PROTECTED_ROUTE_PATTERNS = [
  // Attendee / role portals — use exact + child segments so public
  // `/speakers` (directory) is never matched by `/speaker(.*)` (#385).
  "/dashboard",
  "/dashboard/(.*)",
  "/profile",
  "/profile/(.*)",
  "/promoter",
  "/promoter/(.*)",
  "/reviewer",
  "/reviewer/(.*)",
  "/speaker",
  "/speaker/(.*)",
  // Onsite check-in kiosk (CHECKIN role + admin) — not general organizer
  "/checkin",
  "/checkin/(.*)",
  // Sponsor portal (not public /events/.../sponsors booth pages)
  "/sponsor",
  "/sponsor/(.*)",
  // First-run setup wizard
  "/setup",
  // Full organizer surface. Event-scoped demo preview is an explicit
  // exception when the UI-only demo session cookie is active (#387).
  "/organizer",
  "/organizer/(.*)",
  // Event-scoped authenticated attendee surfaces
  "/events/:eventSlug/me",
  "/events/:eventSlug/me/(.*)",
  "/events/:eventSlug/privacy",
  "/events/:eventSlug/privacy/(.*)",
  // Admin / privileged APIs
  "/api/admin",
  "/api/admin/(.*)",
  "/api/comms",
  "/api/comms/(.*)",
  "/api/profile",
  "/api/profile/(.*)",
  "/api/meetup",
  "/api/meetup/(.*)",
  // /api/mcp is intentionally NOT here: the route performs dual auth
  // (API key cos_… OR Clerk session/JWT with mcpAdmin). Middleware protect
  // would block machine API keys that have no Clerk session (#59).
  // Exactly `/api/inngest` skips this when isInngestServeRequest() holds
  // (signing key set, not dev mode); serve() then requires a valid signature.
  "/api/inngest",
  "/api/inngest/(.*)",
];

/**
 * Scheduled routes that authenticate with `Authorization: Bearer $CRON_SECRET`
 * instead of a Clerk session. Vercel Cron sends that header on every call when
 * CRON_SECRET is set on the project; each path here is listed under `crons` in
 * vercel.json.
 *
 * Deliberately narrow: exact path, GET only, token must match CRON_SECRET.
 * No header, a wrong token, POST, or a sibling path still gets normal Clerk
 * protection, and the route handler re-verifies the token before any work.
 */
const CRON_BEARER_ROUTES: ReadonlySet<string> = new Set([
  "/api/meetup/sync",
  "/api/meetup/recordings-sync",
]);

// Constant-time compare without node:crypto (not available to middleware).
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function isCronBearerRequest(req: NextRequest): boolean {
  if (req.method !== "GET") return false;
  if (!CRON_BEARER_ROUTES.has(req.nextUrl.pathname)) return false;
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;
  const header = req.headers.get("authorization");
  const prefix = "Bearer ";
  if (!header || !header.startsWith(prefix)) return false;
  return constantTimeEqual(header.slice(prefix.length), expected);
}

/**
 * Inngest calls its serve endpoint with no Clerk session (#1990). Exactly
 * `/api/inngest` skips Clerk protection, but only when the SDK will enforce
 * signatures: a non-blank INNGEST_SIGNING_KEY and INNGEST_DEV unset or empty.
 * The SDK treats INNGEST_DEV values `"0"` and `"false"` as cloud mode, but
 * this middleware deliberately fails closed on every non-empty INNGEST_DEV
 * value.
 *
 * Known limit: middleware does not verify the Inngest signature. serve() in
 * src/app/api/inngest/route.ts does, for every method, because it sets
 * enableUnauthedSync: false.
 */
export function isInngestServeRequest(req: NextRequest): boolean {
  if (req.nextUrl.pathname !== "/api/inngest") return false;
  if (!process.env.INNGEST_SIGNING_KEY?.trim()) return false;
  if (process.env.INNGEST_DEV) return false;
  return true;
}

/**
 * @deprecated Prefer isProtectedRouteFallback / isPublicRouteFallback.
 * Kept as the historical name used by older tests; now mirrors the
 * inverted model: a path is "public" when it is NOT protected.
 *
 * Historical allowlist retained for documentation of intentional public
 * surfaces (content pages, webhooks, guest checkout, token flows).
 */
export const PUBLIC_ROUTE_PATTERNS = [
  "/",
  "/setup-required",
  "/robots.txt",
  "/sitemap.xml",
  "/llms-full.txt",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/api/health",
  "/api/status",
  "/status",
  "/api/webhooks/(.*)",
  "/api/support/chat",
  "/api/track",
  "/api/public/(.*)",
  "/api/og/speaker-card",
  "/api/og/quote-card",
  "/api/invoices/:token/pdf",
  "/api/v1/(.*)",
  // Dual-auth MCP (API key or Clerk mcpAdmin) — route handler enforces auth (#59)
  "/api/mcp",
  "/api/mcp/(.*)",
  "/api/docs",
  "/api/checkout(.*)",
  "/api/subscribe",
  "/api/events/:eventSlug/tickets/validate-discount",
  "/api/events/:eventSlug/notify",
  "/reports/(.*)",
  "/events",
  "/events/:eventSlug",
  // Next.js generates hashed icon paths like /events/slug/icon-9d2qa4 (#389)
  // and apple-icon-… / multi-size icon ids (#746).
  "/events/:eventSlug/icon(.*)",
  "/events/:eventSlug/apple-icon(.*)",
  "/events/:eventSlug/tickets",
  "/events/:eventSlug/venue",
  "/events/:eventSlug/schedule(.*)",
  "/events/:eventSlug/sessions",
  "/speakers",
  "/events/:eventSlug/tracks(.*)",
  "/events/:eventSlug/recap(.*)",
  // Event speakers listing + public profiles + share kits (#393).
  // Keep nested paths explicit so adjacent private sub-routes stay gated.
  "/events/:eventSlug/speakers",
  "/events/:eventSlug/speakers/directory",
  "/events/:eventSlug/speakers/:speakerId",
  "/events/:eventSlug/speakers/:speakerId/share",
  // Pre-CFP marketing: save-the-date + call-for-speakers interest (#26)
  "/events/:eventSlug/save-the-date",
  "/events/:eventSlug/calendar.ics",
  "/events/:eventSlug/speak",
  "/events/:eventSlug/cfp",
  "/events/:eventSlug/scholarships(.*)",
  "/events/:eventSlug/volunteers(.*)",
  "/events/:eventSlug/policies",
  "/events/:eventSlug/policies/(.*)",
  "/events/:eventSlug/watch(.*)",
  "/events/:eventSlug/register",
  "/events/:eventSlug/register/group(.*)",
  "/events/:eventSlug/register/transfer(.*)",
  "/events/:eventSlug/c/:pageSlug",
  "/events/:eventSlug/confirmation",
  "/events/:eventSlug/sponsors(.*)",
  // Tokenized / guest flows that must keep tokens through optional sign-in (#384)
  "/events/:eventSlug/sponsor-claim(.*)",
  "/events/:eventSlug/verify(.*)",
  // Soft-public: pages render signed-out explainers with redirect_url (#386)
  "/events/:eventSlug/virtual(.*)",
  "/events/:eventSlug/review(.*)",
  "/help",
  "/help/:guide",
  "/search",
  "/preferences",
  "/preferences/(.*)",
  "/unauthorized",
] as const;

// Compiles the same simple pattern syntax Clerk's route matcher uses
// (":name" = one path segment, trailing "(.*)" = wildcard tail) into a
// RegExp, so the fallback below enforces identical rules without Clerk.
function compilePattern(pattern: string): RegExp {
  const source = pattern
    .split("/")
    .map((segment) => {
      if (segment.startsWith(":")) return "[^/]+";
      if (segment.endsWith("(.*)")) {
        const prefix = segment.slice(0, -"(.*)".length);
        const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return `${escapedPrefix}.*`;
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return new RegExp(`^${source}$`);
}

const PROTECTED_ROUTE_REGEXPS = PROTECTED_ROUTE_PATTERNS.map(compilePattern);

export function isProtectedRouteFallback(pathname: string): boolean {
  return PROTECTED_ROUTE_REGEXPS.some((re) => re.test(pathname));
}

/**
 * True when the path is not a known protected surface. Unknown paths are
 * treated as public so Next can render not-found (#385).
 */
export function isPublicRouteFallback(pathname: string): boolean {
  return !isProtectedRouteFallback(pathname);
}

/**
 * Protected routes reachable with an active UI-only demo session cookie (#387, #1116).
 * Page-level gates still require Event.demoMode (or a representative demo
 * EventSponsor) — the cookie alone never authorizes non-demo data or mutations.
 *
 * Includes:
 * - event-scoped organizer workspace
 * - cross-event organizer home (`/organizer`, `/organizer/events` list only)
 * - staff check-in home (`/checkin`, `/checkin/:slug`)
 * - sponsor portal (`/sponsor`, `/sponsor/:id`)
 */
function isDemoOrganizerPreviewBypass(req: NextRequest): boolean {
  const session = req.cookies.get(DEMO_SESSION_COOKIE)?.value;
  if (!isDemoSessionCookieActive(session)) return false;

  const { pathname } = req.nextUrl;

  // Cross-event organizer home (list only — not /new, venues, site admin, …).
  if (
    pathname === "/organizer" ||
    pathname === "/organizer/" ||
    pathname === "/organizer/events" ||
    pathname === "/organizer/events/"
  ) {
    return true;
  }

  // Event-scoped organizer workspace (not list/new — handled above / rejected).
  if (extractOrganizerEventSlug(pathname)) {
    return true;
  }

  // Staff check-in home + per-event kiosk.
  if (
    pathname === "/checkin" ||
    pathname === "/checkin/" ||
    /^\/checkin\/[^/]+(\/.*)?$/.test(pathname)
  ) {
    return true;
  }

  // Sponsor portal (index + company deliverables).
  if (
    pathname === "/sponsor" ||
    pathname === "/sponsor/" ||
    /^\/sponsor\/[^/]+(\/.*)?$/.test(pathname)
  ) {
    return true;
  }

  return false;
}

export {
  PROTECTED_ROUTE_PATTERNS,
  compilePattern,
  isDemoOrganizerPreviewBypass,
};
