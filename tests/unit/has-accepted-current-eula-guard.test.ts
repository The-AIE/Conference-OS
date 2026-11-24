/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The-AIE/Conference-OS#363 — hasAcceptedCurrentEula uses the first-run setup
 * gate. requireAuth is the straight-line allowlisted call. assertFirstRunOrAdmin
 * is the policy: signed in and no admin yet, otherwise organizer:admin.
 * A refused caller must not read the EULA ledger.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  requireAuth: vi.fn(),
  requireAuthorized: vi.fn(),
  hasAdminClaimMarker: vi.fn(),
  getUserList: vi.fn(),
  eulaFindFirst: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({
    users: { getUserList: mocks.getUserList },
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
    eulaAcceptance: {
      findFirst: mocks.eulaFindFirst,
      create: vi.fn(),
    },
    adminClaim: {
      create: vi.fn(),
      findUnique: vi.fn(),
      deleteMany: vi.fn(),
    },
    auditLog: { create: vi.fn() },
  },
}));

import { hasAcceptedCurrentEula } from "../../src/app/setup/actions";

function firstAwait(source: string, name: string): string {
  const start = source.indexOf(`export async function ${name}`);
  if (start < 0) throw new Error(`missing ${name}`);
  const next = source.indexOf("\nexport ", start + 1);
  const body = source.slice(start, next === -1 ? source.length : next);
  const awaitAt = body.search(/\bawait\b/);
  let depth = 0;
  for (let i = awaitAt; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === "(" || ch === "{" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "}" || ch === "]") depth -= 1;
    else if (ch === ";" && depth === 0) return body.slice(awaitAt, i).trim();
  }
  throw new Error(`no await in ${name}`);
}

describe("hasAcceptedCurrentEula setup gate (#363)", () => {
  const source = readFileSync(
    join(process.cwd(), "src/app/setup/actions.ts"),
    "utf8",
  );

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue("user_setup_1");
    mocks.getUserList.mockResolvedValue({ data: [] });
    mocks.eulaFindFirst.mockResolvedValue({ id: "eula_1" });
  });

  it("starts with requireAuth and then the shared setup gate", () => {
    const start = source.indexOf("export async function hasAcceptedCurrentEula");
    const next = source.indexOf("\nexport ", start + 1);
    const body = source.slice(start, next);
    expect(firstAwait(source, "hasAcceptedCurrentEula")).toBe("await requireAuth()");
    const authAt = body.indexOf("await requireAuth()");
    const gateAt = body.indexOf("await assertFirstRunOrAdmin()");
    const readAt = body.indexOf("hasAcceptedEulaVersion(");
    expect(authAt).toBeGreaterThanOrEqual(0);
    expect(gateAt).toBeGreaterThan(authAt);
    expect(readAt).toBeGreaterThan(gateAt);
    expect(body).not.toContain("requireSiteAdmin(");
  });

  it("refuses an unsigned caller before the admin-claim read and the EULA ledger", async () => {
    mocks.requireAuth.mockRejectedValue(new Error("sign-in required"));

    await expect(hasAcceptedCurrentEula()).rejects.toThrow(/sign-in required/);
    expect(mocks.hasAdminClaimMarker).not.toHaveBeenCalled();
    expect(mocks.requireAuthorized).not.toHaveBeenCalled();
    expect(mocks.eulaFindFirst).not.toHaveBeenCalled();
  });

  it("refuses a signed-in non-admin after setup before the EULA ledger", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_attendee" });
    mocks.hasAdminClaimMarker.mockResolvedValue(true);
    mocks.requireAuthorized.mockRejectedValue(new Error("Unauthorized"));

    await expect(hasAcceptedCurrentEula()).rejects.toThrow(/Unauthorized/);
    expect(mocks.requireAuth.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.hasAdminClaimMarker.mock.invocationCallOrder[0]!,
    );
    expect(mocks.hasAdminClaimMarker.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.requireAuthorized.mock.invocationCallOrder[0]!,
    );
    expect(mocks.requireAuthorized).toHaveBeenCalledWith("organizer:admin");
    expect(mocks.eulaFindFirst).not.toHaveBeenCalled();
  });

  it("allows a signed-in first-run caller and reads the ledger only after the gate", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_setup_1" });
    mocks.hasAdminClaimMarker.mockResolvedValue(false);

    await expect(hasAcceptedCurrentEula()).resolves.toBe(true);
    expect(mocks.requireAuthorized).not.toHaveBeenCalled();
    expect(mocks.requireAuth.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.hasAdminClaimMarker.mock.invocationCallOrder[0]!,
    );
    expect(mocks.hasAdminClaimMarker.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eulaFindFirst.mock.invocationCallOrder[0]!,
    );
    expect(mocks.eulaFindFirst).toHaveBeenCalledWith({
      where: { version: expect.any(String) },
      select: { id: true },
    });
  });

  it("allows an organizer admin after setup and still reads the ledger after the gate", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.hasAdminClaimMarker.mockResolvedValue(true);
    mocks.requireAuthorized.mockResolvedValue("user_admin");

    await expect(hasAcceptedCurrentEula()).resolves.toBe(true);
    expect(mocks.requireAuthorized).toHaveBeenCalledWith("organizer:admin");
    expect(mocks.requireAuthorized.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eulaFindFirst.mock.invocationCallOrder[0]!,
    );
  });
});
