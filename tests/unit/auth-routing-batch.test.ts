/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { NextRequest as NextRequestType } from "next/server";
import {
  isProtectedRouteFallback,
  isPublicRouteFallback,
} from "../../src/middleware";
import {
  buildSignInAbsoluteUrl,
  buildSignInUrl,
  normalizeReturnPath,
} from "../../src/lib/auth-redirect";
import {
  DEMO_SESSION_COOKIE,
  DEMO_SESSION_COOKIE_VALUE,
} from "../../src/lib/demo-mode";

const SNAPSHOT_ENV = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in SNAPSHOT_ENV)) delete process.env[key];
  }
  Object.assign(process.env, SNAPSHOT_ENV);
}

async function freshMiddleware() {
  vi.resetModules();
  const [{ default: middleware }, { NextRequest }] = await Promise.all([
    import("../../src/middleware"),
    import("next/server"),
  ]);
  return { middleware, NextRequest: NextRequest as typeof NextRequestType };
}

describe("auth-redirect helpers (#386)", () => {
  it("buildSignInUrl preserves path and query as redirect_url", () => {
    expect(buildSignInUrl("/events/ai-space-jam/virtual/s1")).toBe(
      "/sign-in?redirect_url=%2Fevents%2Fai-space-jam%2Fvirtual%2Fs1"
    );
    expect(
      buildSignInUrl(
        "/events/ai-space-jam/register/transfer/tok?x=1"
      )
    ).toContain("redirect_url=");
    expect(
      decodeURIComponent(
        buildSignInUrl(
          "/events/ai-space-jam/register/transfer/tok?x=1"
        ).split("redirect_url=")[1]!
      )
    ).toBe("/events/ai-space-jam/register/transfer/tok?x=1");
  });

  it("buildSignInAbsoluteUrl is absolute and keeps the token path", () => {
    const url = buildSignInAbsoluteUrl(
      "https://example.com/events/x/review",
      "/events/x/sponsor-claim/abc123"
    );
    expect(url.startsWith("https://example.com/sign-in")).toBe(true);
    expect(url).toContain("redirect_url=");
    expect(decodeURIComponent(url.split("redirect_url=")[1]!)).toBe(
      "/events/x/sponsor-claim/abc123"
    );
  });

  it("normalizeReturnPath rejects open redirects", () => {
    expect(normalizeReturnPath("//evil.com")).toBe("");
    expect(normalizeReturnPath("https://evil.com/phish")).toBe("/phish");
    expect(normalizeReturnPath("/events/ok")).toBe("/events/ok");
  });
});

describe("protected-route invert (#385 #389)", () => {
  it("does not treat unknown paths as protected (→ Next 404, not sign-in)", () => {
    for (const path of [
      "/no-such-page",
      "/foo/bar",
      "/about",
      "/agenda",
      "/events/ai-space-jam/this-does-not-exist",
    ]) {
      expect(isProtectedRouteFallback(path)).toBe(false);
      expect(isPublicRouteFallback(path)).toBe(true);
    }
  });

  it("keeps genuinely protected surfaces protected", () => {
    for (const path of [
      "/dashboard",
      "/organizer",
      "/organizer/events",
      "/organizer/venues",
      "/organizer/docs",
      "/profile",
      "/speaker",
      "/sponsor",
      "/sponsor/onboarding",
      "/sponsor/onboarding/inv_1",
      "/api/admin/reviews/rev_1",
      "/events/ai-space-jam/me",
      "/events/ai-space-jam/privacy",
    ]) {
      expect(isProtectedRouteFallback(path)).toBe(true);
      expect(isPublicRouteFallback(path)).toBe(false);
    }
  });

  it("treats health, event icons, and tokenized flows as public", () => {
    for (const path of [
      "/api/health",
      "/api/status",
      "/status",
      // Dual-auth MCP (API key or Clerk) — handler enforces auth (#59)
      "/api/mcp",
      "/events/ai-space-jam/icon",
      "/events/ai-space-jam/icon-9d2qa4",
      "/events/ai-space-jam/apple-icon",
      "/events/ai-space-jam/apple-icon-xyz",
      "/events/ai-space-jam/register/group/claim",
      "/events/ai-space-jam/register/group/claim/tok",
      "/events/ai-space-jam/register/transfer",
      "/events/ai-space-jam/register/transfer/tok",
      "/events/ai-space-jam/sponsor-claim",
      "/events/ai-space-jam/sponsor-claim/tok",
      // #1222: Clerk ticket redeem must stay public so the invitee can
      // establish a session before hitting the protected wizard.
      "/partner-onboarding/redeem",
      "/events/ai-space-jam/verify",
      "/events/ai-space-jam/verify/email",
      "/events/ai-space-jam/virtual/session-1",
      "/events/ai-space-jam/review",
      "/events/ai-space-jam/confirmation",
    ]) {
      expect(isProtectedRouteFallback(path)).toBe(false);
      expect(isPublicRouteFallback(path)).toBe(true);
    }
  });

  it("event-scoped organizer is protected without demo session (#387)", () => {
    expect(
      isProtectedRouteFallback("/organizer/events/ai-space-jam")
    ).toBe(true);
    expect(
      isProtectedRouteFallback("/organizer/events/ai-space-jam/revenue")
    ).toBe(true);
  });
});

