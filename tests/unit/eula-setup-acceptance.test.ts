/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EULA_VERSION,
  isEulaAcceptanceSatisfied,
} from "@/lib/legal/eula";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  requireAuth: vi.fn(),
  getUserList: vi.fn(),
  getUser: vi.fn(),
  updateUserMetadata: vi.fn(),
  eulaFindFirst: vi.fn(),
  eulaCreate: vi.fn(),
  adminClaimCreate: vi.fn(),
  adminClaimFindUnique: vi.fn(),
  adminClaimDeleteMany: vi.fn(),
  headers: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: vi.fn(),
  requireAuth: mocks.requireAuth,
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({
    users: {
      getUserList: mocks.getUserList,
      getUser: mocks.getUser,
      updateUserMetadata: mocks.updateUserMetadata,
    },
  }),
}));

const auditLogCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => ({
  prisma: {
    eulaAcceptance: {
      findFirst: mocks.eulaFindFirst,
      create: mocks.eulaCreate,
    },
    adminClaim: {
      create: mocks.adminClaimCreate,
      findUnique: mocks.adminClaimFindUnique,
      deleteMany: mocks.adminClaimDeleteMany,
    },
    auditLog: {
      create: auditLogCreate,
    },
  },
}));

vi.mock("next/headers", () => ({
  headers: mocks.headers,
}));

import {
  claimAdminRole,
  hasAcceptedCurrentEula,
} from "../../src/app/setup/actions";
import {
  hasAcceptedEulaVersion,
  recordEulaAcceptance,
} from "@/lib/legal/eula-acceptance";

beforeEach(() => {
  vi.stubEnv('VERCEL', '');
  vi.stubEnv('TRUSTED_PROXY_HOPS', '2');
  vi.clearAllMocks();
  auditLogCreate.mockResolvedValue({});
  mocks.auth.mockResolvedValue({ userId: "user_setup_1" });
  mocks.requireAuth.mockResolvedValue("user_setup_1");
  mocks.getUserList.mockResolvedValue({ data: [] });
  mocks.getUser.mockResolvedValue({
    id: "user_setup_1",
    primaryEmailAddressId: "email_1",
    emailAddresses: [
      { id: "email_1", emailAddress: "admin@example.com" },
    ],
  });
  mocks.updateUserMetadata.mockResolvedValue({});
  mocks.eulaFindFirst.mockResolvedValue(null);
  mocks.adminClaimCreate.mockResolvedValue({ id: "claim_1" });
  mocks.adminClaimFindUnique.mockResolvedValue(null);
  mocks.adminClaimDeleteMany.mockResolvedValue({ count: 0 });
  mocks.eulaCreate.mockImplementation(
    ({
      data,
      select,
    }: {
      data: Record<string, unknown>;
      select?: Record<string, boolean>;
    }) => {
      const full = {
        id: "eula_1",
        version: data.version as string,
        acceptedByClerkId: data.acceptedByClerkId,
        acceptedByEmail: data.acceptedByEmail,
        ipAddress: data.ipAddress,
      };
      if (select) {
        const picked: Record<string, unknown> = {};
        for (const key of Object.keys(select)) {
          if (select[key]) {
            picked[key] = full[key as keyof typeof full];
          }
        }
        return Promise.resolve(picked);
      }
      return Promise.resolve(full);
    }
  );
  mocks.headers.mockResolvedValue({
    get: (name: string) => {
      if (name === "x-forwarded-for") return "203.0.113.10, 10.0.0.1";
      return null;
    },
  });
});

describe("isEulaAcceptanceSatisfied (pure gate)", () => {
  it("blocks when neither prior acceptance nor request flag", () => {
    expect(
      isEulaAcceptanceSatisfied({
        alreadyAcceptedCurrentVersion: false,
        acceptedInRequest: false,
      })
    ).toBe(false);
  });

  it("allows when request accepts", () => {
    expect(
      isEulaAcceptanceSatisfied({
        alreadyAcceptedCurrentVersion: false,
        acceptedInRequest: true,
      })
    ).toBe(true);
  });

  it("allows when already accepted even without request flag (idempotent)", () => {
    expect(
      isEulaAcceptanceSatisfied({
        alreadyAcceptedCurrentVersion: true,
        acceptedInRequest: false,
      })
    ).toBe(true);
  });
});

