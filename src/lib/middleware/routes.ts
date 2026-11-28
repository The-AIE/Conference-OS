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
 * Authenticate known protected routes while allowing unknown paths to reach Next.js and render 404
 * instead of redirecting to /sign-in. Leave public content, event icons, health probes, and
 * tokenized claim/transfer/verify links reachable without login.
 */
const PROTECTED_ROUTE_PATTERNS = [
  // Match role portals by exact path or child segments so /speaker(.*) cannot accidentally protect
  // the public /speakers directory.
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
  // Protect the full organizer surface with an explicit exception for active UI-only demo preview
  // sessions.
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
  // Let /api/mcp enforce its own cos_ API-key or Clerk mcpAdmin authentication because Clerk
  // middleware would block machine callers. Exactly /api/inngest may bypass Clerk only when
  // isInngestServeRequest() confirms signature-enforcing configuration, after which serve() verifies
  // the signature.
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
 * Allow exactly /api/inngest to bypass Clerk only with a nonblank INNGEST_SIGNING_KEY and unset or
 * empty INNGEST_DEV, deliberately rejecting nonempty values including 0 and false. Middleware does
 * not verify signatures itself; serve() in src/app/api/inngest/route.ts does so for every method
 * with enableUnauthedSync=false.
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
  // Leave dual-auth MCP authorization to the route handler, which accepts API keys or Clerk mcpAdmin
  // sessions.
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
  // Allow Next.js hashed icon paths such as /events/slug/icon-9d2qa4, apple-icon variants, and
  // multi-size icon ids.
  "/events/:eventSlug/icon(.*)",
  "/events/:eventSlug/apple-icon(.*)",
  "/events/:eventSlug/tickets",
  "/events/:eventSlug/venue",
  "/events/:eventSlug/schedule(.*)",
  "/events/:eventSlug/sessions",
  "/speakers",
  "/events/:eventSlug/tracks(.*)",
  "/events/:eventSlug/recap(.*)",
  // List public event speaker profiles and share kits explicitly so adjacent private subroutes remain
  // gated.
  "/events/:eventSlug/speakers",
  "/events/:eventSlug/speakers/directory",
  "/events/:eventSlug/speakers/:speakerId",
  "/events/:eventSlug/speakers/:speakerId/share",
  // Allow public save-the-date and pre-CFP speaker-interest entry points.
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
  // Keep tokens intact through optional sign-in for guest claim and verification flows.
  "/events/:eventSlug/sponsor-claim(.*)",
  "/events/:eventSlug/verify(.*)",
  // Allow signed-out explainers on these pages with redirect_url preserved for sign-in.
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
 * Allow unknown paths through so Next.js can render not-found; only known protected surfaces
 * require the fallback gate.
 */
export function isPublicRouteFallback(pathname: string): boolean {
  return !isProtectedRouteFallback(pathname);
}

/**
 * Allow active UI-only demo sessions to reach event organizer pages, /organizer and
 * /organizer/events lists, /checkin and /checkin/:slug, and /sponsor and /sponsor/:id. Page-level
 * checks still require Event.demoMode or a representative demo EventSponsor, so the cookie never
 * authorizes real data or mutations.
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
