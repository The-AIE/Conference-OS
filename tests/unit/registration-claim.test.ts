/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  findMany: vi.fn(),
  updateMany: vi.fn(),
  getUser: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
  isClerkConfigured: true,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    registration: {
      findMany: mocks.findMany,
      updateMany: mocks.updateMany,
    },
  },
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({
    users: { getUser: mocks.getUser },
  }),
}));

import { claimImportedRegistrationsForCurrentUser } from "@/lib/registration-claim";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findMany.mockResolvedValue([]);
  mocks.updateMany.mockResolvedValue({ count: 0 });
  mocks.getUser.mockResolvedValue({ id: "user_x", publicMetadata: {} });
});

describe("claimImportedRegistrationsForCurrentUser (#1180 / #1144)", () => {
  it("returns claimed: 0 and does not write when user.email is undefined", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_1",
      email: undefined,
    });

    await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
      claimed: 0,
    });
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("returns claimed: 0 when there is no signed-in user", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);

    await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
      claimed: 0,
    });
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("claims rows owned by an ephemeral imported Clerk user with matching email", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_ada_real",
      email: "Ada@Example.COM",
    });
    mocks.findMany.mockResolvedValue([
      { id: "reg_1", clerkUserId: "user_ephemeral" },
      { id: "reg_2", clerkUserId: "user_ephemeral" },
    ]);
    mocks.getUser.mockResolvedValue({
      id: "user_ephemeral",
      publicMetadata: {
        importedFrom: "eventbrite",
        importedAt: "2026-08-08T00:00:00.000Z",
      },
    });
    mocks.updateMany.mockResolvedValue({ count: 2 });

    await expect(
      claimImportedRegistrationsForCurrentUser({
        clerkUsers: { getUser: mocks.getUser },
      }),
    ).resolves.toEqual({ claimed: 2 });

    expect(mocks.findMany).toHaveBeenCalledWith({
      where: {
        email: { equals: "Ada@Example.COM", mode: "insensitive" },
        OR: [
          { clerkUserId: null },
          { NOT: { clerkUserId: "user_ada_real" } },
        ],
      },
      select: { id: true, clerkUserId: true },
    });
    expect(mocks.getUser).toHaveBeenCalledWith("user_ephemeral");
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["reg_1", "reg_2"] },
        OR: [
          { clerkUserId: null },
          { NOT: { clerkUserId: "user_ada_real" } },
        ],
      },
      data: { clerkUserId: "user_ada_real" },
    });
  });

  it("does not claim rows owned by a non-ephemeral (real) Clerk user", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_ada",
      email: "ada@example.com",
    });
    mocks.findMany.mockResolvedValue([
      { id: "reg_other", clerkUserId: "user_someone_else" },
    ]);
    mocks.getUser.mockResolvedValue({
      id: "user_someone_else",
      publicMetadata: { role: "attendee" },
    });

    await expect(
      claimImportedRegistrationsForCurrentUser({
        clerkUsers: { getUser: mocks.getUser },
      }),
    ).resolves.toEqual({ claimed: 0 });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("still claims legacy null clerkUserId rows by verified email", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_ada",
      email: "ada@example.com",
    });
    mocks.findMany.mockResolvedValue([
      { id: "reg_null", clerkUserId: null },
    ]);
    mocks.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      claimImportedRegistrationsForCurrentUser({
        clerkUsers: { getUser: mocks.getUser },
      }),
    ).resolves.toEqual({ claimed: 1 });

    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["reg_null"] },
        OR: [{ clerkUserId: null }, { NOT: { clerkUserId: "user_ada" } }],
      },
      data: { clerkUserId: "user_ada" },
    });
  });

  it("never accepts a caller-supplied email (function has zero required parameters)", () => {
    // Optional deps object only — no email argument.
    expect(claimImportedRegistrationsForCurrentUser.length).toBeLessThanOrEqual(
      1,
    );
  });

  it("is idempotent: a second call after rows are owned claims zero", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_ada",
      email: "ada@example.com",
    });
    mocks.findMany
      .mockResolvedValueOnce([
        { id: "reg_1", clerkUserId: "user_eph" },
      ])
      .mockResolvedValueOnce([]);
    mocks.getUser.mockResolvedValue({
      id: "user_eph",
      publicMetadata: { importedFrom: "eventbrite" },
    });
    mocks.updateMany.mockResolvedValueOnce({ count: 1 });

    await expect(
      claimImportedRegistrationsForCurrentUser({
        clerkUsers: { getUser: mocks.getUser },
      }),
    ).resolves.toEqual({ claimed: 1 });
    await expect(
      claimImportedRegistrationsForCurrentUser({
        clerkUsers: { getUser: mocks.getUser },
      }),
    ).resolves.toEqual({ claimed: 0 });
    expect(mocks.updateMany).toHaveBeenCalledTimes(1);
  });
});
