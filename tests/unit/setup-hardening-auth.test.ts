/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Auth gate for getSetupHardeningReport (PR #737 / issue #667).
 * Report exposes env posture (DB host, key presence, escape hatches) and must
 * not stay invokable by anonymous or non-admin callers after setup completes.
 * Style mirrors tests/unit/hardening.test.ts + setup action mock patterns.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  requireAuth: vi.fn(),
  requireAuthorized: vi.fn(),
  hasAdminClaimMarker: vi.fn(),
  getUserList: vi.fn(),
  runHardeningPass: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({
    users: {
      getUserList: mocks.getUserList,
    },
  }),
}));

vi.mock("@/lib/auth", () => ({
  requireAuth: mocks.requireAuth,
  requireAdmin: vi.fn(),
}));

vi.mock("@/lib/authz", () => ({
  requireAuthorized: mocks.requireAuthorized,
}));

vi.mock("@/lib/setup/admin-claim", () => ({
  hasAdminClaimMarker: mocks.hasAdminClaimMarker,
  releaseAdminClaimIfOwner: vi.fn(),
  tryClaimAdminSlot: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    eulaAcceptance: { findFirst: vi.fn(), create: vi.fn() },
    adminClaim: {
      create: vi.fn(),
      findUnique: vi.fn(),
      deleteMany: vi.fn(),
    },
    auditLog: { create: vi.fn() },
  },
}));

vi.mock("@/lib/hardening", () => ({
  runHardeningPass: mocks.runHardeningPass,
}));

import { getSetupHardeningReport } from "../../src/app/setup/actions";

const EMPTY_REPORT = {
  generatedAt: "2026-07-26T12:00:00.000Z",
  environment: {
    isProduction: false,
    isVercel: false,
    vercelEnv: null,
  },
  checks: [],
  summary: { pass: 0, fail: 0, warn: 0, skipped: 0, fixed: 0 },
  hasFailures: false,
  fixLogs: [],
};

describe("getSetupHardeningReport auth gate (PR #737)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue("user_setup_1");
    mocks.runHardeningPass.mockResolvedValue(EMPTY_REPORT);
    mocks.getUserList.mockResolvedValue({ data: [] });
  });

  it("does not read the claim marker when requireAuth refuses", async () => {
    mocks.requireAuth.mockRejectedValue(new Error("sign-in required"));

    await expect(getSetupHardeningReport()).rejects.toThrow(/sign-in required/);
    expect(mocks.requireAuthorized).not.toHaveBeenCalled();
    expect(mocks.hasAdminClaimMarker).not.toHaveBeenCalled();
    expect(mocks.getUserList).not.toHaveBeenCalled();
    expect(mocks.runHardeningPass).not.toHaveBeenCalled();
  });

  it("rejects unsigned callers (fail-closed; no report returned)", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.hasAdminClaimMarker.mockResolvedValue(true);
    mocks.requireAuthorized.mockRejectedValue(new Error("Unauthorized"));

    await expect(getSetupHardeningReport()).rejects.toThrow(/Unauthorized/);
    expect(mocks.requireAuthorized).toHaveBeenCalledWith("organizer:admin");
    expect(mocks.runHardeningPass).not.toHaveBeenCalled();
  });

  it("rejects signed-in non-admin when setup already complete", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_attendee" });
    mocks.hasAdminClaimMarker.mockResolvedValue(true);
    mocks.requireAuthorized.mockRejectedValue(new Error("Unauthorized"));

    await expect(getSetupHardeningReport()).rejects.toThrow(/Unauthorized/);
    expect(mocks.requireAuthorized).toHaveBeenCalledWith("organizer:admin");
    expect(mocks.runHardeningPass).not.toHaveBeenCalled();
  });

  it("allows signed-in first-run caller without organizer:admin", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_setup_1" });
    mocks.hasAdminClaimMarker.mockResolvedValue(false);
    mocks.getUserList.mockResolvedValue({ data: [] });

    const report = await getSetupHardeningReport();
    expect(report).toEqual(EMPTY_REPORT);
    expect(mocks.requireAuthorized).not.toHaveBeenCalled();
    expect(mocks.runHardeningPass).toHaveBeenCalledTimes(1);
    expect(mocks.runHardeningPass).toHaveBeenCalledWith(
      expect.objectContaining({ applyFixes: false }),
    );
  });

  it("allows organizer admin after setup via requireAuthorized", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.hasAdminClaimMarker.mockResolvedValue(true);
    mocks.requireAuthorized.mockResolvedValue("user_admin");

    await expect(getSetupHardeningReport()).resolves.toEqual(EMPTY_REPORT);
    expect(mocks.requireAuthorized).toHaveBeenCalledWith("organizer:admin");
    expect(mocks.runHardeningPass).toHaveBeenCalledTimes(1);
  });
});
