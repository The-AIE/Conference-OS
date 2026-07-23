/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type { ClerkMiddlewareAuth } from "@clerk/nextjs/server";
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

// Type-only import above is erased at compile time, so it's safe even when
// Clerk isn't configured at runtime — the require() below is the real
// conditional load and is intentionally CJS (see comment on it).
type ClerkMiddlewareFn = (req: NextRequest) => Response | Promise<Response>;

// Single source of truth for public (unauthenticated) routes. Used both by
// Clerk's route matcher when Clerk is configured, and by the manual
// fallback matcher below when it isn't — so "what's public" can't drift
// between the two code paths.
export const PUBLIC_ROUTE_PATTERNS = [
  "/",
  "/setup-required",
  "/robots.txt",
  "/sitemap.xml",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/api/webhooks/(.*)",
  "/api/support/chat",
  "/api/track",
  "/api/public/(.*)",
  "/api/og/speaker-card",
  "/api/invoices/:token/pdf",
  "/api/v1/(.*)",
  "/api/docs",
  // Guest checkout: the register + group-register flows navigate here
  // scoped by registrationId / order accessToken. Without this, Clerk
  // bounces logged-out buyers to sign-in mid-purchase. See #298.
  "/api/checkout(.*)",
  "/reports/(.*)",
  "/events",
  "/events/:eventSlug",
  "/events/:eventSlug/tickets",
  "/events/:eventSlug/venue",
  "/events/:eventSlug/schedule(.*)",
  "/events/:eventSlug/sessions",
  // Site-wide speaker directory (not event-scoped).
  "/speakers",
  // Public event content that was previously bounced to sign-in (#298).
  "/events/:eventSlug/tracks(.*)",
  "/events/:eventSlug/recap(.*)",
  "/events/:eventSlug/speakers",
  // Retired event-scoped directory redirects to /speakers; keep public.
  "/events/:eventSlug/speakers/directory",
  "/events/:eventSlug/speakers/:speakerId/share",
  "/events/:eventSlug/cfp",
  "/events/:eventSlug/scholarships(.*)",
  // Public volunteer sign-up (issue #29). Guests can list published needs
  // and submit without signing in.
  "/events/:eventSlug/volunteers(.*)",
  // Policies index + detail. The index was uncovered (only the `/(.*)`
  // detail matched), so the footer "Event Policies" link 404'd/bounced
  // for signed-out visitors. See #298.
  "/events/:eventSlug/policies",
  "/events/:eventSlug/policies/(.*)",
  "/events/:eventSlug/watch(.*)",
  "/events/:eventSlug/register",
  "/events/:eventSlug/register/group(.*)",
  "/events/:eventSlug/register/transfer/(.*)",
  "/events/:eventSlug/confirmation",
  "/events/:eventSlug/sponsors(.*)",
  // Demo Mode: /?demo and /events/:slug?demo=ROLE are query-param only,
  // no separate route needed — the demo flag is handled in the page
  // components, not middleware. Listed here for documentation.
  // Version-matched help index and one registry-bound guide segment.
  "/help",
  "/help/:guide",
  // Sitewide public search (#12) — results only include published content.
  "/search",
  // #50: messaging preference matrix (tokenized unsubscribe + signed-in).
  "/preferences",
  "/preferences/(.*)",
  // Demo Mode: unauthenticated visitors may reach event-scoped
  // organizer pages; each page enforces requireAdminOrDemoEvent
  // (admin full access, or demoMode===true read-only). Sitewide
  // /organizer/* (events list, venues, docs, admin) stays gated.
  // Two patterns: base event workspace + nested segments. Do not use
  // `:eventSlug(.*)` — the fallback compiler treats any `:…` segment as
  // a single path piece and drops the wildcard.
  "/organizer/events/:eventSlug",
  "/organizer/events/:eventSlug/(.*)",
];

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
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const clerk = require("@clerk/nextjs/server");
    const isPublicRoute = clerk.createRouteMatcher(PUBLIC_ROUTE_PATTERNS);

    clerkMw = clerk.clerkMiddleware(
      async (auth: ClerkMiddlewareAuth, request: NextRequest) => {
        if (!isPublicRoute(request)) {
          // Explicit unauthenticatedUrl: without it, Clerk's default for
          // protected page routes with no signInUrl configured is a 404
          // rewrite (not a redirect) — invisible to users, looks like the
          // route doesn't exist. We always want a visible redirect to
          // sign-in instead.
          await auth.protect({
            unauthenticatedUrl: new URL("/sign-in", request.url).toString(),
          });
        }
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

const PUBLIC_ROUTE_REGEXPS = PUBLIC_ROUTE_PATTERNS.map(compilePattern);

export function isPublicRouteFallback(pathname: string): boolean {
  return PUBLIC_ROUTE_REGEXPS.some((re) => re.test(pathname));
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

function applyPublicCacheHeaders(
  req: NextRequest,
  response: NextResponse
): NextResponse {
  // Skip when this response (or the request) carries personalization cookies.
  if (response.cookies.getAll().length > 0) return response;
  if (req.cookies.get("__session") || req.cookies.get("__client_uat")) {
    return response;
  }
  // Demo / referral / UTM landings are per-visitor — do not share-cache.
  const params = req.nextUrl.searchParams;
  if (
    params.has("demo") ||
    params.has("ref") ||
    params.has("utm_source") ||
    params.has("utm_medium") ||
    params.has("utm_campaign")
  ) {
    return response;
  }
  if (!isPublicCacheablePath(req.nextUrl.pathname)) return response;

  response.headers.set(
    "Cache-Control",
    "public, s-maxage=60, stale-while-revalidate=300"
  );
  return response;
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
    return NextResponse.redirect(normalizedUrl);
  }

  if (clerkMw) {
    return applyPublicCacheHeaders(
      req,
      captureMarketingAttribution(req, (await clerkMw(req)) as NextResponse)
    );
  }

  // Fail closed: Clerk isn't configured (or failed to init). Only the
  // explicit public routes above are reachable; everything else —
  // /organizer, /api/admin, portals, etc. — is redirected. Never a
  // passthrough.
  if (isPublicRouteFallback(req.nextUrl.pathname)) {
    return applyPublicCacheHeaders(
      req,
      captureMarketingAttribution(req, NextResponse.next())
    );
  }
  return NextResponse.redirect(new URL("/setup-required", req.url));
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
