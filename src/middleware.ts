/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type { ClerkMiddlewareAuth } from "@clerk/nextjs/server";
import { assertClerkProductionKeys } from "@/lib/clerk-production-keys";
import {
  ATTRIBUTION_COOKIE_MAX_AGE,
  ATTRIBUTION_FIRST_COOKIE,
  ATTRIBUTION_LAST_COOKIE,
  ATTRIBUTION_VISITOR_COOKIE,
  decodeUtmTouch,
  encodeUtmTouch,
  hasUtmTouch,
  utmTouchFromSearchParams,
} from "@/lib/marketing-attribution";
import {
  normalizeReferralCode,
  REFERRAL_COOKIE,
  REFERRAL_COOKIE_MAX_AGE,
} from "@/lib/referral-core";
import { buildSignInAbsoluteUrl } from "@/lib/auth-redirect";
import {
  DEMO_SESSION_COOKIE,
  buildDemoPreviewInterstitialPath,
  extractOrganizerEventSlug,
  isDemoSessionCookieActive,
} from "@/lib/demo-mode";
import {
  buildContentSecurityPolicy,
  createCspNonce,
  CSP_NONCE_HEADER,
} from "@/lib/security-headers";
import {
  isPlatformHost,
  mapCustomDomainPath,
  normalizeHostHeader,
} from "@/lib/custom-domain-core";
import {
  buildFrameAncestorsCsp,
  clientIpFromHeaders,
  evaluateEmbedAccess,
  hostFromOriginOrReferer,
} from "@/lib/embed-access";

// Type-only import above is erased at compile time, so it's safe even when
// Clerk isn't configured at runtime — the require() below is the real
// conditional load and is intentionally CJS (see comment on it).
type ClerkMiddlewareFn = (req: NextRequest) => Response | Promise<Response>;

/**
 * Correlation id for error logs + API error bodies (#516). Prefer a client-
 * or edge-provided value when present; otherwise mint a UUID.
 */
const REQUEST_ID_HEADER = "x-request-id";

function resolveRequestId(req: NextRequest): string {
  const existing = req.headers.get(REQUEST_ID_HEADER)?.trim();
  if (existing && existing.length > 0 && existing.length <= 128) {
    return existing;
  }
  return crypto.randomUUID();
}

function withRequestId(response: NextResponse, requestId: string): NextResponse {
  response.headers.set(REQUEST_ID_HEADER, requestId);
  return response;
}

/**
 * Continue the request with a per-request CSP nonce on both the request
 * (so Next.js can stamp framework scripts) and the response (#505).
 * Also injects x-request-id for error correlation (#516).
 */
function nextWithCsp(req: NextRequest): NextResponse {
  const nonce = createCspNonce();
  const csp = buildContentSecurityPolicy({ nonce });
  const requestId = resolveRequestId(req);
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set(CSP_NONCE_HEADER, nonce);
  // Next reads CSP from the request during render to attach nonces.
  requestHeaders.set("Content-Security-Policy", csp);
  requestHeaders.set(REQUEST_ID_HEADER, requestId);
  // Pathname for server layouts that need route-aware gating (#116 access page).
  requestHeaders.set("x-pathname", req.nextUrl.pathname);

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set("Content-Security-Policy", csp);
  return withRequestId(response, requestId);
}

/** Attach the same CSP policy to redirects / non-next responses. */
function withCspHeader(response: NextResponse, req: NextRequest): NextResponse {
  // Prefer reusing a nonce already minted on this request if present.
  const existing = req.headers.get(CSP_NONCE_HEADER);
  const nonce = existing && existing.length > 0 ? existing : createCspNonce();
  response.headers.set(
    "Content-Security-Policy",
    buildContentSecurityPolicy({ nonce }),
  );
  return withRequestId(response, resolveRequestId(req));
}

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

// Production hard-assert: refuse Clerk development keys (issue #120).
// No-op for local/preview/staging. See docs/runbooks/issue-120-clerk-production-keys.md.
assertClerkProductionKeys();