describe("middleware fail-closed without Clerk (#385 #386)", () => {
  afterEach(() => {
    restoreEnv();
    vi.doUnmock("@/lib/db");
  });

  it("unknown route and /api/health pass through; protected redirects to setup-required", async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    vi.doMock("@/lib/db", () => ({
      prisma: { event: { findUnique: vi.fn().mockResolvedValue({
        id: "public-event", slug: "ai-space-jam", status: "PUBLISHED", visibility: "PUBLIC", accessPasswordHash: null,
      }) } },
    }));

    const { middleware, NextRequest } = await freshMiddleware();

    for (const path of [
      "/no-such-page",
      "/api/health",
      "/api/status",
      "/status",
      "/events/ai-space-jam/icon-9d2qa4",
      "/events/ai-space-jam/register/transfer/tok123",
    ]) {
      const res = await middleware(
        new NextRequest(new URL(`http://localhost${path}`))
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("x-middleware-next")).toBe("1");
    }

    const adminRes = await middleware(
      new NextRequest(new URL("http://localhost/organizer/events"))
    );
    expect(adminRes.status).toBe(307);
    expect(adminRes.headers.get("location")).toContain("/setup-required");
  });

  it("demo session cookie bypasses middleware for role homes + event organizer (#387 #1116)", async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

    const { middleware, NextRequest } = await freshMiddleware();

    // NextRequest cookies are set via the Cookie header in tests.
    const headers = new Headers();
    headers.set("cookie", `${DEMO_SESSION_COOKIE}=${DEMO_SESSION_COOKIE_VALUE}`);

    for (const path of [
      "/organizer/events/ai-space-jam/analytics",
      "/organizer",
      "/organizer/events",
      "/checkin",
      "/sponsor/clxxxxxxxxsponsor01",
    ]) {
      const bypassRes = await middleware(
        new NextRequest(new URL(`http://localhost${path}`), { headers })
      );
      expect(bypassRes.status).toBe(200);
      expect(bypassRes.headers.get("location")).toBeNull();
    }

    // Non-home organizer surfaces stay gated even with the cookie.
    const sitewide = await middleware(
      new NextRequest(new URL("http://localhost/organizer/venues"), {
        headers,
      })
    );
    expect(sitewide.status).toBe(307);
    expect(sitewide.headers.get("location")).toContain("/setup-required");

    // Profile stays gated — demo does not mint an attendee persona session.
    const profile = await middleware(
      new NextRequest(new URL("http://localhost/profile"), { headers })
    );
    expect(profile.status).toBe(307);
    expect(profile.headers.get("location")).toContain("/setup-required");
  });
  it("cold event-scoped organizer deep link redirects to demo-preview interstitial (#1068)", async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

    const { middleware, NextRequest } = await freshMiddleware();

    const cold = await middleware(
      new NextRequest(
        new URL("http://localhost/organizer/events/ai-space-jam/checkin")
      )
    );
    expect(cold.status).toBe(307);
    const loc = cold.headers.get("location") ?? "";
    expect(loc).toContain("/demo-preview");
    expect(loc).toContain("event=ai-space-jam");
    expect(loc).toContain("next=");
    expect(decodeURIComponent(loc)).toContain(
      "/organizer/events/ai-space-jam/checkin"
    );

    // Same interstitial path for other event-scoped organizer surfaces.
    for (const path of [
      "/organizer/events/ai-space-jam/analytics",
      "/organizer/events/ai-space-jam/revenue",
      "/organizer/events/ai-space-jam/cfp",
    ]) {
      const res = await middleware(
        new NextRequest(new URL(`http://localhost${path}`))
      );
      expect(res.status).toBe(307);
      const rLoc = res.headers.get("location") ?? "";
      expect(rLoc).toContain("/demo-preview");
      expect(rLoc).toContain("event=ai-space-jam");
      expect(decodeURIComponent(rLoc)).toContain(path);
    }

    // Sitewide organizer list still setup-required (no event slug).
    const sitewide = await middleware(
      new NextRequest(new URL("http://localhost/organizer/events"))
    );
    expect(sitewide.status).toBe(307);
    expect(sitewide.headers.get("location")).toContain("/setup-required");

    // /organizer/events/new stays gated.
    const newEvent = await middleware(
      new NextRequest(new URL("http://localhost/organizer/events/new"))
    );
    expect(newEvent.status).toBe(307);
    expect(newEvent.headers.get("location")).toContain("/setup-required");
  });

  it("sitewide organizer routes stay gated even with demo cookie (#1068 AC)", async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

    const { middleware, NextRequest } = await freshMiddleware();
    const headers = new Headers();
    headers.set("cookie", `${DEMO_SESSION_COOKIE}=${DEMO_SESSION_COOKIE_VALUE}`);

    // List home is intentionally bypassable for demo catalog (#1116).
    const list = await middleware(
      new NextRequest(new URL("http://localhost/organizer/events"), {
        headers,
      })
    );
    expect(list.status).toBe(200);

    // Create + non-event organizer surfaces stay gated with cookie present.
    for (const path of [
      "/organizer/events/new",
      "/organizer/venues",
      "/organizer/admin",
      "/organizer/reviews",
    ]) {
      const res = await middleware(
        new NextRequest(new URL(`http://localhost${path}`), { headers })
      );
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/setup-required");
    }
  });
});
