/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { enforceEventAccess } from "@/lib/middleware/event-access";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type { ClerkMiddlewareAuth } from "@clerk/nextjs/server";
import { assertClerkProductionKeys } from "@/lib/clerk-production-keys";
import { buildSignInAbsoluteUrl } from "@/lib/auth-redirect";
import {
  buildDemoPreviewInterstitialPath,
  extractOrganizerEventSlug,
} from "@/lib/demo-mode";
import { nextWithCsp, withCspHeader } from "@/lib/middleware/request-id";
import {
  isCronBearerRequest,
  isDemoOrganizerPreviewBypass,
  isInngestServeRequest,
  isProtectedRouteFallback,
  PROTECTED_ROUTE_PATTERNS,
} from "@/lib/middleware/routes";
import { applyPublicCacheHeaders } from "@/lib/middleware/cache";
import { handleEmbedRoute } from "@/lib/middleware/embed";
import { rewriteCustomDomainHost } from "@/lib/middleware/custom-domain";
import { captureMarketingAttribution } from "@/lib/middleware/attribution";




export { applyPublicCacheHeaders } from "@/lib/middleware/cache";


export {
  compilePattern,
  isCronBearerRequest,
  isDemoOrganizerPreviewBypass,
  isInngestServeRequest,
  isProtectedRouteFallback,
  isPublicRouteFallback,
  PROTECTED_ROUTE_PATTERNS,
  PUBLIC_ROUTE_PATTERNS,
} from "@/lib/middleware/routes";



// Type-only import above is erased at compile time, so it's safe even when
// Clerk isn't configured at runtime — the require() below is the real
// conditional load and is intentionally CJS (see comment on it).
type ClerkMiddlewareFn = (req: NextRequest) => Response | Promise<Response>;

// Refuse Clerk development keys in Production while leaving local, preview, and staging
// environments unaffected. Configuration guidance:
// docs/runbooks/issue-120-clerk-production-keys.md.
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
          // Explicit demo-preview sessions can reach event organizer pages only while
          // requireAdminOrDemoEvent still checks Event.demoMode. Send signed-out deep-link visitors through
          // /demo-preview, which rechecks demo eligibility and grants a cookie only after an explicit click.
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
        // Clerk handles renewal redirects and cookies before invoking this callback.
        const eventAccessResponse = await enforceEventAccess(request);
        if (eventAccessResponse) return withCspHeader(eventAccessResponse, request);
        const domainRewrite = await rewriteCustomDomainHost(request);
        if (domainRewrite) return domainRewrite;
        // Return nextWithCsp() with nonce-bearing request headers so App Router can stamp Next.js and
        // next/script tags. Returning void would let Clerk continue without that nonce.
        return nextWithCsp(request);
      }
    );
  } catch {
    // Clerk initialization failed — falls through to the fail-closed
    // path below, same as "not configured". Never passthrough here.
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

  // Public embeds/domains must precede Clerk handshakes.
  if (!isProtectedRouteFallback(req.nextUrl.pathname)) {
    if (req.nextUrl.pathname.startsWith("/embed/")) {
      const eventAccessResponse = await enforceEventAccess(req);
      if (eventAccessResponse) return withCspHeader(eventAccessResponse, req);
      const embedResponse = await handleEmbedRoute(req);
      if (embedResponse) return embedResponse;
    }
    const domainRewrite = await rewriteCustomDomainHost(req);
    if (domainRewrite) return applyPublicCacheHeaders(req, captureMarketingAttribution(req, domainRewrite));
  }

  if (clerkMw) {
    return applyPublicCacheHeaders(
      req,
      captureMarketingAttribution(req, (await clerkMw(req)) as NextResponse)
    );
  }

  // Fail closed when Clerk is absent or cannot initialize: known protected surfaces require setup,
  // while unknown paths reach Next.js for 404 handling. Event organizer deep links may reach the demo
  // interstitial, whose own checks reject non-demo events.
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
  const eventAccessResponse = await enforceEventAccess(req);
  if (eventAccessResponse) return withCspHeader(eventAccessResponse, req);

  return applyPublicCacheHeaders(
    req,
    captureMarketingAttribution(req, nextWithCsp(req)),
  );
}

export const config = {
  runtime: "nodejs",
  matcher: [
    "/events/:path*",
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
