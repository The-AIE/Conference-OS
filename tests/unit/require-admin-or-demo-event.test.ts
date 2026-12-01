/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SNAPSHOT_ENV = { ...process.env };

function restoreEnv() {
  for (const key of Object.keys(process.env)) {
    if (!(key in SNAPSHOT_ENV)) delete process.env[key];
  }
  Object.assign(process.env, SNAPSHOT_ENV);
}

const mocks = {
  auth: vi.fn(),
  currentUser: vi.fn(),
  getUserList: vi.fn(),
  findUnique: vi.fn(),
  readDemoSessionCookies: vi.fn(),
};

// clerkClient() is the dedup-safe retry path (#920) — a genuinely different
// mocked function from currentUser(), so a test asserting both were called
// actually proves the retry re-calls the mocked API rather than just
// calling currentUser() a second time (the ineffective PR #944 approach).
vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
  currentUser: mocks.currentUser,
  clerkClient: async () => ({
    users: { getUserList: mocks.getUserList },
  }),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: {
      findUnique: mocks.findUnique,
    },
  },
}));

vi.mock("@/lib/demo-mode-session-server", () => ({
  readDemoSessionCookies: () => mocks.readDemoSessionCookies(),
}));

async function freshAuth() {
  vi.resetModules();
  return import("../../src/lib/auth");
}