describe("claimAdminRole EULA gate", () => {
  it("(a) rejects setup completion without EULA acceptance", async () => {
    const result = await claimAdminRole({ eulaAccepted: false });

    expect(result).toEqual({
      success: false,
      error:
        "You must accept the license and operator terms to complete setup.",
    });
    expect(mocks.eulaCreate).not.toHaveBeenCalled();
    expect(mocks.updateUserMetadata).not.toHaveBeenCalled();
  });

  it("(a) rejects when eulaAccepted is omitted", async () => {
    const result = await claimAdminRole();

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toMatch(/license and operator terms/i);
    }
    expect(mocks.eulaCreate).not.toHaveBeenCalled();
    expect(mocks.updateUserMetadata).not.toHaveBeenCalled();
  });

  it("(b) writes EulaAcceptance with current version on acceptance", async () => {
    const result = await claimAdminRole({ eulaAccepted: true });

    expect(result).toEqual({ success: true });
    expect(mocks.eulaCreate).toHaveBeenCalledWith({
      data: {
        version: EULA_VERSION,
        acceptedByClerkId: "user_setup_1",
        acceptedByEmail: "admin@example.com",
        ipAddress: "203.0.113.10",
      },
      select: { id: true, version: true },
    });
    expect(mocks.updateUserMetadata).toHaveBeenCalledWith("user_setup_1", {
      publicMetadata: { role: "admin" },
    });
    // #498 — first-run admin claim must leave an audit trail
    expect(auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorType: "HUMAN",
        actorId: "user_setup_1",
        action: "admin.claim_first_run",
        entityType: "User",
        entityId: "user_setup_1",
        diff: expect.objectContaining({
          role: "admin",
          eulaVersion: EULA_VERSION,
        }),
      }),
    });
  });

  it("(c) does not re-block when already accepted for current version", async () => {
    mocks.eulaFindFirst.mockResolvedValue({ id: "eula_existing" });

    const result = await claimAdminRole({ eulaAccepted: false });

    expect(result).toEqual({ success: true });
    expect(mocks.eulaCreate).not.toHaveBeenCalled();
    expect(mocks.updateUserMetadata).toHaveBeenCalledWith("user_setup_1", {
      publicMetadata: { role: "admin" },
    });
    expect(auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "admin.claim_first_run",
        actorId: "user_setup_1",
      }),
    });
  });

  it("still rejects unauthenticated callers even with acceptance flag", async () => {
    mocks.auth.mockResolvedValue({ userId: null });

    const result = await claimAdminRole({ eulaAccepted: true });

    expect(result).toEqual({
      success: false,
      error: "You must be signed in.",
    });
    expect(mocks.eulaCreate).not.toHaveBeenCalled();
    expect(auditLogCreate).not.toHaveBeenCalled();
  });

  it("does not claim admin when AdminClaim slot is already taken", async () => {
    mocks.adminClaimCreate.mockRejectedValue({ code: "P2002" });
    mocks.adminClaimFindUnique.mockResolvedValue({
      claimedByClerkId: "user_admin",
    });

    const result = await claimAdminRole({ eulaAccepted: true });

    expect(result).toEqual({
      success: false,
      error:
        "An admin user already exists. Contact your administrator for access.",
    });
    // Atomic claim fails before EULA ledger write / Clerk metadata.
    expect(mocks.eulaCreate).not.toHaveBeenCalled();
    expect(mocks.updateUserMetadata).not.toHaveBeenCalled();
    expect(auditLogCreate).not.toHaveBeenCalled();
  });
});

describe("eula-acceptance helpers", () => {
  it("hasAcceptedEulaVersion reflects ledger for current version", async () => {
    mocks.eulaFindFirst.mockResolvedValueOnce(null);
    await expect(hasAcceptedEulaVersion()).resolves.toBe(false);

    mocks.eulaFindFirst.mockResolvedValueOnce({ id: "eula_1" });
    await expect(hasAcceptedCurrentEula()).resolves.toBe(true);
    expect(mocks.eulaFindFirst).toHaveBeenLastCalledWith({
      where: { version: EULA_VERSION },
      select: { id: true },
    });
  });

  it("recordEulaAcceptance persists version, clerk id, and optional email/ip", async () => {
    const row = await recordEulaAcceptance({
      acceptedByClerkId: "user_2",
      acceptedByEmail: "ops@example.com",
      ipAddress: "198.51.100.4",
    });

    expect(row).toEqual({ id: "eula_1", version: EULA_VERSION });
    expect(mocks.eulaCreate).toHaveBeenCalledWith({
      data: {
        version: EULA_VERSION,
        acceptedByClerkId: "user_2",
        acceptedByEmail: "ops@example.com",
        ipAddress: "198.51.100.4",
      },
      select: { id: true, version: true },
    });
  });
});

afterEach(() => vi.unstubAllEnvs());