// Check if Clerk is properly configured (not placeholder keys)
const isClerkConfigured =
  process.env.CLERK_SECRET_KEY &&
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
  !process.env.CLERK_SECRET_KEY.includes("placeholder") &&
  !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.includes("placeholder");

let clerkMw: ClerkMiddlewareFn | null = null;

if (isClerkConfigured) {
  try {
    // Deliberately CommonJS: this needs to run synchronously at module
    // load, once, gated on an env check — `await import()` would make
    // this async and change when/whether it's actually skipped.
    const clerk = require("@clerk/nextjs/server");
    const isProtectedRoute = clerk.createRouteMatcher(PROTECTED_ROUTE_PATTERNS);

    clerkMw = clerk.clerkMiddleware(
      async (auth: ClerkMiddlewareAuth, request: NextRequest) => {
        if (
          isProtectedRoute(request) &&
          !isDemoOrganizerPreviewBypass(request) &&
          !isCronBearerRequest(request) &&
          !isInngestServeRequest(request)
        ) {
          // Explicit demo-preview session may view event-scoped organizer
          // pages without a Clerk session; page-level requireAdminOrDemoEvent
          // still requires Event.demoMode === true (#387).
          //
          // Cold visitors on event-scoped organizer deep links land on the
          // public /demo-preview interstitial instead of Clerk (#1068). The
          // interstitial re-checks Event.demoMode and only grants the cookie
          // after an explicit click — never auto-grant (#387).
          const returnPath =
            request.nextUrl.pathname + request.nextUrl.search;
          const eventSlug = extractOrganizerEventSlug(request.nextUrl.pathname);
          if (eventSlug) {
            const session = await auth();
            if (!session.userId) {
              return withCspHeader(
                NextResponse.redirect(
                  new URL(
                    buildDemoPreviewInterstitialPath(eventSlug, returnPath),
                    request.url,
                  ),
                ),
                request,
              );
            }
          }
          await auth.protect({
            unauthenticatedUrl: buildSignInAbsoluteUrl(request.url, returnPath),
          });
        }
        // Always return next() with nonce request headers so App Router
        // can stamp Next.js / next/script tags (#505). Returning void would
        // let Clerk call next() without the nonce.
        return nextWithCsp(request);
      }
    );
  } catch {
    // Clerk initialization failed — falls through to the fail-closed
    // path below, same as "not configured". Never passthrough here.
  }
}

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

function captureMarketingAttribution(req: NextRequest, response: NextResponse) {
  const currentTouch = utmTouchFromSearchParams(req.nextUrl.searchParams);
  const refCode = normalizeReferralCode(req.nextUrl.searchParams.get("ref"));
  // Only write attribution cookies when there is something to attribute
  // (UTM and/or referral). Bare event-page visits used to mint cos_vid on
  // every hit, which forced Cache-Control: private/no-store and CDN MISS
  // on every public event HTML request (#399).
  if (!hasUtmTouch(currentTouch) && !refCode) return response;

  const cookieOptions = {
    httpOnly: true,
    maxAge: ATTRIBUTION_COOKIE_MAX_AGE,
    path: "/",
    sameSite: "lax" as const,
    secure: req.nextUrl.protocol === "https:",
  };
  const visitorId = req.cookies.get(ATTRIBUTION_VISITOR_COOKIE)?.value;
  if (!visitorId) {
    response.cookies.set(ATTRIBUTION_VISITOR_COOKIE, crypto.randomUUID(), {
      ...cookieOptions,
      maxAge: 365 * 24 * 60 * 60,
    });
  }

  if (hasUtmTouch(currentTouch)) {
    const firstTouch =
      decodeUtmTouch(req.cookies.get(ATTRIBUTION_FIRST_COOKIE)?.value) ??
      currentTouch;
    response.cookies.set(
      ATTRIBUTION_FIRST_COOKIE,
      encodeUtmTouch(firstTouch),
      cookieOptions,
    );
    response.cookies.set(
      ATTRIBUTION_LAST_COOKIE,
      encodeUtmTouch(currentTouch),
      cookieOptions,
    );
  }

  // #246: persist inbound referral code for conversion attribution.
  // Click counting happens in page/server helpers (not middleware — no DB).
  if (refCode) {
    response.cookies.set(REFERRAL_COOKIE, refCode, {
      ...cookieOptions,
      maxAge: REFERRAL_COOKIE_MAX_AGE,
    });
  }

  return response;
}