describe("requireAdminOrDemoEvent", () => {
  beforeEach(() => {
    restoreEnv();
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
    mocks.getUserList.mockReset();
    mocks.findUnique.mockReset();
    mocks.readDemoSessionCookies.mockReset();
    // Default: no demo-preview opt-in unless a test enables it (#387).
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });
    // Must not contain the substring "placeholder" — isClerkConfigured rejects those.
    process.env.CLERK_SECRET_KEY = "sk_test_live_configured_key";
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_live_configured_key";
  });

  afterEach(() => {
    restoreEnv();
    vi.clearAllMocks();
  });

  it("does not grant organizer preview for a private demo even with an active public demo session (#528)", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.findUnique.mockResolvedValue({ demoMode: true, visibility: "PRIVATE" });
    mocks.readDemoSessionCookies.mockResolvedValue({ active: true, eventSlug: "public-demo" });
    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("private-demo")).rejects.toThrow();
  });

  it("returns admin mode (readOnly false) for a real admin", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockResolvedValue({
      id: "user_admin",
      publicMetadata: { role: "admin" },
    });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("demo-event")).resolves.toEqual({
      mode: "admin",
      readOnly: false,
    });
    // Admin short-circuit must not require a demoMode DB hit.
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });

  it("retries via clerkClient().users.getUserList() on a transient currentUser() failure, and grants admin (#920)", async () => {
    // The dedup-safe retry: currentUser() throws once (simulating the
    // transient Clerk API blip from the CI matrix), and the retry calls a
    // GENUINELY DIFFERENT mocked function (getUserList, not currentUser
    // again) — proving the retry actually re-calls the mocked API rather
    // than replaying the same call, which is exactly what made PR #944's
    // first attempt ineffective against Next's fetch deduplication.
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockRejectedValueOnce(new Error("clerk backend blip"));
    mocks.getUserList.mockResolvedValueOnce({
      data: [{ id: "user_admin", publicMetadata: { role: "admin" } }],
      totalCount: 1,
    });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("demo-event")).resolves.toEqual({
      mode: "admin",
      readOnly: false,
    });
    expect(mocks.currentUser).toHaveBeenCalledTimes(1);
    expect(mocks.getUserList).toHaveBeenCalledTimes(1);
    expect(mocks.getUserList).toHaveBeenCalledWith({
      userId: ["user_admin"],
      limit: 1,
    });
  });

  it("shows the distinguishable /auth-retry state (not /unauthorized) when both the currentUser() call and the dedup-safe retry fail (#920)", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockRejectedValue(new Error("clerk backend down"));
    mocks.getUserList.mockRejectedValue(new Error("clerk backend still down"));
    mocks.findUnique.mockResolvedValue({ demoMode: false });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("private-event")).rejects.toMatchObject(
      {
        digest: expect.stringContaining("NEXT_REDIRECT;replace;/auth-retry"),
      }
    );
    expect(mocks.currentUser).toHaveBeenCalledTimes(1);
    expect(mocks.getUserList).toHaveBeenCalledTimes(1);
  });

  it("a genuinely never-settling Clerk request is bounded by the attempt timeout, not left to hang indefinitely (#920)", async () => {
    // Regression coverage for a cross-vendor review gap: the other
    // both-fail test above uses immediate rejections, which never actually
    // exercises withTimeout()'s setTimeout firing — a real hung connection
    // just never resolves or rejects at all. Fake timers let us prove the
    // 900ms attempt timeout (twice) + 150ms backoff genuinely bounds the
    // wait instead of relying on the mock rejecting on its own.
    vi.useFakeTimers();
    try {
      mocks.auth.mockResolvedValue({ userId: "user_admin" });
      mocks.currentUser.mockReturnValue(new Promise(() => {}));
      mocks.getUserList.mockReturnValue(new Promise(() => {}));
      mocks.findUnique.mockResolvedValue({ demoMode: false });

      const { requireAdminOrDemoEvent } = await freshAuth();
      const pending = requireAdminOrDemoEvent("private-event");
      // Attach the rejection assertion before advancing fake timers so the
      // promise is never briefly "unhandled" between rejecting and being
      // awaited below.
      const assertion = expect(pending).rejects.toMatchObject({
        digest: expect.stringContaining("NEXT_REDIRECT;replace;/auth-retry"),
      });
      // Worst case: attempt 1 timeout (900ms) + retry backoff (150ms) +
      // attempt 2 timeout (900ms) = 1950ms. Advance well past that.
      await vi.advanceTimersByTimeAsync(2500);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("a clean non-admin result (no thrown error) is never retried and still fails closed to /unauthorized, not /auth-retry", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_attendee" });
    mocks.currentUser.mockResolvedValue({
      id: "user_attendee",
      publicMetadata: { role: "attendee" },
    });
    mocks.findUnique.mockResolvedValue({ demoMode: false });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("private-event")).rejects.toMatchObject(
      {
        digest: expect.stringContaining("NEXT_REDIRECT;replace;/unauthorized"),
      }
    );
    // A real, clean "not admin" answer must never trigger the #920 retry
    // (getUserList). redirectFailClosed may re-resolve via currentUser.
    expect(mocks.currentUser).toHaveBeenCalled();
    expect(mocks.getUserList).not.toHaveBeenCalled();
  });

  it("returns demo mode (readOnly true) only with demo session cookie + demoMode", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.findUnique.mockResolvedValue({ demoMode: true });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: true,
      eventSlug: "demo-event",
    });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("demo-event")).resolves.toEqual({
      mode: "demo",
      readOnly: true,
    });
    expect(mocks.findUnique).toHaveBeenCalledWith({
      where: { slug: "demo-event" },
      select: { demoMode: true, visibility: true },
    });
  });

  it("sends anonymous demoMode event without demo session cookie to interstitial (#1068 / #387)", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.findUnique.mockResolvedValue({ demoMode: true });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("demo-event")).rejects.toMatchObject({
      digest: expect.stringContaining(
        "NEXT_REDIRECT;replace;/demo-preview?event=demo-event"
      ),
    });
  });

  /**
   * #387 regression (hard AC for #1068): a cookie-less request on a demoMode
   * organizer path must NEVER resolve to organizer access (mode admin/demo).
   * Auto-grant on mere demoMode re-creates the exposure that returned
   * "Revenue (actual) $367,500" at 200 for anonymous visitors.
   *
   * This test must fail if requireAdminOrDemoEvent is changed to:
   *   if (event?.demoMode === true) return { mode: "demo", readOnly: true };
   * without checking the session cookie. Verified by temporarily applying
   * that auto-grant and confirming FAIL, then reapplying the dual-condition
   * gate and confirming PASS.
   */
  it("#387 regression: cookie-less demoMode request never grants organizer access (no 200 data path)", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.findUnique.mockResolvedValue({ demoMode: true });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });

    const { requireAdminOrDemoEvent } = await freshAuth();

    // Must reject (redirect) — a fulfilled { mode: "demo" } would mean the
    // page could render organizer data at 200 without an explicit opt-in.
    let granted: unknown = null;
    let rejected: unknown = null;
    try {
      granted = await requireAdminOrDemoEvent("ai-space-jam");
    } catch (err) {
      rejected = err;
    }

    expect(granted).toBeNull();
    expect(rejected).toBeTruthy();
    expect(granted).not.toEqual({ mode: "demo", readOnly: true });
    expect(granted).not.toEqual({ mode: "admin", readOnly: false });
    // Dual-condition gate: cookie was consulted before deciding.
    expect(mocks.readDemoSessionCookies).toHaveBeenCalled();
    expect(rejected).toMatchObject({
      digest: expect.stringMatching(
        /NEXT_REDIRECT;replace;\/(demo-preview|sign-in)/
      ),
    });
  });

  it("preserves originally requested organizer path on interstitial redirect (#1068)", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.findUnique.mockResolvedValue({ demoMode: true });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });

    const { redirectToDemoPreviewInterstitial } = await freshAuth();
    let digest = "";
    try {
      await redirectToDemoPreviewInterstitial(
        "ai-space-jam",
        "/organizer/events/ai-space-jam/checkin"
      );
    } catch (err) {
      digest = String((err as { digest?: string })?.digest ?? err);
    }
    expect(digest).toContain(
      "NEXT_REDIRECT;replace;/demo-preview?event=ai-space-jam"
    );
    expect(digest).toContain(
      encodeURIComponent("/organizer/events/ai-space-jam/checkin")
    );
  });

  it("non-demo event (example-conf-2027 style) still redirects anonymous to sign-in (#1068 AC)", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.findUnique.mockResolvedValue({ demoMode: false });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });

    const { requireAdminOrDemoEvent } = await freshAuth();
    let digest = "";
    try {
      await requireAdminOrDemoEvent("example-conf-2027");
    } catch (err) {
      digest = String((err as { digest?: string })?.digest ?? err);
    }
    expect(digest).toContain("NEXT_REDIRECT;replace;/sign-in");
    // Must not open the demo interstitial grant path for non-demo events.
    expect(digest).not.toContain("/demo-preview");
  });

  it("sends signed-in non-admin on demoMode event without cookie to interstitial (#1068)", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_attendee" });
    mocks.currentUser.mockResolvedValue({
      id: "user_attendee",
      publicMetadata: { role: "attendee" },
    });
    mocks.findUnique.mockResolvedValue({ demoMode: true });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("demo-event")).rejects.toMatchObject({
      digest: expect.stringContaining(
        "NEXT_REDIRECT;replace;/demo-preview?event=demo-event"
      ),
    });
  });

  it("returns demo mode for signed-in non-admin when demoMode + session cookie", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_attendee" });
    mocks.currentUser.mockResolvedValue({
      id: "user_attendee",
      publicMetadata: { role: "attendee" },
    });
    mocks.findUnique.mockResolvedValue({ demoMode: true });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: true,
      eventSlug: "demo-event",
    });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("demo-event")).resolves.toEqual({
      mode: "demo",
      readOnly: true,
    });
  });

  it("denies (redirect unauthorized) for non-admin when demoMode is false", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_attendee" });
    mocks.currentUser.mockResolvedValue({
      id: "user_attendee",
      publicMetadata: { role: "attendee" },
    });
    mocks.findUnique.mockResolvedValue({ demoMode: false });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("private-event")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/unauthorized"),
    });
  });

  it("cookie alone never grants access to a non-demo event (#387 / #1210)", async () => {
    // Stale or forged demo session cookie must not open a non-demo organizer page.
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.findUnique.mockResolvedValue({ demoMode: false });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: true,
      eventSlug: "private-event",
    });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("private-event")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/sign-in"),
    });
    // Gate must short-circuit on Event.demoMode — never treat cookie as sufficient.
    expect(mocks.findUnique).toHaveBeenCalled();
  });

  it("denies (redirect sign-in) when unauthenticated and demoMode is false", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.findUnique.mockResolvedValue({ demoMode: false });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("private-event")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/sign-in"),
    });
  });

  it("denies (redirect sign-in) when event is missing (demoMode not confirmed)", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.findUnique.mockResolvedValue(null);

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("missing-event")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/sign-in"),
    });
  });

  it("fail-closed: unconfigured Clerk + non-demo event → setup-required", async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    mocks.findUnique.mockResolvedValue({ demoMode: false });

    const { requireAdminOrDemoEvent, isClerkConfigured } = await freshAuth();
    expect(isClerkConfigured).toBe(false);
    await expect(requireAdminOrDemoEvent("private-event")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/setup-required"),
    });
  });

  it("fail-closed: unconfigured Clerk still allows confirmed demoMode + session", async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    mocks.findUnique.mockResolvedValue({ demoMode: true });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: true,
      eventSlug: "demo-event",
    });

    const { requireAdminOrDemoEvent, isClerkConfigured } = await freshAuth();
    expect(isClerkConfigured).toBe(false);
    await expect(requireAdminOrDemoEvent("demo-event")).resolves.toEqual({
      mode: "demo",
      readOnly: true,
    });
  });

  it("fail-closed: DB error without confirmed demoMode denies access", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.findUnique.mockRejectedValue(new Error("db down"));

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("any-event")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/sign-in"),
    });
  });

  it("Case G: thrown auth() is identity-unknown and fails closed to /auth-retry (#1964)", async () => {
    // Thrown auth() does not establish whether a live session exists. The
    // only truthful outcome is identity-unknown → retry, not sign-in.
    mocks.auth.mockImplementation(() => {
      throw new Error("no request context");
    });
    mocks.findUnique.mockResolvedValue({ demoMode: false });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("private-event")).rejects.toMatchObject(
      {
        digest: expect.stringContaining("NEXT_REDIRECT;replace;/auth-retry"),
      }
    );
  });

  it("Case G2: rejected auth() is identity-unknown and fails closed to /auth-retry (#1964)", async () => {
    mocks.auth.mockRejectedValue(new Error("clerk backend unreachable"));
    mocks.findUnique.mockResolvedValue({ demoMode: false });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("private-event")).rejects.toMatchObject(
      {
        digest: expect.stringContaining("NEXT_REDIRECT;replace;/auth-retry"),
      }
    );
  });
});

