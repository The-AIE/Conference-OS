/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationFindFirst: vi.fn(),
  rootConsentFindMany: vi.fn(),
  rootConsentUpdateMany: vi.fn(),
  rootConsentCreate: vi.fn(),
  rootAuditLogCreate: vi.fn(),
  txConsentFindMany: vi.fn(),
  txConsentUpdateMany: vi.fn(),
  txExecuteRaw: vi.fn(),
  transaction: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));
// The real registration resolver (findOwnRegistrationForConsent) runs; only
// the request-bound helpers are stubbed.
vi.mock("@/lib/sponsor-consent-server", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadEventSponsorTierScope: vi.fn(),
  resolveConsentSourceIp: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: { findFirst: mocks.registrationFindFirst },
    attendeeConsent: {
      findMany: mocks.rootConsentFindMany,
      updateMany: mocks.rootConsentUpdateMany,
      create: mocks.rootConsentCreate,
    },
    auditLog: { create: mocks.rootAuditLogCreate },
    $transaction: mocks.transaction,
    // findIdsByEmail's literal email match.
    $queryRaw: mocks.queryRaw,
  },
}));

import {
  grantSponsorDataSharingAction,
  withdrawSponsorDataSharingAction,
} from "../../src/app/(public)/events/[eventSlug]/privacy/actions";

const ACTIVE = {
  id: "consent_1",
  purpose: "sponsor_data_sharing",
  granted: true,
  withdrawnAt: null,
  grantedAt: new Date("2026-11-01T00:00:00Z"),
  createdAt: new Date("2026-11-01T00:00:00Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentUser.mockResolvedValue({ id: "user_ada", email: "ada@example.com" });
  mocks.eventFindUnique.mockResolvedValue({ id: "event_1", name: "Example", slug: "example" });
  mocks.registrationFindFirst.mockResolvedValue({
    id: "reg_1",
    email: "Ada@Example.com",
    clerkUserId: "user_ada",
    firstName: "Ada",
    lastName: "Lovelace",
  });
  // A registration under the signed-in email exists.
  mocks.queryRaw.mockResolvedValue([{ id: "reg_1" }]);
  mocks.rootConsentFindMany.mockResolvedValue([ACTIVE]);
  mocks.txConsentFindMany.mockResolvedValue([{ id: "consent_1" }]);
  mocks.txConsentUpdateMany.mockResolvedValue({ count: 1 });
  mocks.txExecuteRaw.mockResolvedValue(1);
  mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      $executeRaw: mocks.txExecuteRaw,
      attendeeConsent: {
        findMany: mocks.txConsentFindMany,
        updateMany: mocks.txConsentUpdateMany,
      },
    })
  );
});