/** Paths that are safe to CDN-cache for signed-out visitors. */
function isPublicCacheablePath(pathname: string): boolean {
  if (pathname === "/" || pathname === "/events" || pathname === "/speakers") {
    return true;
  }
  if (!pathname.startsWith("/events/")) return false;
  // Never cache authed / transactional event surfaces.
  const blocked = [
    "/me",
    "/confirmation",
    "/privacy",
    "/register",
    "/review",
    "/verify",
    "/sponsor-claim",
    "/virtual",
    "/cfp",
  ];
  return !blocked.some((segment) => pathname.includes(segment));
}

export function applyPublicCacheHeaders(
  req: NextRequest,
  response: NextResponse
): NextResponse {
  // Skip when this response (or the request) carries personalization cookies.
  if (response.cookies.getAll().length > 0) return response;
  if (req.cookies.get("__session") || req.cookies.get("__client_uat")) {
    return response;
  }
  // Private-event unlock and demo session cookies are per-visitor — never
  // put those responses into a shared CDN cache (P1 cache isolation).
  const cookieNames = req.cookies.getAll().map((c) => c.name);
  if (
    cookieNames.some(
      (n) => n.startsWith("cos_evt_access_") || n === "cos-demo-session"
    )
  ) {
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
  // Demo / referral / UTM landings are per-visitor — do not share-cache.
  const params = req.nextUrl.searchParams;
  if (
    params.has("demo") ||
    params.has("ref") ||
    params.has("utm_source") ||
    params.has("utm_medium") ||
    params.has("utm_campaign") ||
    params.has("gclid") ||
    params.has("gbraid") ||
    params.has("wbraid") ||
    params.has("fbclid") ||
    params.has("msclkid") ||
    params.has("keyword")
  ) {
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
  // Public event HTML / listings only. Sensitive surfaces (confirmation, /me,
  // register, organizer, auth APIs) are not in this allowlist and keep their
  // route-level private,no-store (or default no shared cache).
  if (!isPublicCacheablePath(req.nextUrl.pathname)) return response;

  // #1169: Per-request CSP nonces in HTML must never be share-cached with a
  // CDN. Checked here, immediately before public-cache promotion — after the
  // explicit private,no-store branches above, so a nonce never suppresses
  // that stronger, more specific directive for access-gated/personalized
  // responses. Check both: CSP_NONCE_HEADER (set explicitly on the response
  // by the custom-domain rewrite path) and the Content-Security-Policy
  // header's embedded 'nonce-…' directive (the default nextWithCsp() path
  // only ever sets CSP_NONCE_HEADER on the *request*, not the response — the
  // nonce is only visible on the response inside the CSP header string).
  if (
    response.headers.get(CSP_NONCE_HEADER) ||
    response.headers.get("Content-Security-Policy")?.includes("'nonce-")
  ) {
    return response;
  }

  response.headers.set(
    "Cache-Control",
    "public, s-maxage=60, stale-while-revalidate=300"
  );
  return response;
}

/**
 * Embed routes (#137): allow framing only for configured ancestors.
 * Global CSP uses frame-ancestors 'none'; we replace it for /embed/*.
 * X-Frame-Options DENY from next.config is cleared so CSP can control framing.
 */
function applyEmbedSecurityHeaders(
  response: NextResponse,
  frameAncestorsDirective: string,
): NextResponse {
  const existingCsp = response.headers.get("Content-Security-Policy");
  if (existingCsp) {
    const parts = existingCsp
      .split(";")
      .map((p) => p.trim())
      .filter(Boolean)
      .filter((p) => !p.toLowerCase().startsWith("frame-ancestors"));
    parts.push(frameAncestorsDirective);
    response.headers.set("Content-Security-Policy", parts.join("; "));
  } else {
    response.headers.set("Content-Security-Policy", frameAncestorsDirective);
  }
  response.headers.delete("X-Frame-Options");
  return response;
}

const EMBED_SCHEDULE_PATH =
  /^\/embed\/([^/]+)\/schedule\/?$/;

/**
 * Best-effort middleware gate for embed routes. Full enforcement also runs
 * in the page (DB-backed). Middleware denies when token is present in the
 * edge cache of allowlists via a same-origin public API lookup.
 */
async function handleEmbedRoute(req: NextRequest): Promise<NextResponse | null> {
  const match = EMBED_SCHEDULE_PATH.exec(req.nextUrl.pathname);
  if (!match) return null;

  const token = match[1];
  if (!token || token.length < 16) {
    return withCspHeader(
      new NextResponse("Not found", { status: 404 }),
      req,
    );
  }

  // Look up allowlist via public API so middleware stays free of Prisma/Node.
  let allowedDomains: string[] = [];
  let allowedCidrs: string[] = [];
  let enabled = false;
  try {
    const lookupUrl = new URL(
      `/api/public/embed-access?token=${encodeURIComponent(token)}`,
      req.nextUrl.origin,
    );
    const res = await fetch(lookupUrl, {
      headers: { accept: "application/json" },
      // Avoid caching deny decisions across token rotations for too long.
      next: { revalidate: 30 },
    });
    if (res.ok) {
      const body = (await res.json()) as {
        enabled?: boolean;
        allowedDomains?: string[];
        allowedCidrs?: string[];
      };
      enabled = Boolean(body.enabled);
      allowedDomains = Array.isArray(body.allowedDomains)
        ? body.allowedDomains
        : [];
      allowedCidrs = Array.isArray(body.allowedCidrs) ? body.allowedCidrs : [];
    }
  } catch {
    // Fall through to page-level enforcement if lookup fails.
    const response = nextWithCsp(req);
    return applyEmbedSecurityHeaders(
      response,
      "frame-ancestors 'none'",
    );
  }

  const requestHost = hostFromOriginOrReferer(
    req.headers.get("origin"),
    req.headers.get("referer"),
  );
  const clientIp = clientIpFromHeaders({
    get: (name) => req.headers.get(name),
  });
  const access = evaluateEmbedAccess({
    enabled,
    allowedDomains,
    allowedCidrs,
    requestHost,
    clientIp,
  });

  const frameAncestors = buildFrameAncestorsCsp(
    access.allowed ? allowedDomains : [],
  );

  // Always continue to the page so it can render the authorized schedule or
  // a clear unauthorized state. Middleware only adjusts framing headers.
  const response = nextWithCsp(req);
  return applyEmbedSecurityHeaders(response, frameAncestors);
}

/**
 * Host-based rewrite for Event.customDomain (#3). Platform hosts are ignored.
 */
async function rewriteCustomDomainHost(
  req: NextRequest,
): Promise<NextResponse | null> {
  const host = normalizeHostHeader(
    req.headers.get("x-forwarded-host") ?? req.headers.get("host"),
  );
  if (!host || isPlatformHost(host)) return null;

  // Never rewrite API, static, or auth surfaces through the event path.
  const { pathname } = req.nextUrl;
  if (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/sign-in") ||
    pathname.startsWith("/sign-up") ||
    pathname.startsWith("/embed/") ||
    pathname.startsWith("/organizer")
  ) {
    return null;
  }

  try {
    const lookupUrl = new URL(
      `/api/public/custom-domain?host=${encodeURIComponent(host)}`,
      req.nextUrl.origin,
    );
    const res = await fetch(lookupUrl, {
      headers: { accept: "application/json" },
      next: { revalidate: 60 },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { slug?: string | null };
    if (!body.slug) return null;

    const mapped = mapCustomDomainPath(pathname, body.slug);
    if (mapped === pathname) {
      // Still attach a marker header for debugging / SEO helpers.
      const response = nextWithCsp(req);
      response.headers.set("x-event-custom-domain", host);
      response.headers.set("x-event-slug", body.slug);
      return response;
    }

    const url = req.nextUrl.clone();
    url.pathname = mapped;
    // One nonce for request + response CSP — mismatched nonces block scripts.
    const nonce = createCspNonce();
    const csp = buildContentSecurityPolicy({ nonce });
    const response = NextResponse.rewrite(url, {
      request: {
        headers: (() => {
          const h = new Headers(req.headers);
          h.set(CSP_NONCE_HEADER, nonce);
          h.set("Content-Security-Policy", csp);
          h.set("x-event-custom-domain", host);
          h.set("x-event-slug", body.slug);
          return h;
        })(),
      },
    });
    response.headers.set(CSP_NONCE_HEADER, nonce);
    response.headers.set("Content-Security-Policy", csp);
    response.headers.set("x-event-custom-domain", host);
    response.headers.set("x-event-slug", body.slug);
    return withRequestId(response, resolveRequestId(req));
  } catch {
    return null;
  }
}

export default async function middleware(req: NextRequest) {
  // Next.js 16 drops a valueless query key from the Page `searchParams`
  // object. Preserve the documented `/?demo` shorthand by normalizing it
  // to an explicit UI-only value before the request reaches the homepage.
  if (
    req.nextUrl.pathname === "/" &&
    req.nextUrl.searchParams.has("demo") &&
    req.nextUrl.searchParams.get("demo") === ""
  ) {
    const normalizedUrl = req.nextUrl.clone();
    normalizedUrl.searchParams.set("demo", "1");
    return withCspHeader(NextResponse.redirect(normalizedUrl), req);
  }

  // #137 embed framing headers (before Clerk so unauthenticated embeds work).
  const embedResponse = await handleEmbedRoute(req);
  if (embedResponse) {
    return embedResponse;
  }

  // #3 custom domain host → /events/{slug}/... rewrite.
  const domainRewrite = await rewriteCustomDomainHost(req);
  if (domainRewrite) {
    return applyPublicCacheHeaders(
      req,
      captureMarketingAttribution(req, domainRewrite),
    );
  }

  if (clerkMw) {
    return applyPublicCacheHeaders(
      req,
      captureMarketingAttribution(req, (await clerkMw(req)) as NextResponse)
    );
  }

  // Fail closed: Clerk isn't configured (or failed to init). Only
  // non-protected routes are reachable; protected surfaces redirect to
  // setup-required. Unknown paths fall through (Next 404) — not setup (#385).
  // Event-scoped organizer deep links still go to the demo interstitial so
  // demoMode events can be previewed without Clerk (#1068); the interstitial
  // page fails non-demo events closed itself.
  if (
    isProtectedRouteFallback(req.nextUrl.pathname) &&
    !isDemoOrganizerPreviewBypass(req) &&
    !isCronBearerRequest(req) &&
    !isInngestServeRequest(req)
  ) {
    const eventSlug = extractOrganizerEventSlug(req.nextUrl.pathname);
    if (eventSlug) {
      const returnPath = req.nextUrl.pathname + req.nextUrl.search;
      return withCspHeader(
        NextResponse.redirect(
          new URL(
            buildDemoPreviewInterstitialPath(eventSlug, returnPath),
            req.url,
          ),
        ),
        req,
      );
    }
    return withCspHeader(
      NextResponse.redirect(new URL("/setup-required", req.url)),
      req,
    );
  }
  return applyPublicCacheHeaders(
    req,
    captureMarketingAttribution(req, nextWithCsp(req)),
  );
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};

// Names the route tests import. Separate from the declarations above so those
// declaration texts stay identical to the pre-split module (issue #373).
export {
  PROTECTED_ROUTE_PATTERNS,
  compilePattern,
  isDemoOrganizerPreviewBypass,
};
