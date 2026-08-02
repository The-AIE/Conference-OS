/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Integration-style coverage for `getCurrentUserOrTestIdentity()` — the
 * actual wrapper public form actions call. `tests/unit/test-mode-server.test.ts`
 * already isolates the pure `resolveTestIdentityOverride` security boundary
 * without mocking Clerk/cookies; this file proves the wrapper wires that
 * boundary up correctly, including the #978 round-1 finding-1 regression
 * (an invalid/expired/tampered/wrong-admin cookie must return `null`, NEVER
 * silently fall back to the real signed-in admin's own identity).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookiesGet: vi.fn(),
  headersGet: vi.fn(),
  auth: vi.fn(),
  currentUser: vi.fn(),
  getCurrentUser: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: mocks.cookiesGet }),
  headers: async () => ({ get: mocks.headersGet }),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
  currentUser: mocks.currentUser,
}));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
  isClerkConfigured: true,
}));

const REAL_ADMIN_USER = { id: "user_admin_1", email: "admin@example.com" };

describe("getCurrentUserOrTestIdentity", () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.TEST_MODE_ENABLED = "true";
    delete process.env.VERCEL_ENV;
    delete process.env.NEXT_PUBLIC_APP_ENV;
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    // Default: raw Cookie header names the Test Mode cookie (matches the
    // default `cookiesGet` value most tests below set). The one "no cookie
    // at all" test overrides this to `null` explicitly.
    mocks.headersGet.mockReturnValue("cos-test-mode-session=placeholder");
    mocks.getCurrentUser.mockResolvedValue({
      id: REAL_ADMIN_USER.id,
      email: REAL_ADMIN_USER.email,
      firstName: "Real",
      lastName: "Admin",
      imageUrl: null,
      role: "admin",
    });
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("#978 round-2 finding 1 regression: an EMPTY-STRING cookie value returns null, never the real admin identity", async () => {
    // `Cookie: cos-test-mode-session=` (empty value) still returns a
    // `{ value: "" }` entry from RequestCookies#get() — distinct from the
    // cookie being genuinely absent (`undefined`). Both are falsy in JS, so
    // a single `!raw` check conflated them; this must NOT take the
    // "no cookie" branch.
    mocks.cookiesGet.mockReturnValue({ value: "" });
    const { getCurrentUserOrTestIdentity } = await import("@/lib/test-mode-server");
    const result = await getCurrentUserOrTestIdentity();
    expect(result).toBeNull();
    expect(mocks.getCurrentUser).toHaveBeenCalledOnce();
  });

  it("returns the real getCurrentUser() result when no Test Mode cookie is present at all", async () => {
    mocks.headersGet.mockReturnValue(null); // no `Cookie` header names it at all
    mocks.cookiesGet.mockReturnValue(undefined);
    const { getCurrentUserOrTestIdentity } = await import("@/lib/test-mode-server");
    const result = await getCurrentUserOrTestIdentity();
    expect(result).toEqual(await mocks.getCurrentUser());
    // Clerk was never even consulted — the no-cookie path is a pure pass-through.
    expect(mocks.auth).not.toHaveBeenCalled();
  });

  it("#978 round-3 finding 1 regression: a cookie NAME present in the raw header but dropped by the parser (undecodable value) returns null, never the real admin identity", async () => {
    // Simulates Next's RequestCookies parser silently omitting a pair whose
    // value fails URI-decoding (e.g. a stray `%`) — `.get()` returns
    // `undefined` even though the browser DID send this cookie. Presence
    // must be established from the raw header text, not the parsed
    // accessor, or this collapses back to the "no cookie" branch.
    mocks.headersGet.mockReturnValue("cos-test-mode-session=%; other=1");
    mocks.cookiesGet.mockReturnValue(undefined); // parser dropped it
    const { getCurrentUserOrTestIdentity } = await import("@/lib/test-mode-server");
    const result = await getCurrentUserOrTestIdentity();
    expect(result).toBeNull();
    expect(mocks.getCurrentUser).toHaveBeenCalledOnce();
  });

  it("returns the fabricated persona when the cookie is valid and the current session is the same admin", async () => {
    const { issueTestModeToken } = await import("@/lib/test-mode-server");
    const token = issueTestModeToken("speaker", REAL_ADMIN_USER.id)!;
    mocks.cookiesGet.mockReturnValue({ value: token });
    const { getCurrentUserOrTestIdentity } = await import("@/lib/test-mode-server");
    const result = await getCurrentUserOrTestIdentity();
    expect(result).toMatchObject({ id: "test-mode-speaker", role: "speaker" });
  });

  it("#978 finding 1 regression: an EXPIRED cookie returns null, never the real admin identity", async () => {
    const { issueTestModeToken } = await import("@/lib/test-mode-server");
    const token = issueTestModeToken("sponsor", REAL_ADMIN_USER.id, Date.now() - 1000, 1)!; // already expired
    mocks.cookiesGet.mockReturnValue({ value: token });
    const { getCurrentUserOrTestIdentity } = await import("@/lib/test-mode-server");
    const result = await getCurrentUserOrTestIdentity();
    expect(result).toBeNull();
    expect(mocks.getCurrentUser).toHaveBeenCalledOnce();
  });

  it("#978 finding 1 regression: a TAMPERED cookie returns null, never the real admin identity", async () => {
    const { issueTestModeToken } = await import("@/lib/test-mode-server");
    const token = issueTestModeToken("sponsor", REAL_ADMIN_USER.id)!;
    const [body] = token.split(".");
    mocks.cookiesGet.mockReturnValue({ value: `${body}.forged-signature` });
    const { getCurrentUserOrTestIdentity } = await import("@/lib/test-mode-server");
    const result = await getCurrentUserOrTestIdentity();
    expect(result).toBeNull();
  });

  it("#978 finding 1 regression: a DIFFERENT admin now signed in returns null, never their own real identity", async () => {
    const { issueTestModeToken } = await import("@/lib/test-mode-server");
    const token = issueTestModeToken("sponsor", REAL_ADMIN_USER.id)!;
    mocks.cookiesGet.mockReturnValue({ value: token });
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_admin_2",
      email: "admin2@example.com",
      firstName: "Other",
      lastName: "Admin",
      imageUrl: null,
      role: "admin",
    });

    const { getCurrentUserOrTestIdentity } = await import("@/lib/test-mode-server");
    const result = await getCurrentUserOrTestIdentity();
    expect(result).toBeNull();
  });

  it("#978 finding 1 regression: the feature disabled server-side returns null for a still-valid cookie, not the real identity", async () => {
    const { issueTestModeToken } = await import("@/lib/test-mode-server");
    const token = issueTestModeToken("sponsor", REAL_ADMIN_USER.id)!;
    mocks.cookiesGet.mockReturnValue({ value: token });
    process.env.TEST_MODE_ENABLED = "false"; // flipped off after the cookie was minted

    const { getCurrentUserOrTestIdentity } = await import("@/lib/test-mode-server");
    const result = await getCurrentUserOrTestIdentity();
    expect(result).toBeNull();
  });

  it("ignores a stray Test Mode cookie in production and preserves the real identity", async () => {
    const { issueTestModeToken } = await import("@/lib/test-mode-server");
    const token = issueTestModeToken("sponsor", REAL_ADMIN_USER.id)!;
    mocks.cookiesGet.mockReturnValue({ value: token });
    process.env.VERCEL_ENV = "production";

    const { getCurrentUserOrTestIdentity } = await import("@/lib/test-mode-server");
    const result = await getCurrentUserOrTestIdentity();
    expect(result).toEqual(await mocks.getCurrentUser());
    expect(mocks.headersGet).not.toHaveBeenCalled();
  });

  it("returns null (not the real identity) when nobody is currently signed in but a cookie is present", async () => {
    const { issueTestModeToken } = await import("@/lib/test-mode-server");
    const token = issueTestModeToken("sponsor", REAL_ADMIN_USER.id)!;
    mocks.cookiesGet.mockReturnValue({ value: token });
    mocks.getCurrentUser.mockResolvedValue(null);

    const { getCurrentUserOrTestIdentity } = await import("@/lib/test-mode-server");
    const result = await getCurrentUserOrTestIdentity();
    expect(result).toBeNull();
  });
});
