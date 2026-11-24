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
}));

vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));
vi.mock("@/lib/sponsor-consent-server", () => ({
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
        where: expect.objectContaining({
          status: { in: ["CONFIRMED", "PENDING", "GROUP_RESERVED", "CHECKED_IN"] },
        }),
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
        where: expect.objectContaining({
          status: { in: ["CONFIRMED", "PENDING", "GROUP_RESERVED", "CHECKED_IN"] },
        }),
      })
    );
    expect(mocks.rootConsentCreate).toHaveBeenCalledTimes(1);
  });
});