describe("page and API gates fail closed on identity-unknown (#1964)", () => {
  beforeEach(() => {
    restoreEnv();
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
    mocks.getUserList.mockReset();
    mocks.findUnique.mockReset();
    mocks.readDemoSessionCookies.mockReset();
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });
    process.env.CLERK_SECRET_KEY = "sk_test_live_configured_key";
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_live_configured_key";
  });

  afterEach(() => {
    restoreEnv();
    vi.clearAllMocks();
  });

  it("requireAuth: clean anonymous still routes to sign-in", async () => {
    mocks.auth.mockResolvedValue({ userId: null });

    const { requireAuth } = await freshAuth();
    await expect(requireAuth("/organizer/events")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/sign-in"),
    });
  });

  it("requireAuth: thrown auth() routes to /auth-retry, not sign-in", async () => {
    mocks.auth.mockImplementation(() => {
      throw new Error("no request context");
    });

    const { requireAuth } = await freshAuth();
    await expect(requireAuth("/organizer/events")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/auth-retry"),
    });
  });

  it("requireAuth: rejected auth() routes to /auth-retry, not sign-in", async () => {
    mocks.auth.mockRejectedValue(new Error("clerk backend unreachable"));

    const { requireAuth } = await freshAuth();
    await expect(requireAuth("/organizer/events")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/auth-retry"),
    });
  });

  it("requireAdminApi: clean anonymous is 401 ERR_AUTH_001, not 503", async () => {
    mocks.auth.mockResolvedValue({ userId: null });

    const { requireAdminApi } = await freshAuth();
    const response = await requireAdminApi();
    expect(response).not.toBeNull();
    expect(response!.status).toBe(401);
    await expect(response!.json()).resolves.toMatchObject({
      code: "ERR_AUTH_001",
    });
  });

  it("requireAdminApi: thrown auth() is 503 ERR_AUTH_003, not 401", async () => {
    mocks.auth.mockImplementation(() => {
      throw new Error("no request context");
    });

    const { requireAdminApi } = await freshAuth();
    const response = await requireAdminApi();
    expect(response).not.toBeNull();
    expect(response!.status).toBe(503);
    await expect(response!.json()).resolves.toMatchObject({
      code: "ERR_AUTH_003",
    });
  });

  it("requireAdminApi: rejected auth() is 503 ERR_AUTH_003, not 401", async () => {
    mocks.auth.mockRejectedValue(new Error("clerk backend unreachable"));

    const { requireAdminApi } = await freshAuth();
    const response = await requireAdminApi();
    expect(response).not.toBeNull();
    expect(response!.status).toBe(503);
    await expect(response!.json()).resolves.toMatchObject({
      code: "ERR_AUTH_003",
    });
  });

  it("requireCheckinOrAdminApi: thrown auth() is 503 ERR_AUTH_003, not 401", async () => {
    mocks.auth.mockImplementation(() => {
      throw new Error("no request context");
    });

    const { requireCheckinOrAdminApi } = await freshAuth();
    const response = await requireCheckinOrAdminApi();
    expect(response).not.toBeNull();
    expect(response!.status).toBe(503);
    await expect(response!.json()).resolves.toMatchObject({
      code: "ERR_AUTH_003",
    });
  });

  it("requireAdminOrDemoSessionForOrganizerHome: thrown auth() routes to /auth-retry", async () => {
    mocks.auth.mockImplementation(() => {
      throw new Error("no request context");
    });

    const { requireAdminOrDemoSessionForOrganizerHome } = await freshAuth();
    await expect(
      requireAdminOrDemoSessionForOrganizerHome()
    ).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/auth-retry"),
    });
  });

  it("requireCheckinAdminOrDemoSession: rejected auth() routes to /auth-retry", async () => {
    mocks.auth.mockRejectedValue(new Error("clerk backend unreachable"));

    const { requireCheckinAdminOrDemoSession } = await freshAuth();
    await expect(requireCheckinAdminOrDemoSession()).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/auth-retry"),
    });
  });

  it("getCurrentSubject: clean anonymous is null, not thrown", async () => {
    mocks.auth.mockResolvedValue({ userId: null });

    const { getCurrentSubject } = await freshAuth();
    await expect(getCurrentSubject()).resolves.toBeNull();
  });

  it("getCurrentSubject: thrown auth() is IdentityUnknownError, not null", async () => {
    mocks.auth.mockImplementation(() => {
      throw new Error("no request context");
    });

    const { getCurrentSubject, IdentityUnknownError } = await freshAuth();
    await expect(getCurrentSubject()).rejects.toBeInstanceOf(IdentityUnknownError);
  });

  it("getCurrentSubject: rejected auth() is IdentityUnknownError, not null", async () => {
    mocks.auth.mockRejectedValue(new Error("clerk backend unreachable"));

    const { getCurrentSubject, IdentityUnknownError } = await freshAuth();
    await expect(getCurrentSubject()).rejects.toBeInstanceOf(IdentityUnknownError);
  });

  it("getCurrentSubject: auth() subject survives a failing profile lookup", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_holder" });
    mocks.currentUser.mockRejectedValue(new Error("profile timeout"));
    mocks.getUserList.mockRejectedValue(new Error("profile still down"));

    const { getCurrentSubject } = await freshAuth();
    await expect(getCurrentSubject()).resolves.toBe("user_holder");
    expect(mocks.currentUser).not.toHaveBeenCalled();
    expect(mocks.getUserList).not.toHaveBeenCalled();
  });

  it("requireAuth: profile outage returns the subject without a profile lookup", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockRejectedValue(new Error("profile timeout"));
    mocks.getUserList.mockRejectedValue(new Error("profile still down"));

    const { requireAuth } = await freshAuth();
    await expect(requireAuth("/organizer/events")).resolves.toBe("user_admin");
    expect(mocks.currentUser).not.toHaveBeenCalled();
    expect(mocks.getUserList).not.toHaveBeenCalled();
  });

  it("requireAuthenticatedActorApi: profile outage is 503, not a confirmed actor", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockRejectedValue(new Error("profile timeout"));
    mocks.getUserList.mockRejectedValue(new Error("profile still down"));

    const { requireAuthenticatedActorApi } = await freshAuth();
    const gate = await requireAuthenticatedActorApi();
    expect(gate.user).toBeNull();
    expect(gate.error).not.toBeNull();
    expect(gate.error!.status).toBe(503);
    await expect(gate.error!.json()).resolves.toMatchObject({
      code: "ERR_AUTH_003",
    });
    expect(mocks.currentUser).toHaveBeenCalledTimes(1);
    expect(mocks.getUserList).toHaveBeenCalledTimes(1);
  });

  it("requireAuthenticatedActorApi: clean anonymous is 401 ERR_AUTH_001", async () => {
    mocks.auth.mockResolvedValue({ userId: null });

    const { requireAuthenticatedActorApi } = await freshAuth();
    const gate = await requireAuthenticatedActorApi();
    expect(gate.user).toBeNull();
    expect(gate.error).not.toBeNull();
    expect(gate.error!.status).toBe(401);
    await expect(gate.error!.json()).resolves.toMatchObject({
      code: "ERR_AUTH_001",
    });
  });

  it("requireAuthenticatedActorApi: thrown auth() is 503 ERR_AUTH_003, not 401", async () => {
    mocks.auth.mockImplementation(() => {
      throw new Error("no request context");
    });

    const { requireAuthenticatedActorApi } = await freshAuth();
    const gate = await requireAuthenticatedActorApi();
    expect(gate.user).toBeNull();
    expect(gate.error).not.toBeNull();
    expect(gate.error!.status).toBe(503);
    await expect(gate.error!.json()).resolves.toMatchObject({
      code: "ERR_AUTH_003",
    });
  });

  it("requirePageActor: one successful resolution survives a later profile outage", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockResolvedValueOnce({
      id: "user_admin",
      publicMetadata: { role: "admin" },
    });
    mocks.currentUser.mockRejectedValue(new Error("second resolution outage"));
    mocks.getUserList.mockRejectedValue(new Error("profile still down"));

    const { requirePageActor } = await freshAuth();
    await expect(requirePageActor("/dashboard")).resolves.toMatchObject({
      id: "user_admin",
      role: "admin",
    });
    expect(mocks.auth).toHaveBeenCalledTimes(1);
    expect(mocks.currentUser).toHaveBeenCalledTimes(1);
    expect(mocks.getUserList).not.toHaveBeenCalled();
  });

  it("requirePageActor: clean anonymous signs in with the dashboard return path", async () => {
    mocks.auth.mockResolvedValue({ userId: null });

    const { requirePageActor } = await freshAuth();
    await expect(requirePageActor("/dashboard")).rejects.toMatchObject({
      digest: expect.stringContaining(
        "NEXT_REDIRECT;replace;/sign-in?redirect_url=%2Fdashboard"
      ),
    });
    expect(mocks.currentUser).not.toHaveBeenCalled();
  });

  it("requirePageActor: unconfigured Clerk routes to /setup-required", async () => {
    process.env.CLERK_SECRET_KEY = ["sk", "test", "placeholder"].join("_");
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_placeholder";

    const { requirePageActor } = await freshAuth();
    await expect(requirePageActor("/dashboard")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/setup-required"),
    });
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.currentUser).not.toHaveBeenCalled();
  });

  it("requirePageActor: profile outage routes to /auth-retry, not unauthorized", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockRejectedValue(new Error("profile timeout"));
    mocks.getUserList.mockRejectedValue(new Error("profile still down"));

    const { requirePageActor } = await freshAuth();
    await expect(requirePageActor("/dashboard")).rejects.toMatchObject({
      digest: expect.stringContaining(
        "NEXT_REDIRECT;replace;/auth-retry?returnPath=%2Fdashboard"
      ),
    });
  });

  it("requirePageActor: thrown auth() routes to /auth-retry, not sign-in", async () => {
    mocks.auth.mockImplementation(() => {
      throw new Error("no request context");
    });

    const { requirePageActor } = await freshAuth();
    await expect(requirePageActor("/dashboard")).rejects.toMatchObject({
      digest: expect.stringContaining(
        "NEXT_REDIRECT;replace;/auth-retry?returnPath=%2Fdashboard"
      ),
    });
    expect(mocks.currentUser).not.toHaveBeenCalled();
  });

  it("requirePageActor: missing actor on an ok resolution fails closed", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockResolvedValue(null);

    const { requirePageActor } = await freshAuth();
    await expect(requirePageActor("/dashboard")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/unauthorized"),
    });
    expect(mocks.auth).toHaveBeenCalledTimes(1);
    expect(mocks.currentUser).toHaveBeenCalledTimes(1);
    expect(mocks.getUserList).not.toHaveBeenCalled();
  });

  it("requirePageActor: mismatched actor fails closed to /unauthorized", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockResolvedValue({
      id: "other_user",
      publicMetadata: { role: "admin" },
    });

    const { requirePageActor } = await freshAuth();
    await expect(requirePageActor("/dashboard")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/unauthorized"),
    });
    expect(mocks.auth).toHaveBeenCalledTimes(1);
    expect(mocks.currentUser).toHaveBeenCalledTimes(1);
    expect(mocks.getUserList).not.toHaveBeenCalled();
  });

  it("dashboard page calls only requirePageActor", () => {
    const source = readFileSync(
      new URL("../../src/app/(public)/dashboard/page.tsx", import.meta.url),
      "utf8"
    );
    expect(source).toContain('requirePageActor("/dashboard")');
    expect(source).not.toMatch(/getCurrentUser\s*\(/);
    expect(source).not.toMatch(/requireAuth\s*\(/);
  });
});
