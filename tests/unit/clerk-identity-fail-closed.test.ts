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
  captureException: vi.fn(),
};

vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
  currentUser: mocks.currentUser,
  clerkClient: async () => ({
    users: { getUserList: mocks.getUserList },
  }),
}));

vi.mock("@/lib/sentry/capture", () => ({
  captureException: (...args: unknown[]) => mocks.captureException(...args),
}));

async function freshProvider() {
  vi.resetModules();
  return import("../../src/lib/identity/clerk");
}

describe("clerk identity fail-closed on auth() throw (#1964)", () => {
  beforeEach(() => {
    restoreEnv();
    mocks.auth.mockReset();
    mocks.currentUser.mockReset();
    mocks.getUserList.mockReset();
    mocks.captureException.mockReset();
    mocks.captureException.mockResolvedValue(undefined);
    // Must not contain the substring "placeholder" — isClerkIdentityConfigured
    // rejects those and would short-circuit every case to "unconfigured".
    process.env.CLERK_SECRET_KEY = "sk_test_live_configured_key";
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_live_configured_key";
  });

  afterEach(() => {
    restoreEnv();
    vi.clearAllMocks();
  });

  it("Case A: thrown auth() resolves to transient_error without falling through to profile fetch", async () => {
    mocks.auth.mockImplementation(() => {
      throw new Error("no request context");
    });

    const { clerkIdentityProvider } = await freshProvider();
    await expect(clerkIdentityProvider.resolveActor()).resolves.toEqual({
      status: "transient_error",
    });
    expect(mocks.currentUser).not.toHaveBeenCalled();
    expect(mocks.getUserList).not.toHaveBeenCalled();
    expect(mocks.captureException).toHaveBeenCalledTimes(1);
    expect(mocks.captureException.mock.calls[0][0]).toMatchObject({
      message: "no request context",
    });
    expect(mocks.captureException.mock.calls[0][1]).toEqual({
      scope: "identity",
      provider: "clerk",
      stage: "resolveActor.auth",
    });
  });

  it("Case B: rejected auth() resolves to transient_error without falling through to profile fetch", async () => {
    mocks.auth.mockRejectedValue(new Error("clerk backend unreachable"));

    const { clerkIdentityProvider } = await freshProvider();
    await expect(clerkIdentityProvider.resolveActor()).resolves.toEqual({
      status: "transient_error",
    });
    expect(mocks.currentUser).not.toHaveBeenCalled();
    expect(mocks.getUserList).not.toHaveBeenCalled();
    expect(mocks.captureException).toHaveBeenCalledTimes(1);
    expect(mocks.captureException.mock.calls[0][1]).toEqual({
      scope: "identity",
      provider: "clerk",
      stage: "resolveActor.auth",
    });
  });

  it("Case B2: non-Error auth() rejection still resolves to transient_error (unfiltered catch)", async () => {
    mocks.auth.mockRejectedValue("not-an-error-object");

    const { clerkIdentityProvider } = await freshProvider();
    await expect(clerkIdentityProvider.resolveActor()).resolves.toEqual({
      status: "transient_error",
    });
    expect(mocks.currentUser).not.toHaveBeenCalled();
    expect(mocks.getUserList).not.toHaveBeenCalled();
    expect(mocks.captureException).toHaveBeenCalledTimes(1);
    expect(mocks.captureException.mock.calls[0][0]).toBe("not-an-error-object");
    expect(mocks.captureException.mock.calls[0][1]).toEqual({
      scope: "identity",
      provider: "clerk",
      stage: "resolveActor.auth",
    });
  });

  it("Case C: clean { userId: null } remains unauthenticated (not transient_error)", async () => {
    mocks.auth.mockResolvedValue({ userId: null });

    const { clerkIdentityProvider } = await freshProvider();
    await expect(clerkIdentityProvider.resolveActor()).resolves.toEqual({
      status: "unauthenticated",
    });
    expect(mocks.currentUser).not.toHaveBeenCalled();
    expect(mocks.getUserList).not.toHaveBeenCalled();
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it("Case D: auth() success still retries via getUserList after currentUser() fails (#920)", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_1" });
    mocks.currentUser.mockRejectedValueOnce(new Error("blip"));
    mocks.getUserList.mockResolvedValueOnce({
      data: [{ id: "user_1", publicMetadata: {} }],
      totalCount: 1,
    });

    const { clerkIdentityProvider } = await freshProvider();
    await expect(clerkIdentityProvider.resolveActor()).resolves.toEqual({
      status: "ok",
      subject: "user_1",
      actor: {
        id: "user_1",
        email: undefined,
        verifiedEmails: [],
        firstName: null,
        lastName: null,
        imageUrl: null,
        role: "attendee",
      },
    });
    expect(mocks.getUserList).toHaveBeenCalledTimes(1);
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it("Case E: getSubject does not treat thrown auth() as confirmed anonymous", async () => {
    mocks.auth.mockImplementation(() => {
      throw new Error("x");
    });

    const { clerkIdentityProvider } = await freshProvider();
    await expect(clerkIdentityProvider.getSubject()).rejects.toMatchObject({
      name: "ClerkIdentityUnknownError",
    });
    expect(mocks.captureException).toHaveBeenCalledTimes(1);
    expect(mocks.captureException.mock.calls[0][0]).toMatchObject({
      message: "x",
    });
    expect(mocks.captureException.mock.calls[0][1]).toEqual({
      scope: "identity",
      provider: "clerk",
      stage: "getSubject.auth",
    });
  });

  it("Case E2: getSubject does not treat rejected auth() as confirmed anonymous", async () => {
    mocks.auth.mockRejectedValue(new Error("clerk backend unreachable"));

    const { clerkIdentityProvider } = await freshProvider();
    await expect(clerkIdentityProvider.getSubject()).rejects.toMatchObject({
      name: "ClerkIdentityUnknownError",
    });
    expect(mocks.captureException).toHaveBeenCalledTimes(1);
  });

  it("Case F: getSubject still returns the userId on a clean auth() success", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_2" });

    const { clerkIdentityProvider } = await freshProvider();
    await expect(clerkIdentityProvider.getSubject()).resolves.toBe("user_2");
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it("Case F2: getSubject still returns null on a clean anonymous auth() result", async () => {
    mocks.auth.mockResolvedValue({ userId: null });

    const { clerkIdentityProvider } = await freshProvider();
    await expect(clerkIdentityProvider.getSubject()).resolves.toBeNull();
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it("reports a terminal profile-fetch failure after the #920 retry is exhausted", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_1" });
    mocks.currentUser.mockRejectedValue(new Error("clerk backend down"));
    mocks.getUserList.mockRejectedValue(new Error("clerk backend still down"));

    const { clerkIdentityProvider } = await freshProvider();
    await expect(clerkIdentityProvider.resolveActor()).resolves.toEqual({
      status: "transient_error",
    });
    expect(mocks.captureException).toHaveBeenCalledTimes(1);
    expect(mocks.captureException.mock.calls[0][1]).toEqual({
      scope: "identity",
      provider: "clerk",
      stage: "resolveActor.profile",
    });
  });
});
