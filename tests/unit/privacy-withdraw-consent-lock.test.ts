/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePageActor: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationFindFirst: vi.fn(),
  rootConsentFindMany: vi.fn(),
  rootConsentUpdateMany: vi.fn(),
  rootConsentCreate: vi.fn(),
  rootAuditLogCreate: vi.fn(),
  txConsentFindMany: vi.fn(),
  txConsentUpdateMany: vi.fn(),
  txConsentCreate: vi.fn(),
  txExecuteRaw: vi.fn(),
  transaction: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requirePageActor: mocks.requirePageActor }));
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
    registration: {
      findFirst: mocks.registrationFindFirst,
      // No account-match lookup exists any more (#329 r4685401770); a call
      // here would be a regression.
      findMany: vi.fn(() => {
        throw new Error("registration.findMany: the privacy page matches by email only");
      }),
    },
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
  setBadgeScanSharingAction,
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
  mocks.requirePageActor.mockResolvedValue({ id: "user_ada", email: "ada@example.com" });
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
        create: mocks.txConsentCreate,
      },
    })
  );
});

describe("withdrawSponsorDataSharingAction", () => {
  it("withdraws inside a transaction that first takes the booth-scan consent lock", async () => {
    const result = await withdrawSponsorDataSharingAction("example");

    expect(result).toMatchObject({ success: true });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    // The event key SHARED (so it waits for a sponsor export), then this
    // attendee's key EXCLUSIVE (so it waits for their scans in flight).
    const keys = mocks.txExecuteRaw.mock.calls.map((call) => call[1]);
    expect(keys).toEqual(["sponsor-consent:event_1", "sponsor-consent:event_1:ada@example.com"]);
    const sql = mocks.txExecuteRaw.mock.calls.map((call) => (call[0] as string[]).join("?"));
    expect(sql[0]).toMatch(/pg_advisory_xact_lock_shared\(/);
    expect(sql[1]).toMatch(/pg_advisory_xact_lock\(/);
    expect(sql[1]).not.toMatch(/_shared/);
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 10_000, timeout: 45_000 });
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

    expect(result).toMatchObject({ success: true });
    expect(mocks.registrationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ["reg_1"] },
          status: { in: ["CONFIRMED", "PENDING", "GROUP_RESERVED", "CHECKED_IN"] },
          NOT: { groupSeat: { is: { claimedAt: null } } },
        },
      })
    );
  });

  it("lets a checked-in attendee grant too, since the booth's 'Not saved' message sends them here", async () => {
    mocks.txConsentCreate.mockResolvedValue({ id: "consent_2" });
    mocks.rootAuditLogCreate.mockResolvedValue({ id: "audit_1" });

    const result = await grantSponsorDataSharingAction("example");

    expect(result).toMatchObject({ success: true });
    expect(mocks.registrationFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ["reg_1"] },
          status: { in: ["CONFIRMED", "PENDING", "GROUP_RESERVED", "CHECKED_IN"] },
          NOT: { groupSeat: { is: { claimedAt: null } } },
        },
      })
    );
    expect(mocks.txConsentCreate).toHaveBeenCalledTimes(1);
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
    expect(result.error).toMatch(/under an email on your account/);
    expect(mocks.registrationFindFirst).not.toHaveBeenCalled();
    expect(mocks.txConsentCreate).not.toHaveBeenCalled();
  });

  it("won't grant for a registration transferred to someone else after its id matched the signed-in email", async () => {
    // findIdsByEmail matched reg_1 under Ada's address; a transfer committed
    // before the row read, so the row now holds Grace's.
    mocks.registrationFindFirst.mockResolvedValue({
      id: "reg_1",
      email: "grace@example.com",
      clerkUserId: null,
      firstName: "Grace",
      lastName: "Hopper",
    });

    const result = await grantSponsorDataSharingAction("example");

    expect(result.success).toBe(false);
    expect(mocks.txConsentCreate).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("records a grant under this attendee's exclusive consent lock, taken before the insert", async () => {
    // CodeRabbit r4685772593: a registration refusal that finds no grant
    // takes only this attendee's key, so the grant must hold that key until
    // it commits to be ordered against the refusal.
    mocks.txConsentCreate.mockResolvedValue({ id: "consent_2" });

    const result = await grantSponsorDataSharingAction("example");

    expect(result).toMatchObject({ success: true });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.rootConsentCreate).not.toHaveBeenCalled();
    const sql = mocks.txExecuteRaw.mock.calls.map((call) => (call[0] as string[]).join("?"));
    expect(sql).toEqual([expect.stringMatching(/^SELECT pg_advisory_xact_lock\(hashtextextended\(/)]);
    expect(mocks.txExecuteRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.txConsentCreate.mock.invocationCallOrder[0]
    );
  });

  it("returns whether badge scans follow sponsor sharing, read after the grant commits", async () => {
    // CodeRabbit r4689764363: the read used to run inside the grant's
    // transaction, where a failed read could abort it while the action still
    // reported success. It now runs on the root client after the commit.
    mocks.txConsentCreate.mockResolvedValue({ id: "consent_2" });
    mocks.rootConsentFindMany.mockResolvedValue([
      { id: "scan_off", purpose: "sponsor_badge_scan", granted: false, withdrawnAt: null,
        grantedAt: new Date("2026-11-02T00:00:00Z"), createdAt: new Date("2026-11-02T00:00:00Z") },
    ]);

    await expect(grantSponsorDataSharingAction("example")).resolves.toEqual({
      success: true,
      badgeScansFollowSponsorSharing: false,
    });
    const badgeReads = mocks.txConsentFindMany.mock.calls.filter(([args]) =>
      JSON.stringify(args?.where ?? {}).includes("sponsor_badge_scan")
    );
    expect(badgeReads).toEqual([]);
  });

  it("reports a committed withdrawal as success when the badge-scan read after it fails", async () => {
    mocks.rootConsentFindMany
      .mockResolvedValueOnce([ACTIVE]) // the status check before the withdrawal
      .mockRejectedValueOnce(new Error("connection reset")); // the read after the commit

    await expect(withdrawSponsorDataSharingAction("example")).resolves.toEqual({
      success: true,
      badgeScansFollowSponsorSharing: undefined,
    });
    expect(mocks.txConsentUpdateMany).toHaveBeenCalledTimes(1);
  });

  it("records the acting account on a grant, not another account id on the registration", async () => {
    mocks.registrationFindFirst.mockResolvedValue({
      id: "reg_1",
      email: "ada@example.com",
      clerkUserId: "user_buyer",
      firstName: "Ada",
      lastName: "Lovelace",
    });
    mocks.txConsentCreate.mockResolvedValue({ id: "consent_2" });
    mocks.rootAuditLogCreate.mockResolvedValue({ id: "audit_1" });

    await grantSponsorDataSharingAction("example");

    expect(mocks.txConsentCreate.mock.calls[0][0].data).toMatchObject({
      attendeeEmail: "ada@example.com",
      clerkUserId: "user_ada",
    });
  });

  it("skips a newer registration that moved to another email and uses the attendee's older one (r4689764435)", async () => {
    // The email lookup found both rows; the newer one was then transferred.
    mocks.queryRaw.mockResolvedValue([{ id: "reg_new" }, { id: "reg_old" }]);
    mocks.registrationFindFirst
      .mockResolvedValueOnce({ id: "reg_new", email: "grace@example.com", clerkUserId: null, firstName: "Grace", lastName: "Hopper" })
      .mockResolvedValueOnce({ id: "reg_old", email: "Ada@Example.com", clerkUserId: "user_ada", firstName: "Ada", lastName: "Lovelace" });

    await expect(withdrawSponsorDataSharingAction("example")).resolves.toMatchObject({ success: true });

    expect(mocks.registrationFindFirst.mock.calls[1][0].where.id).toEqual({ in: ["reg_old"] });
    const where = mocks.txConsentFindMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([{ attendeeEmail: "ada@example.com" }]);
  });

  it("withdraws by the registration's email only, so a buyer's withdrawal leaves colleagues' grants alone", async () => {
    // Ada bought her colleagues' tickets, so their grants carry her account id.
    await withdrawSponsorDataSharingAction("example");

    const where = mocks.txConsentFindMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([{ attendeeEmail: "ada@example.com" }]);
    expect(JSON.stringify(where)).not.toMatch(/user_ada/);
  });

  it("withdraws only the colleague's own address when they sign in, not the buyer's account", async () => {
    mocks.requirePageActor.mockResolvedValue({ id: "user_colleague", email: "colleague@example.com" });
    mocks.registrationFindFirst.mockResolvedValue({
      id: "reg_1",
      email: "colleague@example.com",
      clerkUserId: "user_buyer",
      firstName: "Col",
      lastName: "League",
    });

    await withdrawSponsorDataSharingAction("example");

    const where = mocks.txConsentFindMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([{ attendeeEmail: "colleague@example.com" }]);
    expect(JSON.stringify(where)).not.toMatch(/user_buyer|user_colleague/);
  });

  it("finds a ticket under a secondary verified email on the account (r4691119003)", async () => {
    // Ada's primary is ada@example.com; she registered as ada@work.example.
    mocks.requirePageActor.mockResolvedValue({
      id: "user_ada",
      email: "ada@example.com",
      verifiedEmails: ["ada@example.com", "ada@work.example"],
    });
    mocks.registrationFindFirst.mockResolvedValue({
      id: "reg_1",
      email: "Ada@Work.example",
      clerkUserId: "user_ada",
      firstName: "Ada",
      lastName: "Lovelace",
    });

    const result = await withdrawSponsorDataSharingAction("example");

    expect(result.success).toBe(true);
    const lookup = mocks.queryRaw.mock.calls[0];
    expect(JSON.stringify(lookup)).toContain("ada@work.example");
    const where = mocks.txConsentFindMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([{ attendeeEmail: "ada@work.example" }]);
  });

  it("still won't use a ticket under an address the account hasn't verified", async () => {
    mocks.requirePageActor.mockResolvedValue({
      id: "user_ada",
      email: "ada@example.com",
      verifiedEmails: ["ada@example.com"],
    });
    // The id came back for ada@example.com, but the row now holds another address.
    mocks.registrationFindFirst.mockResolvedValueOnce({
      id: "reg_1",
      email: "someone-else@example.com",
      clerkUserId: "user_ada",
      firstName: "Some",
      lastName: "One",
    });

    const result = await withdrawSponsorDataSharingAction("example");

    expect(result.success).toBe(false);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("won't withdraw for a registration linked only to the account: a buyer can't act for a colleague", async () => {
    // Owner decision 2026-11-24 (#329 r4685401770): email only, both ways.
    mocks.queryRaw.mockResolvedValue([]);

    const result = await withdrawSponsorDataSharingAction("example");

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/under an email on your account/);
    expect(mocks.registrationFindFirst).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

describe("setBadgeScanSharingAction", () => {
  it("runs the sign-in gate before reading or writing anything", async () => {
    // A real sign-in redirect (Next's digest) still leaves the action.
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), {
      digest: "NEXT_REDIRECT;replace;/sign-in?redirect_url=%2Fevents%2Fexample%2Fprivacy;307;",
    });
    mocks.requirePageActor.mockRejectedValueOnce(redirect);

    await expect(setBadgeScanSharingAction("example", false)).rejects.toBe(redirect);
    expect(mocks.requirePageActor).toHaveBeenCalledWith("/events/example/privacy");
    // One identity resolution, and nothing read or written after a refused
    // gate (#387: never resolve again after requirePageActor).
    expect(mocks.requirePageActor).toHaveBeenCalledTimes(1);
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("returns the still-sharing message when the sign-in check itself fails (r4695590353)", async () => {
    // An identity-provider outage is not a redirect: the attendee is told
    // sharing is still on instead of the action throwing.
    mocks.requirePageActor.mockRejectedValueOnce(new Error("Clerk: 503 Service Unavailable"));

    await expect(setBadgeScanSharingAction("example", false)).resolves.toEqual({
      success: false,
      error: expect.stringMatching(/Badge scans still share your details/),
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("turns badge-scan sharing off under this attendee's lock only, by email only", async () => {
    const result = await setBadgeScanSharingAction("example", false);

    expect(result).toEqual({ success: true });
    // Not the event key: the export never reads this choice, so an opt-out
    // never waits behind one (r4683961234).
    expect(mocks.txExecuteRaw.mock.calls.map((call) => call[1])).toEqual([
      "sponsor-consent:event_1:ada@example.com",
    ]);
    // Exclusive, so the opt-out waits for an in-flight disclosure that holds
    // this key shared (CodeRabbit r4684772493).
    const lockSql = (mocks.txExecuteRaw.mock.calls[0][0] as string[]).join("?");
    expect(lockSql).toMatch(/pg_advisory_xact_lock\(/);
    expect(lockSql).not.toMatch(/_shared/);
    expect(mocks.txConsentCreate).toHaveBeenCalledTimes(1);
    const data = mocks.txConsentCreate.mock.calls[0][0].data;
    expect(data).toMatchObject({
      eventId: "event_1",
      attendeeEmail: "ada@example.com",
      purpose: "sponsor_badge_scan",
      granted: false,
      clerkUserId: "user_ada",
    });
    // Written after both locks.
    expect(mocks.txConsentCreate.mock.invocationCallOrder[0]).toBeGreaterThan(
      Math.max(...mocks.txExecuteRaw.mock.invocationCallOrder)
    );
    expect(mocks.rootConsentCreate).not.toHaveBeenCalled();
  });

  it("won't turn badge scans off for a registration linked only to the account, so a buyer can't decide for a colleague", async () => {
    // Owner decision 2026-11-24 (#329 r4685401770): the account fallback let a
    // buyer of one colleague's ticket turn the colleague's scans off, and hid
    // the attendee's own row when the account carried two.
    mocks.queryRaw.mockResolvedValue([]);
    mocks.registrationFindFirst.mockResolvedValue({
      id: "reg_colleague",
      email: "colleague@example.com",
      clerkUserId: "user_ada",
      firstName: "Col",
      lastName: "League",
    });

    const result = await setBadgeScanSharingAction("example", false);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/under an email on your account/);
    expect(mocks.registrationFindFirst).not.toHaveBeenCalled();
    expect(mocks.txConsentCreate).not.toHaveBeenCalled();
    expect(mocks.rootConsentCreate).not.toHaveBeenCalled();
  });

  it("turns it back on only for the registration under the signed-in email, under this attendee's lock", async () => {
    // Codex r4686000825: an unlocked turn-on could be written while an
    // opt-out waited on the lock and then look newer than that opt-out. Both
    // directions now take the lock, and the row is stamped once it is held.
    vi.useFakeTimers({ toFake: ["Date"] });
    const lockedAt = new Date("2026-11-24T12:00:05Z");
    try {
      vi.setSystemTime(new Date("2026-11-24T12:00:00Z"));
      mocks.txExecuteRaw.mockImplementation(async () => {
        vi.setSystemTime(lockedAt); // the lock is granted five seconds later
        return 1;
      });
      await expect(setBadgeScanSharingAction("example", true)).resolves.toEqual({ success: true });
    } finally {
      vi.useRealTimers();
    }
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.rootConsentCreate).not.toHaveBeenCalled();
    expect(mocks.txExecuteRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.txConsentCreate.mock.invocationCallOrder[0]
    );
    expect(mocks.txConsentCreate.mock.calls[0][0].data).toMatchObject({
      purpose: "sponsor_badge_scan",
      granted: true,
      attendeeEmail: "ada@example.com",
      grantedAt: lockedAt,
      createdAt: lockedAt,
    });

    // Linked only to the account, under another email: refused.
    vi.clearAllMocks();
    mocks.requirePageActor.mockResolvedValue({ id: "user_ada", email: "ada@example.com" });
    mocks.eventFindUnique.mockResolvedValue({ id: "event_1", name: "Example", slug: "example" });
    mocks.queryRaw.mockResolvedValue([]);
    mocks.registrationFindFirst.mockResolvedValue({
      id: "reg_1",
      email: "work@example.com",
      clerkUserId: "user_ada",
      firstName: "Ada",
      lastName: "Lovelace",
    });
    const refused = await setBadgeScanSharingAction("example", true);
    expect(refused.success).toBe(false);
    expect(mocks.rootConsentCreate).not.toHaveBeenCalled();
    expect(mocks.txConsentCreate).not.toHaveBeenCalled();
  });

  it("says sharing is still on when turning it off fails, without the raw error", async () => {
    mocks.transaction.mockRejectedValue(new Error("lock timeout on pg_advisory_xact_lock"));

    const result = await setBadgeScanSharingAction("example", false);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/still share your details/);
    expect(result.error).not.toMatch(/pg_advisory|lock timeout/);
  });
});
