/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADMIN_CLAIM_KEY,
  createInMemoryAdminClaimStore,
  hasAdminClaimMarker,
  releaseAdminClaimIfOwner,
  simulateConcurrentAdminClaims,
  tryClaimAdminSlot,
} from "@/lib/setup/admin-claim";

describe("tryClaimAdminSlot (atomic unique claim)", () => {
  it("first claim succeeds as claimed", async () => {
    const store = createInMemoryAdminClaimStore();
    const result = await tryClaimAdminSlot("user_a", store);
    expect(result).toEqual({ outcome: "claimed" });
    expect(store.rows.get(ADMIN_CLAIM_KEY)?.claimedByClerkId).toBe("user_a");
  });

  it("same user retry is already_owned (idempotent)", async () => {
    const store = createInMemoryAdminClaimStore();
    await tryClaimAdminSlot("user_a", store);
    const retry = await tryClaimAdminSlot("user_a", store);
    expect(retry).toEqual({ outcome: "already_owned" });
  });

  it("second distinct user is taken", async () => {
    const store = createInMemoryAdminClaimStore();
    await tryClaimAdminSlot("user_a", store);
    const other = await tryClaimAdminSlot("user_b", store);
    expect(other).toEqual({
      outcome: "taken",
      claimedByClerkId: "user_a",
    });
  });

  it("hasAdminClaimMarker reflects row presence", async () => {
    const store = createInMemoryAdminClaimStore();
    await expect(hasAdminClaimMarker(store)).resolves.toBe(false);
    await tryClaimAdminSlot("user_a", store);
    await expect(hasAdminClaimMarker(store)).resolves.toBe(true);
  });

  it("releaseAdminClaimIfOwner only deletes when caller owns the row", async () => {
    const store = createInMemoryAdminClaimStore();
    await tryClaimAdminSlot("user_a", store);
    await releaseAdminClaimIfOwner("user_b", store);
    expect(store.rows.has(ADMIN_CLAIM_KEY)).toBe(true);
    await releaseAdminClaimIfOwner("user_a", store);
    expect(store.rows.has(ADMIN_CLAIM_KEY)).toBe(false);
  });
});

describe("concurrent first-run admin claim (#506 TOCTOU)", () => {
  it("exactly one of many concurrent claims succeeds", async () => {
    const store = createInMemoryAdminClaimStore();
    const clerkUserIds = Array.from({ length: 12 }, (_, i) => `user_${i}`);

    const summary = await simulateConcurrentAdminClaims({
      clerkUserIds,
      store,
    });

    expect(summary.claimed).toBe(1);
    expect(summary.taken).toBe(11);
    expect(summary.alreadyOwned).toBe(0);
    expect(summary.claimed + summary.taken + summary.alreadyOwned).toBe(12);
    expect(store.rows.size).toBe(1);
  });

  it("two concurrent distinct users: only one becomes admin claim holder", async () => {
    const store = createInMemoryAdminClaimStore();

    const [a, b] = await Promise.all([
      tryClaimAdminSlot("user_ada", store),
      tryClaimAdminSlot("user_grace", store),
    ]);

    const outcomes = [a.outcome, b.outcome].sort();
    expect(outcomes).toEqual(["claimed", "taken"]);
    expect(store.rows.size).toBe(1);
    const owner = store.rows.get(ADMIN_CLAIM_KEY)!.claimedByClerkId;
    expect(["user_ada", "user_grace"]).toContain(owner);
  });

  it("repeated concurrent waves never create a second claim row", async () => {
    const store = createInMemoryAdminClaimStore();

    for (let wave = 0; wave < 5; wave++) {
      await simulateConcurrentAdminClaims({
        clerkUserIds: [`wave_${wave}_a`, `wave_${wave}_b`, `wave_${wave}_c`],
        store,
      });
    }

    expect(store.rows.size).toBe(1);
    // First wave produced the sole claim; later waves are all taken.
    const after = await tryClaimAdminSlot("latecomer", store);
    expect(after.outcome).toBe("taken");
  });
});

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  requireAuth: vi.fn(),
  requireAuthorized: vi.fn(),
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
  requireAuth: mocks.requireAuth,
  requireAdmin: vi.fn(),
}));

vi.mock("@/lib/authz", () => ({
  requireAuthorized: mocks.requireAuthorized,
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
      create: vi.fn(),
    },
  },
}));

vi.mock("next/headers", () => ({
  headers: mocks.headers,
}));

import { claimAdminRole, checkAdminExists } from "../../src/app/setup/actions";

