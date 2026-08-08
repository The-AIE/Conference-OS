/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  updateMany: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    registration: {
      updateMany: mocks.updateMany,
    },
  },
}));

import { claimImportedRegistrationsForCurrentUser } from "@/lib/registration-claim";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateMany.mockResolvedValue({ count: 0 });
});

describe("claimImportedRegistrationsForCurrentUser (#1180)", () => {
  it("returns claimed: 0 and does not write when user.email is undefined", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_1",
      email: undefined,
    });

    await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
      claimed: 0,
    });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("returns claimed: 0 when there is no signed-in user", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);

    await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
      claimed: 0,
    });
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("claims unowned rows by case-insensitive verified email from the session", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_ada",
      email: "Ada@Example.COM",
    });
    mocks.updateMany.mockResolvedValue({ count: 2 });

    await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
      claimed: 2,
    });

    expect(mocks.updateMany).toHaveBeenCalledOnce();
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        clerkUserId: null,
        email: { equals: "Ada@Example.COM", mode: "insensitive" },
      },
      data: { clerkUserId: "user_ada" },
    });
  });

  it("never accepts a caller-supplied email (function has zero parameters)", () => {
    expect(claimImportedRegistrationsForCurrentUser.length).toBe(0);
  });

  it("only targets clerkUserId: null (owned rows are out of the filter)", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_ada",
      email: "ada@example.com",
    });
    mocks.updateMany.mockResolvedValue({ count: 1 });

    await claimImportedRegistrationsForCurrentUser();

    const arg = mocks.updateMany.mock.calls[0]?.[0] as {
      where: { clerkUserId: unknown };
    };
    expect(arg.where.clerkUserId).toBeNull();
    expect(arg.where).not.toHaveProperty("registrationSource");
  });

  it("is idempotent: a second call after rows are owned claims zero", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_ada",
      email: "ada@example.com",
    });
    mocks.updateMany
      .mockResolvedValueOnce({ count: 3 })
      .mockResolvedValueOnce({ count: 0 });

    await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
      claimed: 3,
    });
    await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
      claimed: 0,
    });
    expect(mocks.updateMany).toHaveBeenCalledTimes(2);
  });
});
