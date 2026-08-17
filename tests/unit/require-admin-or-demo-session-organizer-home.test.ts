/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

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
  eventCount: vi.fn(),
  readDemoSessionCookies: vi.fn(),
};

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
      count: mocks.eventCount,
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

describe("requireAdminOrDemoSessionForOrganizerHome", () => {
  beforeEach(() => {
    restoreEnv();
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
    mocks.getUserList.mockReset();
    mocks.eventCount.mockReset();
    mocks.readDemoSessionCookies.mockReset();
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

  it("returns admin mode (readOnly false) for a real admin", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.currentUser.mockResolvedValue({
      id: "user_admin",
      publicMetadata: { role: "admin" },
    });

    const { requireAdminOrDemoSessionForOrganizerHome } = await freshAuth();
    await expect(requireAdminOrDemoSessionForOrganizerHome()).resolves.toEqual({
      mode: "admin",
      readOnly: false,
    });
    expect(mocks.eventCount).not.toHaveBeenCalled();
    expect(mocks.readDemoSessionCookies).not.toHaveBeenCalled();
  });

  it("redirects authenticated non-admin to /unauthorized (not /sign-in) (#1174)", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_attendee" });
    mocks.currentUser.mockResolvedValue({
      id: "user_attendee",
      publicMetadata: { role: "attendee" },
    });

    const { requireAdminOrDemoSessionForOrganizerHome } = await freshAuth();
    try {
      await requireAdminOrDemoSessionForOrganizerHome();
      expect.fail("expected redirect");
    } catch (err) {
      const digest = (err as { digest?: string }).digest ?? "";
      expect(digest).toContain("NEXT_REDIRECT;replace;/unauthorized");
      // Must never bounce a live session to sign-in (infinite loop with redirect_url).
      expect(digest).not.toContain("/sign-in");
    }
  });

  it("redirects authenticated user with no actor row to /unauthorized (not /sign-in) (#1174)", async () => {
    // status ok + subject present, but actor null / non-admin identity —
    // same production shape as owner with missing admin role in ATA prod.
    mocks.auth.mockResolvedValue({ userId: "user_no_role" });
    mocks.currentUser.mockResolvedValue({
      id: "user_no_role",
      publicMetadata: {},
    });

    const { requireAdminOrDemoSessionForOrganizerHome } = await freshAuth();
    await expect(
      requireAdminOrDemoSessionForOrganizerHome()
    ).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/unauthorized"),
    });
  });

  it("redirects unauthenticated visitor to sign-in", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.currentUser.mockResolvedValue(null);

    const { requireAdminOrDemoSessionForOrganizerHome } = await freshAuth();
    await expect(
      requireAdminOrDemoSessionForOrganizerHome()
    ).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/sign-in"),
    });
  });

  it("returns demo mode (readOnly true) with active demo session + demoMode event", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: true,
      eventSlug: "demo-event",
    });
    mocks.eventCount.mockResolvedValue(1);

    const { requireAdminOrDemoSessionForOrganizerHome } = await freshAuth();
    await expect(requireAdminOrDemoSessionForOrganizerHome()).resolves.toEqual({
      mode: "demo",
      readOnly: true,
    });
    expect(mocks.eventCount).toHaveBeenCalledWith({
      where: { demoMode: true },
    });
  });

  it("demo session with zero demoMode events still falls through (no access grant)", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: true,
      eventSlug: "demo-event",
    });
    mocks.eventCount.mockResolvedValue(0);

    const { requireAdminOrDemoSessionForOrganizerHome } = await freshAuth();
    await expect(
      requireAdminOrDemoSessionForOrganizerHome()
    ).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/sign-in"),
    });
  });

  it("fail-closed: unconfigured Clerk → setup-required", async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

    const { requireAdminOrDemoSessionForOrganizerHome, isClerkConfigured } =
      await freshAuth();
    expect(isClerkConfigured).toBe(false);
    await expect(
      requireAdminOrDemoSessionForOrganizerHome()
    ).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/setup-required"),
    });
  });

  it("fail-closed: unconfigured Clerk still allows demo session + demoMode events", async () => {
    delete process.env.CLERK_SECRET_KEY;
    delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: true,
      eventSlug: "demo-event",
    });
    mocks.eventCount.mockResolvedValue(2);

    const { requireAdminOrDemoSessionForOrganizerHome, isClerkConfigured } =
      await freshAuth();
    expect(isClerkConfigured).toBe(false);
    await expect(requireAdminOrDemoSessionForOrganizerHome()).resolves.toEqual({
      mode: "demo",
      readOnly: true,
    });
  });
});