describe("claimAdminRole integrates atomic AdminClaim", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue("user_setup_1");
    mocks.requireAuthorized.mockResolvedValue("user_setup_1");
    mocks.auth.mockResolvedValue({ userId: "user_setup_1" });
    mocks.getUserList.mockResolvedValue({ data: [] });
    mocks.getUser.mockResolvedValue({
      id: "user_setup_1",
      primaryEmailAddressId: "email_1",
      emailAddresses: [{ id: "email_1", emailAddress: "admin@example.com" }],
    });
    mocks.updateUserMetadata.mockResolvedValue({});
    mocks.eulaFindFirst.mockResolvedValue(null);
    mocks.eulaCreate.mockResolvedValue({ id: "eula_1", version: "1.0" });
    mocks.adminClaimCreate.mockResolvedValue({ id: "claim_1" });
    mocks.adminClaimFindUnique.mockResolvedValue(null);
    mocks.adminClaimDeleteMany.mockResolvedValue({ count: 1 });
    mocks.headers.mockResolvedValue({
      get: () => null,
    });
  });

  it("writes AdminClaim then Clerk admin metadata on success", async () => {
    const result = await claimAdminRole({ eulaAccepted: true });
    expect(result).toEqual({ success: true });
    expect(mocks.adminClaimCreate).toHaveBeenCalledWith({
      data: {
        claimKey: ADMIN_CLAIM_KEY,
        claimedByClerkId: "user_setup_1",
      },
      select: { id: true },
    });
    expect(mocks.updateUserMetadata).toHaveBeenCalledWith("user_setup_1", {
      publicMetadata: { role: "admin" },
    });
  });

  it("rejects without writing Clerk metadata when claim slot is taken", async () => {
    mocks.adminClaimCreate.mockRejectedValue({ code: "P2002" });
    mocks.adminClaimFindUnique.mockResolvedValue({
      claimedByClerkId: "user_other",
    });

    const result = await claimAdminRole({ eulaAccepted: true });

    expect(result).toEqual({
      success: false,
      error:
        "An admin user already exists. Contact your administrator for access.",
    });
    expect(mocks.updateUserMetadata).not.toHaveBeenCalled();
    expect(mocks.eulaCreate).not.toHaveBeenCalled();
  });

  it("allows already_owned claim holder to finish Clerk metadata (idempotent)", async () => {
    mocks.adminClaimCreate.mockRejectedValue({ code: "P2002" });
    mocks.adminClaimFindUnique.mockResolvedValue({
      claimedByClerkId: "user_setup_1",
    });
    mocks.eulaFindFirst.mockResolvedValue({ id: "eula_existing" });

    const result = await claimAdminRole({ eulaAccepted: false });

    expect(result).toEqual({ success: true });
    expect(mocks.updateUserMetadata).toHaveBeenCalledWith("user_setup_1", {
      publicMetadata: { role: "admin" },
    });
  });

  it("releases claim when a pre-existing Clerk admin is found after winning slot", async () => {
    mocks.getUserList.mockResolvedValue({
      data: [
        {
          id: "user_legacy_admin",
          publicMetadata: { role: "admin" },
        },
      ],
    });

    const result = await claimAdminRole({ eulaAccepted: true });

    expect(result.success).toBe(false);
    expect(mocks.adminClaimDeleteMany).toHaveBeenCalledWith({
      where: {
        claimKey: ADMIN_CLAIM_KEY,
        claimedByClerkId: "user_setup_1",
      },
    });
    expect(mocks.updateUserMetadata).not.toHaveBeenCalled();
  });

  it("checkAdminExists is true when AdminClaim marker exists (without Clerk admin)", async () => {
    mocks.adminClaimFindUnique.mockResolvedValue({
      claimedByClerkId: "user_setup_1",
    });
    await expect(checkAdminExists()).resolves.toBe(true);
    expect(mocks.getUserList).not.toHaveBeenCalled();
    expect(mocks.requireAuth.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.adminClaimFindUnique.mock.invocationCallOrder[0]!,
    );
  });

  it("refuses checkAdminExists before the claim marker when sign-in fails", async () => {
    mocks.requireAuth.mockRejectedValue(new Error("sign-in required"));
    mocks.adminClaimFindUnique.mockResolvedValue({
      claimedByClerkId: "user_setup_1",
    });

    await expect(checkAdminExists()).rejects.toThrow(/sign-in required/);
    expect(mocks.adminClaimFindUnique).not.toHaveBeenCalled();
    expect(mocks.getUserList).not.toHaveBeenCalled();
    expect(mocks.requireAuthorized).not.toHaveBeenCalled();
  });

  it("concurrent claimAdminRole: only one of two users updates Clerk metadata", async () => {
    // Shared unique-index semantics for the prisma create mock.
    let claimedBy: string | null = null;
    mocks.adminClaimCreate.mockImplementation(
      async ({
        data,
      }: {
        data: { claimKey: string; claimedByClerkId: string };
      }) => {
        await Promise.resolve();
        if (claimedBy) {
          throw { code: "P2002" };
        }
        await Promise.resolve();
        if (claimedBy) {
          throw { code: "P2002" };
        }
        claimedBy = data.claimedByClerkId;
        return { id: "claim_1" };
      }
    );
    mocks.adminClaimFindUnique.mockImplementation(async () =>
      claimedBy ? { claimedByClerkId: claimedBy } : null
    );

    mocks.auth
      .mockResolvedValueOnce({ userId: "user_a" })
      .mockResolvedValueOnce({ userId: "user_b" });

    // EULA already accepted so both skip create ledger noise.
    mocks.eulaFindFirst.mockResolvedValue({ id: "eula_ok" });

    const results = await Promise.all([
      claimAdminRole({ eulaAccepted: true }),
      claimAdminRole({ eulaAccepted: true }),
    ]);

    const successes = results.filter((r) => r.success);
    const failures = results.filter((r) => !r.success);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(mocks.updateUserMetadata).toHaveBeenCalledTimes(1);
    const updatedUserId = mocks.updateUserMetadata.mock.calls[0][0];
    expect(["user_a", "user_b"]).toContain(updatedUserId);
  });
});
