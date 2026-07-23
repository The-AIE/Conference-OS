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
  findUnique: vi.fn(),
  readDemoSessionCookies: vi.fn(),
};

vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
  currentUser: mocks.currentUser,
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
      select: { demoMode: true },
    });
  });

  it("denies anonymous demoMode event without demo session cookie (#387)", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.findUnique.mockResolvedValue({ demoMode: true });
    mocks.readDemoSessionCookies.mockResolvedValue({
      active: false,
      eventSlug: null,
    });

    const { requireAdminOrDemoEvent } = await freshAuth();
    await expect(requireAdminOrDemoEvent("demo-event")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_REDIRECT;replace;/sign-in"),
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
});