describe("withdrawSponsorDataSharingAction", () => {
  it("withdraws inside a transaction that first takes the booth-scan consent lock", async () => {
    const result = await withdrawSponsorDataSharingAction("example");

    expect(result).toEqual({ success: true });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    // The per-event key every badge capture for this event shares, taken
    // EXCLUSIVE, with a wait budget that covers scans in flight.
    const keys = mocks.txExecuteRaw.mock.calls.map((call) => call[1]);
    expect(keys).toEqual(["sponsor-consent:event_1"]);
    const sql = (mocks.txExecuteRaw.mock.calls[0][0] as string[]).join("?");
    expect(sql).toMatch(/pg_advisory_xact_lock\(/);
    expect(sql).not.toMatch(/_shared/);
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 10_000, timeout: 20_000 });
    expect(mocks.txConsentUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ["consent_1"] } },
      data: { withdrawnAt: expect.any(Date) },
    });
    // The withdrawal runs on the transaction client, after the locks.
    expect(mocks.rootConsentUpdateMany).not.toHaveBeenCalled();
    const lastLock = Math.max(...mocks.txExecuteRaw.mock.invocationCallOrder);
    expect(mocks.txConsentFindMany.mock.invocationCallOrder[0]).toBeGreaterThan(lastLock);
  });

  it("tells the attendee sharing is still on, without the raw error, when the withdrawal fails", async () => {
    mocks.transaction.mockRejectedValue(new Error("Transaction already closed: internal detail"));

    const result = await withdrawSponsorDataSharingAction("example");

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/still shared/);
    expect(result.error).not.toMatch(/Transaction|internal/);
  });

  it("lets a checked-in attendee withdraw, since a badge scan can still share their details", async () => {
    const result = await withdrawSponsorDataSharingAction("example");

    expect(result).toEqual({ success: true });
    expect(mocks.registrationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["reg_1"] }, status: { in: ["CONFIRMED", "PENDING", "GROUP_RESERVED", "CHECKED_IN"] } },
      })
    );
  });

  it("lets a checked-in attendee grant too, since the booth's 'Not saved' message sends them here", async () => {
    mocks.rootConsentCreate.mockResolvedValue({ id: "consent_2" });
    mocks.rootAuditLogCreate.mockResolvedValue({ id: "audit_1" });

    const result = await grantSponsorDataSharingAction("example");

    expect(result).toEqual({ success: true });
    expect(mocks.registrationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ["reg_1"] }, status: { in: ["CONFIRMED", "PENDING", "GROUP_RESERVED", "CHECKED_IN"] } },
      })
    );
    expect(mocks.rootConsentCreate).toHaveBeenCalledTimes(1);
  });

  it("won't turn sharing on for a registration linked to the account but under someone else's email", async () => {
    // A buyer who registered a colleague: no registration under the buyer's
    // email, one under the colleague's stamped with the buyer's account.
    mocks.queryRaw.mockResolvedValue([]);
    mocks.registrationFindFirst.mockResolvedValue({
      id: "reg_colleague",
      email: "colleague@example.com",
      clerkUserId: "user_ada",
      firstName: "Col",
      lastName: "League",
    });

    const result = await grantSponsorDataSharingAction("example");

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/under the email you signed in with/);
    expect(mocks.registrationFindFirst).not.toHaveBeenCalled();
    expect(mocks.rootConsentCreate).not.toHaveBeenCalled();
  });

  it("records the acting account on a grant, not another account id on the registration", async () => {
    mocks.registrationFindFirst.mockResolvedValue({
      id: "reg_1",
      email: "ada@example.com",
      clerkUserId: "user_buyer",
      firstName: "Ada",
      lastName: "Lovelace",
    });
    mocks.rootConsentCreate.mockResolvedValue({ id: "consent_2" });
    mocks.rootAuditLogCreate.mockResolvedValue({ id: "audit_1" });

    await grantSponsorDataSharingAction("example");

    expect(mocks.rootConsentCreate.mock.calls[0][0].data).toMatchObject({
      attendeeEmail: "ada@example.com",
      clerkUserId: "user_ada",
    });
  });

  it("withdraws for the acting account, so a colleague's withdrawal can't reach the buyer's grant", async () => {
    // The colleague signs in; their registration carries the buyer's id.
    mocks.getCurrentUser.mockResolvedValue({ id: "user_colleague", email: "colleague@example.com" });
    mocks.registrationFindFirst.mockResolvedValue({
      id: "reg_1",
      email: "colleague@example.com",
      clerkUserId: "user_buyer",
      firstName: "Col",
      lastName: "League",
    });

    await withdrawSponsorDataSharingAction("example");

    const where = mocks.txConsentFindMany.mock.calls[0][0].where;
    expect(JSON.stringify(where)).not.toMatch(/user_buyer/);
    expect(JSON.stringify(where)).toMatch(/user_colleague/);
  });

  it("lets someone turn sharing off for a registration linked only to their account", async () => {
    mocks.queryRaw.mockResolvedValue([]);

    const result = await withdrawSponsorDataSharingAction("example");

    expect(result).toEqual({ success: true });
    expect(mocks.registrationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ clerkUserId: "user_ada" }) })
    );
  });
});
