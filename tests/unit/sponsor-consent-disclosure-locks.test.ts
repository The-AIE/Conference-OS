/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Logger from "@/lib/logger";

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  portalAccess: vi.fn(),
  eventSponsorFindUnique: vi.fn(),
  registrationFindMany: vi.fn(),
  consentFindMany: vi.fn(),
  consentCreate: vi.fn(),
  auditCreate: vi.fn(),
  executeRaw: vi.fn(),
  transaction: vi.fn(),
  verifiedOwners: vi.fn(),
  registrationFindUnique: vi.fn(),
  queryRaw: vi.fn(),
  inngestSend: vi.fn(),
  calls: [] as string[],
}));

const logMocks = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }));
vi.mock("@/lib/logger", async (importOriginal) => ({
  redactEmail: (await importOriginal<typeof Logger>()).redactEmail,
  createLogger: () => logMocks,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/test-mode-server", () => ({ getCurrentUserOrTestIdentity: mocks.currentUser }));
// The sponsor-portal session gate from main (#397); its own behavior is
// tested in sponsor-portal-actions-guard.test.ts.
vi.mock("@/lib/auth", () => ({ requireAuthOrDemoEventSponsor: mocks.portalAccess }));
vi.mock("@/lib/sponsor-report-access", () => ({
  lockSponsorReportAccess: async () => { mocks.calls.push("report permission"); return true; },
}));
vi.mock("@/lib/demo-mode-guard", () => ({ assertNotDemoEvent: vi.fn() }));
vi.mock("@/lib/services/sponsorship", () => ({ sponsorForUser: vi.fn() }));
vi.mock("@/lib/identity/provider", () => ({ findUserIdsWithVerifiedEmail: mocks.verifiedOwners }));
vi.mock("@/inngest/client", () => ({ inngest: { send: mocks.inngestSend } }));

/** One client shape serves as both the root client and the transaction. */
const client = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("@/lib/db", () => ({ prisma: client }));

import { discloseConsenteeAttendeesAction } from "../../src/app/(public)/sponsor/[eventSponsorId]/actions";
import {
  BADGE_SCAN_OPT_OUT_RETRY_EVENT,
  captureSponsorConsentAfterRegistration,
  badgeScanOptOutHolderDigest,
  badgeScanReferenceAtSubmit,
  recordLostBadgeScanOptOut,
  recordLostSponsorGrant,
  sponsorWithdrawalInForce,
} from "../../src/lib/sponsor-consent-server";
import {
  recordSponsorDataSharingConsent,
  withdrawSponsorDataSharingConsent,
} from "../../src/lib/sponsor-consent";

const ACTIVE_GRANT = {
  id: "consent_1",
  purpose: "sponsor_data_sharing",
  attendeeEmail: "ada@example.com",
  granted: true,
  withdrawnAt: null,
  grantedAt: new Date("2026-11-01T00:00:00Z"),
  createdAt: new Date("2026-11-01T00:00:00Z"),
};

const lockSql = () =>
  mocks.executeRaw.mock.calls.map((call) => (call[0] as string[]).join("?"));

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(client, {
    eventSponsor: { findUnique: mocks.eventSponsorFindUnique },
    registration: { findMany: mocks.registrationFindMany, findUnique: mocks.registrationFindUnique },
    $queryRaw: mocks.queryRaw,
    attendeeConsent: { findMany: mocks.consentFindMany, create: mocks.consentCreate },
    auditLog: { create: mocks.auditCreate },
    $executeRaw: mocks.executeRaw,
    $transaction: mocks.transaction,
  });
  mocks.calls.length = 0;
  mocks.currentUser.mockResolvedValue({ id: "user_admin", role: "admin" });
  mocks.portalAccess.mockResolvedValue({ mode: "user", readOnly: false, userId: "user_admin" });
  mocks.eventSponsorFindUnique.mockResolvedValue({
    id: "es_1",
    sponsorId: "sp_1",
    event: { id: "evt_1", slug: "evt" },
  });
  mocks.registrationFindMany.mockImplementation(async () => {
    mocks.calls.push("read registrations");
    return [{ id: "reg_1", firstName: "Ada", lastName: "L", email: "ada@example.com", organization: null, jobTitle: null }];
  });
  mocks.consentFindMany.mockImplementation(async () => {
    mocks.calls.push("read consent");
    return [ACTIVE_GRANT];
  });
  mocks.consentCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    mocks.calls.push("write consent");
    return { id: "consent_2", ...data };
  });
  mocks.auditCreate.mockResolvedValue({ id: "audit_1" });
  // The retry's FOR SHARE re-read of the holder: by default the same row the
  // unlocked read returned last.
  mocks.queryRaw.mockImplementation(async () => {
    mocks.calls.push("read registration");
    const last = mocks.registrationFindUnique.mock.results.at(-1);
    const reg = last ? await last.value : null;
    return reg
      ? [{
          eventId: reg.eventId,
          email: reg.email,
          transferredAt: reg.transferredAt,
          status: reg.status,
          inventoryExpiresAt: reg.inventoryExpiresAt,
          createdAt: reg.createdAt,
        }]
      : [];
  });
  mocks.verifiedOwners.mockResolvedValue([]);
  mocks.inngestSend.mockResolvedValue({ ids: ["evt_job_1"] });
  mocks.executeRaw.mockImplementation(async () => {
    mocks.calls.push("lock");
    return 1;
  });
  mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
    mocks.calls.push("begin");
    return fn(client);
  });
});

describe("sponsor consented-attendee export", () => {
  it("returns no rows, CSV, counts or error details when the disclosure audit fails", async () => {
    const privateFailure = new Error("fixture-private-audit-detail");
    mocks.auditCreate.mockRejectedValueOnce(privateFailure);
    const result = await discloseConsenteeAttendeesAction("es_1");
    expect(mocks.auditCreate).toHaveBeenCalledOnce();
    expect(result).toEqual({ success: false, error: "Could not load consented attendees." });
    expect(logMocks.error).toHaveBeenCalledWith(
      "Sponsor attendee export failed", undefined, { name: "Error", code: "UNKNOWN" },
    );
    expect(logMocks.error.mock.calls.flat()).not.toContain(privateFailure);
  });

  it("takes the event's consent lock exclusive inside a transaction before reading consent", async () => {
    const result = await discloseConsenteeAttendeesAction("es_1");

    expect(result).toMatchObject({ success: true });
    expect(mocks.calls.slice(0, 2)).toEqual(["begin", "lock"]);
    expect(mocks.calls.indexOf("read consent")).toBeGreaterThan(mocks.calls.indexOf("lock"));
    expect(mocks.calls.indexOf("report permission")).toBeGreaterThan(mocks.calls.indexOf("lock"));
    expect(mocks.calls.indexOf("read registrations")).toBeGreaterThan(mocks.calls.indexOf("report permission"));
    expect(mocks.calls.indexOf("read consent")).toBeGreaterThan(mocks.calls.indexOf("report permission"));
    // Exclusive on the event key every withdrawal takes shared; badge scans
    // lock per attendee only, so they never wait for an export.
    expect(lockSql()).toHaveLength(1);
    expect(lockSql()[0]).toMatch(/pg_advisory_xact_lock\(/);
    expect(lockSql()[0]).not.toMatch(/_shared/);
    expect(mocks.executeRaw.mock.calls[0][1]).toBe("sponsor-consent:evt_1");
  });
});

describe("consent recorded at registration", () => {
  const capture = (granted: boolean) =>
    captureSponsorConsentAfterRegistration({
      eventId: "evt_1",
      eventName: "Example",
      attendeeEmail: "ada@example.com",
      clerkUserId: "user_ada",
      sponsorDataSharingConsent: granted,
      submittedAt: new Date(),
      sourceIp: null,
    });

  it("takes the withdrawal locks when an unchecked box turns an active grant off", async () => {
    await capture(false);

    // The read decides the locks: an active grant needs the event key too.
    expect(mocks.calls).toEqual(["read consent", "begin", "lock", "lock", "read consent", "write consent"]);
    // The event key shared, then this attendee's key exclusive.
    expect(mocks.executeRaw.mock.calls.map((call) => call[1])).toEqual([
      "sponsor-consent:evt_1",
      "sponsor-consent:evt_1:ada@example.com",
    ]);
    expect(lockSql()[0]).toMatch(/pg_advisory_xact_lock_shared\(/);
    expect(lockSql()[1]).toMatch(/pg_advisory_xact_lock\(/);
    expect(lockSql()[1]).not.toMatch(/_shared/);
  });

  it("takes only this attendee's key for a first refusal, so it never waits behind an export", async () => {
    // With no badge-scan choice a first refusal turns badge scans off
    // (CodeRabbit r4683800271), so it takes the attendee's key, which scans
    // hold shared. It changes nothing the export reads, so it doesn't take
    // the event key an export holds exclusive for up to 30s (r4685400014).
    mocks.consentFindMany.mockImplementation(async () => {
      mocks.calls.push("read consent");
      return [];
    });

    await capture(false);

    expect(mocks.calls).toEqual(["read consent", "begin", "lock", "read consent", "read consent", "write consent"]);
    expect(mocks.executeRaw.mock.calls.map((call) => call[1])).toEqual(["sponsor-consent:evt_1:ada@example.com"]);
    expect(lockSql()[0]).toMatch(/pg_advisory_xact_lock\(/);
    expect(lockSql()[0]).not.toMatch(/_shared/);
  });

  it("redoes a first refusal under both keys when a grant lands before its lock", async () => {
    // Read before the lock: no grant. Inside the attendee-only lock: a grant
    // has landed, so this refusal now ends it and must take the event key.
    let reads = 0;
    mocks.consentFindMany.mockImplementation(async () => {
      mocks.calls.push("read consent");
      return reads++ === 0 ? [] : [ACTIVE_GRANT];
    });

    await capture(false);

    expect(mocks.calls).toEqual([
      "read consent", "begin", "lock", "read consent",
      "begin", "lock", "lock", "read consent", "write consent",
    ]);
    expect(mocks.executeRaw.mock.calls.map((call) => call[1])).toEqual([
      "sponsor-consent:evt_1:ada@example.com",
      "sponsor-consent:evt_1",
      "sponsor-consent:evt_1:ada@example.com",
    ]);
    expect(sponsorRows()).toEqual([expect.objectContaining({ granted: false })]);
  });

  it("records a grant under this attendee's exclusive lock, after re-reading consent inside it", async () => {
    // Behavior changed in review (CodeRabbit r4684772451): the grant used to
    // skip the lock. It now checks for an earlier withdrawal and writes in one
    // locked transaction, so a withdrawal landing in between is seen.
    await capture(true);

    expect(mocks.calls).toEqual(["read consent", "begin", "lock", "read consent", "read consent", "write consent"]);
    expect(mocks.executeRaw.mock.calls.map((call) => call[1])).toEqual(["sponsor-consent:evt_1:ada@example.com"]);
    expect(lockSql()[0]).toMatch(/pg_advisory_xact_lock\(/);
    expect(lockSql()[0]).not.toMatch(/_shared/);
    expect(mocks.consentCreate).toHaveBeenCalledTimes(1);
  });

  const refusal = { ...ACTIVE_GRANT, id: "consent_refused", granted: false };
  const withdrawal = { ...ACTIVE_GRANT, id: "consent_withdrawn", withdrawnAt: new Date("2026-11-02T00:00:00Z") };
  const sponsorRows = () =>
    mocks.consentCreate.mock.calls
      .map((call) => call[0].data)
      .filter((data: Record<string, unknown>) => data.purpose === "sponsor_data_sharing");

  it("records no grant over an earlier withdrawal when the registration has no matched sign-in", async () => {
    // CodeRabbit r4684772451: the form's email is unverified, so a new
    // registration can't undo a deliberate withdrawal.
    mocks.consentFindMany.mockResolvedValue([withdrawal]);
    mocks.verifiedOwners.mockResolvedValue(["user_someone_else"]);

    await capture(true);

    expect(mocks.verifiedOwners).toHaveBeenCalledWith("ada@example.com");
    expect(sponsorRows()).toEqual([]);
  });

  it("records no grant over an earlier withdrawal, and none when the registration has no account", async () => {
    mocks.consentFindMany.mockResolvedValue([withdrawal]);

    await captureSponsorConsentAfterRegistration({
      eventId: "evt_1",
      eventName: "Example",
      attendeeEmail: "ada@example.com",
      clerkUserId: null,
      sponsorDataSharingConsent: true,
      submittedAt: new Date(),
      sourceIp: null,
    });

    expect(mocks.verifiedOwners).not.toHaveBeenCalled();
    expect(sponsorRows()).toEqual([]);
  });

  it("records a grant over an earlier refusal from an unchecked box, with no sign-in check", async () => {
    // r4685400853: a guest abandons a checkout with the box unchecked (a
    // refusal row), then registers again and checks it. That refusal was
    // never a choice to stop sharing, so it doesn't block the grant.
    mocks.consentFindMany.mockResolvedValue([refusal]);

    await capture(true);

    expect(mocks.verifiedOwners).not.toHaveBeenCalled();
    expect(sponsorRows()).toEqual([expect.objectContaining({ granted: true })]);
  });

  it("keeps a withdrawal in force through a later unchecked box, so an unverified grant still isn't recorded", async () => {
    // CodeRabbit r4685772583: withdraw on the privacy page, register again
    // with the box unchecked (a refusal, now the latest row), then register
    // with it checked and no matched sign-in. The withdrawal still stands.
    const laterRefusal = { ...refusal, id: "consent_refused_later", createdAt: new Date("2026-11-03T00:00:00Z") };
    mocks.consentFindMany.mockResolvedValue([laterRefusal, withdrawal]);
    mocks.verifiedOwners.mockResolvedValue(["user_someone_else"]);

    await capture(true);

    expect(mocks.verifiedOwners).toHaveBeenCalledWith("ada@example.com");
    expect(sponsorRows()).toEqual([]);
  });

  it("lets a privacy-page re-grant lift the withdrawal, even with a refusal after it", async () => {
    const regrant = {
      ...ACTIVE_GRANT,
      id: "consent_regrant",
      grantedAt: new Date("2026-11-03T00:00:00Z"),
      createdAt: new Date("2026-11-03T00:00:00Z"),
    };
    const laterRefusal = { ...refusal, id: "consent_refused_later", createdAt: new Date("2026-11-04T00:00:00Z") };
    mocks.consentFindMany.mockResolvedValue([laterRefusal, regrant, withdrawal]);

    await capture(true);

    expect(mocks.verifiedOwners).not.toHaveBeenCalled();
    expect(sponsorRows()).toEqual([expect.objectContaining({ granted: true })]);
  });

  it("records the grant over an earlier withdrawal when the account has verified this email", async () => {
    mocks.consentFindMany.mockResolvedValue([withdrawal]);
    mocks.verifiedOwners.mockResolvedValue(["user_ada"]);

    await capture(true);

    expect(sponsorRows()).toEqual([expect.objectContaining({ granted: true })]);
  });

  it("treats a failed sign-in check as unmatched and records no grant over a withdrawal", async () => {
    mocks.consentFindMany.mockResolvedValue([withdrawal]);
    mocks.verifiedOwners.mockRejectedValue(new Error("clerk 503"));

    await capture(true);

    expect(sponsorRows()).toEqual([]);
  });

  it("sees a withdrawal that commits before the lock is granted, and records no grant", async () => {
    // Read before the lock: no withdrawal, so no sign-in check. Inside the
    // lock: the withdrawal has landed. It counts as unmatched.
    mocks.consentFindMany.mockResolvedValueOnce([]).mockResolvedValue([withdrawal]);

    await capture(true);

    expect(mocks.verifiedOwners).not.toHaveBeenCalled();
    expect(sponsorRows()).toEqual([]);
  });

  it("retries a failed locked refusal whole, and never writes it without the lock", async () => {
    // Behavior changed in review (CodeRabbit r4683800296): an unlocked write
    // could commit while a scan that read sharing as on is still disclosing.
    mocks.transaction.mockRejectedValue(new Error("Transaction already closed"));

    await capture(false);

    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(mocks.consentCreate).not.toHaveBeenCalled();
  });

  it("records the refusal under the lock when the retry succeeds", async () => {
    const run = mocks.transaction.getMockImplementation()!;
    mocks.transaction.mockRejectedValueOnce(new Error("Transaction already closed")).mockImplementation(run);

    await capture(false);

    expect(mocks.calls).toEqual(["read consent", "begin", "lock", "lock", "read consent", "write consent"]);
  });

  const captureWithScanChoice = (
    badgeScanOptOut: boolean | undefined,
    registrationId?: string,
    choicesBefore?: { badgeScan: Date | null; sponsorSharing: Date | null }
  ) =>
    captureSponsorConsentAfterRegistration({
      eventId: "evt_1",
      eventName: "Example",
      attendeeEmail: "Ada@Example.com",
      clerkUserId: "user_ada",
      sponsorDataSharingConsent: true,
      badgeScanOptOut,
      registrationId,
      submittedAt: new Date(),
      choicesBefore,
      sourceIp: null,
    });
  const scanRows = () =>
    mocks.consentCreate.mock.calls
      .map((call) => call[0].data)
      .filter((data: Record<string, unknown>) => data.purpose === "sponsor_badge_scan");

  it("records a badge-scan opt-out at registration under this attendee's lock only, with the disclosure as evidence", async () => {
    await captureWithScanChoice(true);

    // The export never reads this choice, so the event key isn't taken and
    // an opt-out never waits behind an export (r4683961234).
    // With no reference read at submit nothing can supersede the opt-out, so
    // under the lock: the latest stamp for the new row's stamp, and the write.
    expect(mocks.calls.slice(0, 4)).toEqual(["begin", "lock", "read consent", "write consent"]);
    // The opt-out, then the sponsor grant beside it: each under this
    // attendee's key only.
    expect(new Set(mocks.executeRaw.mock.calls.map((call) => call[1]))).toEqual(new Set(["sponsor-consent:evt_1:ada@example.com"]));
    expect(lockSql()[0]).toMatch(/pg_advisory_xact_lock\(/);
    expect(lockSql()[0]).not.toMatch(/_shared/);
    expect(scanRows()).toEqual([
      expect.objectContaining({
        attendeeEmail: "ada@example.com",
        granted: false,
        consentVersion: "2026-11-24.1",
        consentText: expect.stringMatching(/^When you let a sponsor scan your badge at Example, that sponsor receives your name, email, organization, and job title\./),
      }),
    ]);
  });

  it("checks the badge-scan state and records sharing left on in one locked transaction", async () => {
    // Behavior changed in review (Codex r4684676856, CodeRabbit r4684772466):
    // the check and the "share" row used to run without the lock, so an
    // opt-out committing between them was buried under a newer "share".
    await captureWithScanChoice(false);

    // Before the lock, only the registration lookup that decides whether a
    // sign-in check is needed (r4691118447); the badge-scan state is read
    // inside the lock, and so is the holder check, which a sponsor-sharing
    // grant gets too.
    const begin = mocks.calls.indexOf("begin");
    expect(mocks.calls.slice(0, begin)).toEqual(["read registration"]);
    expect(mocks.calls.slice(begin, begin + 6)).toEqual([
      "begin", "lock", "read consent", "read registration", "read consent", "write consent",
    ]);
    expect(mocks.executeRaw.mock.calls[0][1]).toBe("sponsor-consent:evt_1:ada@example.com");
    expect(lockSql()[0]).not.toMatch(/_shared/);
    expect(scanRows()).toEqual([expect.objectContaining({ granted: true })]);
  });

  it("records no \"share\" when an opt-out has committed by the time the lock is held", async () => {
    // The only read of the badge-scan state is inside the lock, so an opt-out
    // that committed while this waited is what decides.
    mocks.consentFindMany.mockImplementation(async () => {
      mocks.calls.push("read consent");
      return mocks.calls.includes("lock")
        ? [ACTIVE_GRANT, { ...ACTIVE_GRANT, id: "consent_scan", purpose: "sponsor_badge_scan", granted: false }]
        : [ACTIVE_GRANT];
    });

    await captureWithScanChoice(false);

    expect(scanRows()).toEqual([]);
  });

  it("records no badge-scan choice from a form that didn't show the disclosure", async () => {
    await captureWithScanChoice(undefined);

    expect(scanRows()).toEqual([]);
    // Sponsor-sharing consent is still recorded.
    expect(mocks.consentCreate).toHaveBeenCalledTimes(1);
  });

  it("records no sponsor grant beside a badge-scan opt-out that was lost", async () => {
    // The opt-out failed twice under the lock. A grant alone would leave badge
    // scans sharing, so neither is recorded (CodeRabbit r4683800289).
    mocks.transaction.mockRejectedValue(new Error("Transaction already closed"));

    await captureWithScanChoice(true);

    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(mocks.consentCreate).not.toHaveBeenCalled();
  });

  it("reports a lost opt-out under a stable code when an earlier \"share\" would otherwise stand silently", async () => {
    // CodeRabbit r4683800289: the attendee chose "share" earlier, then
    // "Don't share" now, and both locked attempts failed. Nothing can be
    // recorded, so the earlier "share" still decides scans: the loss must be
    // visible to operations, with the event and a redacted address only.
    mocks.consentFindMany.mockResolvedValue([
      { ...ACTIVE_GRANT, id: "consent_scan_on", purpose: "sponsor_badge_scan", granted: true },
    ]);
    mocks.transaction.mockRejectedValue(new Error("Transaction already closed"));

    await captureWithScanChoice(true);

    expect(mocks.consentCreate).not.toHaveBeenCalled();
    const lost = logMocks.error.mock.calls.find(([message]) => String(message).startsWith("BADGE_SCAN_OPT_OUT_LOST"));
    // The error's name only: never the error object, whose message can carry
    // query details.
    expect(lost).toHaveLength(2);
    expect(lost?.[1]).toMatchObject({ code: "BADGE_SCAN_OPT_OUT_LOST", eventId: "evt_1", errorName: "Error" });
    expect(lost?.[1]).toHaveProperty("registrationId");
    expect(JSON.stringify(lost?.[1])).not.toContain("ada@example.com");
    expect(JSON.stringify(lost?.[1])).not.toContain("Transaction already closed");
  });

  it("never records sharing on at registration over an earlier opt-out", async () => {
    // The form's email is unverified; an earlier opt-out stands until a
    // matched sign-in turns sharing back on (r4683957118).
    mocks.consentFindMany.mockResolvedValue([
      { ...ACTIVE_GRANT, id: "consent_scan", purpose: "sponsor_badge_scan", granted: false },
    ]);

    await captureWithScanChoice(false);

    expect(scanRows()).toEqual([]);
  });

  it("never records sharing on at registration over an earlier sponsor-sharing refusal", async () => {
    mocks.consentFindMany.mockResolvedValue([{ ...ACTIVE_GRANT, granted: false }]);

    await captureWithScanChoice(false);

    expect(scanRows()).toEqual([]);
  });

  it("records \"share\" for a first registration with no consent rows yet, so the form's disclosure counts", async () => {
    // With no rows a holder is off (never shown the disclosure); the form
    // that showed it records the attendee's "share" (owner decision 2026-11-24).
    mocks.consentFindMany.mockResolvedValue([]);

    await captureWithScanChoice(false);

    expect(scanRows()).toEqual([expect.objectContaining({ granted: true, attendeeEmail: "ada@example.com" })]);
  });

  describe("a holder this form never reached (r4691118447)", () => {
    const withOtherHolder = (count = 1) => {
      // findIdsByEmail finds another registration here under Ada's email (an
      // unpaid seat, a transfer or an import), still one she can manage.
      mocks.queryRaw.mockResolvedValue([{ id: "reg_other" }]);
      (client as unknown as { registration: Record<string, unknown> }).registration.count = vi.fn().mockResolvedValue(count);
      mocks.consentFindMany.mockResolvedValue([]);
    };

    it("records no \"share\" for them from an unverified form", async () => {
      withOtherHolder();

      await captureWithScanChoice(false, "reg_1");

      expect(scanRows()).toEqual([]);
    });

    it("records it when the registrant's sign-in has verified that email", async () => {
      withOtherHolder();
      mocks.verifiedOwners.mockResolvedValue(["user_ada"]);

      await captureWithScanChoice(false, "reg_1");

      expect(scanRows()).toEqual([expect.objectContaining({ granted: true })]);
    });

    it("still records it when the only registration under the email is this one", async () => {
      withOtherHolder(0);

      await captureWithScanChoice(false, "reg_1");

      expect(scanRows()).toEqual([expect.objectContaining({ granted: true })]);
    });

    it("doesn't count an unclaimed group seat as another holder", async () => {
      withOtherHolder();

      await captureWithScanChoice(false, "reg_1");

      const count = (client as unknown as { registration: { count: ReturnType<typeof vi.fn> } }).registration.count;
      expect(count).toHaveBeenCalled();
      for (const [args] of count.mock.calls) {
        expect(args.where).toMatchObject({
          id: { in: ["reg_other"] },
          NOT: { groupSeat: { is: { claimedAt: null } } },
        });
      }
    });

    it("doesn't turn another holder's sponsor-sharing grant into a badge-scan choice from an unverified form", async () => {
      // The grant on record under this email is the other holder's. Without a
      // matched sign-in, this form's default "share" must not become an
      // explicit badge-scan choice that outlives a later refusal of that grant.
      withOtherHolder();
      mocks.consentFindMany.mockResolvedValue([ACTIVE_GRANT]);

      await captureWithScanChoice(false, "reg_1");

      expect(scanRows()).toEqual([]);
      expect(
        logMocks.warn.mock.calls.some(([message]) => String(message).startsWith('Badge-scan "share" not recorded'))
      ).toBe(true);
    });

    it("records the \"share\" over a sponsor-sharing grant when the sign-in has verified the email", async () => {
      withOtherHolder();
      mocks.consentFindMany.mockResolvedValue([ACTIVE_GRANT]);
      mocks.verifiedOwners.mockResolvedValue(["user_ada"]);

      await captureWithScanChoice(false, "reg_1");

      expect(scanRows()).toEqual([expect.objectContaining({ granted: true })]);
    });
  });

  it("bounds an attendee-key opt-out by the registration limits, not the export's (r4691120033)", async () => {
    await captureWithScanChoice(true, "reg_1");

    // The opt-out takes only the attendee key, which the sponsor export
    // never holds, so it doesn't wait out the export's 30s.
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 10_000, timeout: 15_000 });
    expect(mocks.transaction).not.toHaveBeenCalledWith(expect.any(Function), { maxWait: 10_000, timeout: 45_000 });
  });

  it("queues a durable retry for a lost opt-out, carrying ids and a time but no email", async () => {
    // Owner decision 2026-11-24 (#329 r4683800289): retry until it saves.
    mocks.transaction.mockRejectedValue(new Error("Transaction already closed"));

    await captureWithScanChoice(true, "reg_1");

    expect(mocks.inngestSend).toHaveBeenCalledTimes(1);
    const sent = mocks.inngestSend.mock.calls[0][0];
    expect(sent).toMatchObject({
      name: BADGE_SCAN_OPT_OUT_RETRY_EVENT,
      data: { registrationId: "reg_1", eventId: "evt_1", requestedAt: expect.any(String) },
    });
    expect(Number.isNaN(Date.parse(sent.data.requestedAt))).toBe(false);
    expect(JSON.stringify(sent)).not.toMatch(/ada@example\.com/i);
    const queued = logMocks.warn.mock.calls.find(([message]) => String(message).startsWith("BADGE_SCAN_OPT_OUT_RETRY_QUEUED"));
    expect(queued?.[1]).toMatchObject({ code: "BADGE_SCAN_OPT_OUT_RETRY_QUEUED", registrationId: "reg_1" });
    expect(logMocks.error.mock.calls.some(([message]) => String(message).startsWith("BADGE_SCAN_OPT_OUT_LOST"))).toBe(false);
  });

  it("dates the retry from the form submit, so a choice or transfer made after it stands", async () => {
    // Codex r4689090067 / CodeRabbit r4689064907, r4689212152: requestedAt
    // was taken after both locked attempts failed, so a privacy-page turn-on
    // saved during the wait looked older than the opt-out and was overridden.
    // It now comes from submittedAt, which the registration actions take
    // before the registration commits.
    // CodeRabbit r4689764464: the submit and the start of capture are
    // separate moments here, so the test fails if capture dates the retry
    // from its own start instead of from submittedAt.
    const submitted = new Date("2026-11-24T18:00:00.000Z");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // The registration commits and capture starts 3 seconds after the submit.
      vi.setSystemTime(new Date(submitted.getTime() + 3_000));
      mocks.transaction.mockImplementation(async () => {
        // Each locked attempt waits 10 seconds, then fails.
        vi.setSystemTime(new Date(Date.now() + 10_000));
        throw new Error("Transaction already closed");
      });

      await captureSponsorConsentAfterRegistration({
        eventId: "evt_1",
        eventName: "Example",
        attendeeEmail: "Ada@Example.com",
        clerkUserId: "user_ada",
        sponsorDataSharingConsent: true,
        badgeScanOptOut: true,
        registrationId: "reg_1",
        submittedAt: submitted,
        // No badge-scan or sponsor-sharing rows when the form was submitted.
        choicesBefore: { badgeScan: null, sponsorSharing: null },
        sourceIp: null,
      });

      expect(mocks.transaction).toHaveBeenCalledTimes(2);
      expect(mocks.inngestSend.mock.calls[0][0].data.requestedAt).toBe(submitted.toISOString());
    } finally {
      vi.useRealTimers();
    }

    const job = mocks.inngestSend.mock.calls[0][0].data;
    // After the submit but before capture started.
    const duringWait = new Date("2026-11-24T18:00:01.000Z");
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(client));
    mocks.registrationFindUnique.mockResolvedValue({
      eventId: "evt_1",
      email: "ada@example.com",
      clerkUserId: "user_ada",
      transferredAt: null,
      event: { name: "Example" },
    });
    // A turn-on saved on the privacy page between the submit and capture.
    mocks.consentFindMany.mockResolvedValue([
      { ...ACTIVE_GRANT, id: "scan_on", purpose: "sponsor_badge_scan", granted: true, grantedAt: duringWait, createdAt: duringWait },
    ]);
    mocks.consentCreate.mockClear();
    await expect(recordLostBadgeScanOptOut(job)).resolves.toBe("superseded");
    expect(mocks.consentCreate).not.toHaveBeenCalled();

    // A transfer committed between the submit and capture: the new holder never chose.
    mocks.registrationFindUnique.mockResolvedValue({
      eventId: "evt_1",
      email: "grace@example.com",
      clerkUserId: null,
      transferredAt: duringWait,
      event: { name: "Example" },
    });
    await expect(recordLostBadgeScanOptOut(job)).resolves.toBe("holder-changed");
    expect(mocks.consentCreate).not.toHaveBeenCalled();
  });

  it("queues the holder's email digest and the grant beside a lost opt-out, recording neither now (r4691120633, r4691119680)", async () => {
    mocks.transaction.mockRejectedValue(new Error("Transaction already closed"));

    // The sponsor-sharing reference read at the submit, before any write was
    // tried (r4695585866, Codex r4696104292).
    const sponsorSharing = new Date("2026-11-01T00:00:00.000Z");
    await captureWithScanChoice(true, "reg_1", { badgeScan: null, sponsorSharing });

    const job = mocks.inngestSend.mock.calls[0][0].data;
    expect(job.holderDigest).toBe(badgeScanOptOutHolderDigest("reg_1", "ada@example.com"));
    expect(job.holderDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(job.choicesBefore).toBeNull();
    expect(job.grantSponsorSharing).toEqual({ sponsorTierIds: "all", sharingBefore: sponsorSharing.toISOString() });
    // Nothing is read for it after the failed writes: a refusal another
    // registration recorded meanwhile can't become part of the reference.
    expect(
      mocks.consentFindMany.mock.calls.some(
        ([args]) => (args as { where?: { purpose?: unknown } }).where?.purpose === "sponsor_data_sharing"
      )
    ).toBe(false);
    // The grant waits for the opt-out: nothing sponsor-sharing is written now.
    expect(
      mocks.consentCreate.mock.calls.map((call) => call[0].data).filter((data) => data.purpose === "sponsor_data_sharing")
    ).toEqual([]);
    expect(logMocks.warn.mock.calls.some(([message]) => String(message).includes("grant deferred"))).toBe(true);
  });

  it("alerts BADGE_SCAN_OPT_OUT_LOST when the retry can't be queued", async () => {
    mocks.transaction.mockRejectedValue(new Error("Transaction already closed"));
    mocks.inngestSend.mockRejectedValue(new Error("Inngest event key missing"));

    await captureWithScanChoice(true, "reg_1");

    const lost = logMocks.error.mock.calls.find(([message]) => String(message).startsWith("BADGE_SCAN_OPT_OUT_LOST"));
    expect(lost).toHaveLength(2);
    expect(lost?.[1]).toMatchObject({
      code: "BADGE_SCAN_OPT_OUT_LOST",
      eventId: "evt_1",
      registrationId: "reg_1",
      errorName: "Error",
    });
  });
});

describe("recordLostBadgeScanOptOut (the durable retry)", () => {
  const REQUESTED = "2026-11-24T18:00:00.000Z";
  // No badge-scan rows at the submit unless a test says otherwise.
  const job = { registrationId: "reg_1", eventId: "evt_1", requestedAt: REQUESTED, choicesBefore: null as string | null };
  const registration = (overrides: Record<string, unknown> = {}) => ({
    eventId: "evt_1",
    email: "Ada@Example.com",
    clerkUserId: "user_ada",
    transferredAt: null,
    status: "CONFIRMED",
    inventoryExpiresAt: null,
    createdAt: new Date("2026-11-24T17:59:00Z"),
    event: { name: "Example" },
    ...overrides,
  });
  const scanChoice = (granted: boolean, iso: string) => ({
    ...ACTIVE_GRANT,
    id: `scan_${iso}`,
    purpose: "sponsor_badge_scan",
    granted,
    grantedAt: new Date(iso),
    createdAt: new Date(iso),
  });
  const scanRows = () =>
    mocks.consentCreate.mock.calls
      .map((call) => call[0].data)
      .filter((data: Record<string, unknown>) => data.purpose === "sponsor_badge_scan");

  it("records \"Don't share\" under this attendee's exclusive lock, over an earlier \"share\"", async () => {
    mocks.registrationFindUnique.mockResolvedValue(registration());
    mocks.consentFindMany.mockImplementation(async () => {
      mocks.calls.push("read consent");
      return [scanChoice(true, "2026-11-20T00:00:00Z")];
    });

    // The earlier "share" was there at the submit: it's the reference.
    await expect(recordLostBadgeScanOptOut({ ...job, choicesBefore: "2026-11-20T00:00:00.000Z" })).resolves.toBe("recorded");

    // The lock, then the holder FOR SHARE (as a scan does), then the rows.
    expect(mocks.calls.slice(0, 6)).toEqual(["begin", "lock", "read registration", "read consent", "read consent", "write consent"]);
    expect((mocks.queryRaw.mock.calls[0][0] as string[]).join("?")).toMatch(/FROM "Registration" WHERE "id" = \? FOR SHARE/);
    expect(mocks.executeRaw.mock.calls[0][1]).toBe("sponsor-consent:evt_1:ada@example.com");
    expect(lockSql()[0]).not.toMatch(/_shared/);
    expect(scanRows()).toEqual([
      expect.objectContaining({ attendeeEmail: "ada@example.com", granted: false, clerkUserId: "user_ada" }),
    ]);
  });

  it("leaves a badge-scan choice made after the opt-out alone", async () => {
    // The attendee turned sharing back on from the privacy page after
    // registering; that later choice stands.
    mocks.registrationFindUnique.mockResolvedValue(registration());
    mocks.consentFindMany.mockResolvedValue([scanChoice(true, "2026-11-24T19:00:00Z")]);

    await expect(recordLostBadgeScanOptOut(job)).resolves.toBe("superseded");

    expect(mocks.consentCreate).not.toHaveBeenCalled();
  });

  it("records nothing once the badge has a new holder", async () => {
    mocks.registrationFindUnique.mockResolvedValue(registration({ transferredAt: new Date("2026-11-24T20:00:00Z") }));

    await expect(recordLostBadgeScanOptOut(job)).resolves.toBe("holder-changed");

    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.consentCreate).not.toHaveBeenCalled();
  });

  it("records nothing for a registration that no longer exists or moved events", async () => {
    mocks.registrationFindUnique.mockResolvedValueOnce(null);
    await expect(recordLostBadgeScanOptOut(job)).resolves.toBe("registration-gone");

    mocks.registrationFindUnique.mockResolvedValueOnce(registration({ eventId: "evt_other" }));
    await expect(recordLostBadgeScanOptOut(job)).resolves.toBe("registration-gone");

    expect(mocks.consentCreate).not.toHaveBeenCalled();
  });

  it("throws when the locked write fails, so the job retries it", async () => {
    mocks.registrationFindUnique.mockResolvedValue(registration());
    mocks.transaction.mockRejectedValue(new Error("Transaction already closed"));

    await expect(recordLostBadgeScanOptOut(job)).rejects.toThrow("Transaction already closed");
    expect(mocks.consentCreate).not.toHaveBeenCalled();
  });

});

describe("ordering and later choices (CodeRabbit review 6051129517)", () => {
  const scan = (granted: boolean, iso: string, via?: string) => ({
    ...ACTIVE_GRANT,
    id: `scan_${granted}_${iso}`,
    purpose: "sponsor_badge_scan",
    granted,
    grantedAt: new Date(iso),
    createdAt: new Date(iso),
    scope: via ? { purpose: "sponsor_badge_scan", collectedVia: via } : null,
  });
  const scanWrites = () =>
    mocks.consentCreate.mock.calls
      .map((call) => call[0].data)
      .filter((data: Record<string, unknown>) => data.purpose === "sponsor_badge_scan");
  // The badge-scan half of the submit reference; this suite's attendee has
  // no sponsor-sharing rows that matter to the opt-out.
  const capture = (submittedAt: Date, badgeScanBefore?: Date | null) =>
    captureSponsorConsentAfterRegistration({
      eventId: "evt_1",
      eventName: "Example",
      attendeeEmail: "ada@example.com",
      clerkUserId: "user_ada",
      sponsorDataSharingConsent: false,
      badgeScanOptOut: true,
      registrationId: "reg_1",
      submittedAt,
      choicesBefore: badgeScanBefore === undefined ? undefined : { badgeScan: badgeScanBefore, sponsorSharing: null },
      sourceIp: null,
    });

  it("doesn't record the form's sponsor-sharing grant over a refusal saved after the submit (r4697804096)", async () => {
    // Ada ticked "share" with badge scans off. A refusal from another form
    // lands after the submit reference was read, before capture's grant.
    const reference = new Date("2026-11-24T18:00:00.000Z");
    const refusal = (at: Date) => ({
      ...ACTIVE_GRANT,
      id: `sharing_${at.getTime()}`,
      purpose: "sponsor_data_sharing",
      granted: false,
      grantedAt: null,
      createdAt: at,
      withdrawnAt: null,
      scope: null,
    });
    const sharingGrants = () =>
      mocks.consentCreate.mock.calls
        .map((call) => call[0].data)
        .filter((data: Record<string, unknown>) => data.purpose === "sponsor_data_sharing" && data.granted === true);
    const grantCapture = () =>
      captureSponsorConsentAfterRegistration({
        eventId: "evt_1",
        eventName: "Example",
        attendeeEmail: "ada@example.com",
        clerkUserId: "user_ada",
        sponsorDataSharingConsent: true,
        badgeScanOptOut: true,
        registrationId: "reg_1",
        submittedAt: reference,
        choicesBefore: { badgeScan: null, sponsorSharing: reference },
        sourceIp: null,
      });

    mocks.consentFindMany.mockResolvedValue([refusal(new Date(reference.getTime() + 1))]);
    await grantCapture();
    expect(sharingGrants()).toEqual([]);

    // A refusal at or before the reference is what the form answered over.
    mocks.consentCreate.mockClear();
    mocks.consentFindMany.mockResolvedValue([refusal(reference)]);
    await grantCapture();
    expect(sharingGrants()).toEqual([expect.objectContaining({ attendeeEmail: "ada@example.com" })]);
  });

  it("doesn't record a registration's opt-out over a privacy-page choice saved after the submit (r4689764380)", async () => {
    // No badge-scan rows at the submit; a privacy-page "share" lands before
    // capture gets the lock.
    mocks.consentFindMany.mockResolvedValue([scan(true, "2026-11-24T18:00:02Z", "privacy-page")]);

    await capture(new Date("2026-11-24T18:00:00Z"), null);

    expect(scanWrites()).toEqual([]);
  });

  it("records the opt-out over an earlier privacy-page \"share\" stamped ahead of the submit (r4689992633)", async () => {
    // A fast-clock instance stamped Ada's earlier "share" 5 minutes ahead of
    // real time. It was there before capture started, so the opt-out wins,
    // whatever the timestamps say against the submit time.
    const ahead = new Date(Date.now() + 5 * 60_000);
    mocks.consentFindMany.mockResolvedValue([scan(true, ahead.toISOString(), "privacy-page")]);

    // The reference read at the submit is that row's stamp.
    await capture(new Date(), ahead);

    expect(scanWrites()).toEqual([expect.objectContaining({ granted: false })]);
  });

  it("records the opt-out when no reference was read, even over a \"share\" that looks later (r4690143370)", async () => {
    // Without a reference nothing supersedes the opt-out: comparing against a
    // clock could leave sharing on after "Don't share".
    const ahead = new Date(Date.now() + 5 * 60_000);
    mocks.consentFindMany.mockResolvedValue([scan(true, ahead.toISOString(), "privacy-page")]);

    await capture(new Date(0), undefined);
    expect(scanWrites()).toEqual([expect.objectContaining({ granted: false })]);

    // The same holds for a retry job that carries no reference.
    mocks.consentCreate.mockClear();
    mocks.registrationFindUnique.mockResolvedValue({
      eventId: "evt_1", email: "ada@example.com", clerkUserId: "user_ada", transferredAt: null, event: { name: "Example" },
    });
    await expect(
      recordLostBadgeScanOptOut({ registrationId: "reg_1", eventId: "evt_1", requestedAt: "2026-11-24T18:00:00.000Z" })
    ).resolves.toBe("recorded");
    expect(scanWrites()).toEqual([expect.objectContaining({ granted: false })]);
  });

  it("carries the reference stamp into a queued retry, which then records over that earlier \"share\" (r4689992633)", async () => {
    const ahead = new Date(Date.now() + 5 * 60_000);
    const earlierShare = scan(true, ahead.toISOString(), "privacy-page");
    mocks.consentFindMany.mockResolvedValue([earlierShare]);
    mocks.transaction.mockRejectedValue(new Error("Transaction already closed"));

    await capture(new Date(), ahead);

    const job = mocks.inngestSend.mock.calls[0][0].data;
    expect(job.choicesBefore).toBe(ahead.toISOString());

    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(client));
    mocks.registrationFindUnique.mockResolvedValue({
      eventId: "evt_1", email: "ada@example.com", clerkUserId: "user_ada", transferredAt: null, event: { name: "Example" },
    });
    await expect(recordLostBadgeScanOptOut(job)).resolves.toBe("recorded");

    // A choice stamped after the reference does stand.
    mocks.consentCreate.mockClear();
    mocks.consentFindMany.mockResolvedValue([
      earlierShare,
      scan(true, new Date(ahead.getTime() + 1).toISOString(), "privacy-page"),
    ]);
    await expect(recordLostBadgeScanOptOut(job)).resolves.toBe("superseded");
    expect(mocks.consentCreate).not.toHaveBeenCalled();
  });

  it("records a registration's opt-out over a choice saved before the submit, marked as from registration", async () => {
    mocks.consentFindMany.mockResolvedValue([scan(true, "2026-11-20T00:00:00Z", "privacy-page")]);

    await capture(new Date("2026-11-24T18:00:00Z"));

    expect(scanWrites()).toEqual([
      expect.objectContaining({ granted: false, scope: expect.objectContaining({ collectedVia: "registration" }) }),
    ]);
  });

  it("lets a pending opt-out's retry override a later registration's default \"share\" (r4689764424)", async () => {
    // Ada's opt-out on her first registration was lost and queued; she then
    // claimed a group seat with the box left unchecked, which recorded "share".
    mocks.registrationFindUnique.mockResolvedValue({
      eventId: "evt_1", email: "ada@example.com", clerkUserId: "user_ada", transferredAt: null, event: { name: "Example" },
    });
    mocks.consentFindMany.mockResolvedValue([scan(true, "2026-11-24T19:00:00Z", "registration")]);

    // choicesBefore: null is a reference read that found no choice, so the
    // later "share" reaches the later-choice check and is passed over there
    // because it came from a registration default (r4690457887).
    await expect(
      recordLostBadgeScanOptOut({
        registrationId: "reg_1", eventId: "evt_1", requestedAt: "2026-11-24T18:00:00.000Z", choicesBefore: null,
      })
    ).resolves.toBe("recorded");

    expect(scanWrites()).toEqual([
      expect.objectContaining({ granted: false, scope: expect.objectContaining({ collectedVia: "opt-out-retry" }) }),
    ]);
  });

  it("records nothing when a transfer commits between the retry's first read and its lock (r4689764415)", async () => {
    mocks.registrationFindUnique.mockResolvedValue({
      eventId: "evt_1", email: "ada@example.com", clerkUserId: "user_ada", transferredAt: null, event: { name: "Example" },
    });
    // Under the lock, FOR SHARE: the badge now belongs to Grace.
    mocks.queryRaw.mockResolvedValue([
      { eventId: "evt_1", email: "grace@example.com", transferredAt: new Date("2026-11-24T19:00:00Z") },
    ]);
    mocks.consentFindMany.mockResolvedValue([]);

    await expect(
      recordLostBadgeScanOptOut({ registrationId: "reg_1", eventId: "evt_1", requestedAt: "2026-11-24T18:00:00.000Z" })
    ).resolves.toBe("holder-changed");

    expect(mocks.consentCreate).not.toHaveBeenCalled();
  });

  it("records no deferred grant when a transfer commits between the retry's first read and its lock (r4697804109)", async () => {
    mocks.registrationFindUnique.mockResolvedValue({
      eventId: "evt_1", email: "ada@example.com", clerkUserId: "user_ada", transferredAt: null, event: { name: "Example" },
      status: "CONFIRMED", inventoryExpiresAt: null, createdAt: new Date("2026-11-24T17:59:00Z"),
    });
    // Under the lock, FOR SHARE: the badge now belongs to Grace.
    mocks.queryRaw.mockImplementation(async () => {
      mocks.calls.push("read registration");
      return [{ eventId: "evt_1", email: "grace@example.com", transferredAt: new Date("2026-11-24T19:00:00Z") }];
    });
    mocks.consentFindMany.mockResolvedValue([]);

    await expect(
      recordLostSponsorGrant({
        registrationId: "reg_1",
        eventId: "evt_1",
        requestedAt: "2026-11-24T18:00:00.000Z",
        holderDigest: badgeScanOptOutHolderDigest("reg_1", "ada@example.com"),
        grantSponsorSharing: { sponsorTierIds: "all" as const, sharingBefore: "2026-11-24T18:00:00.000Z" },
      })
    ).resolves.toBe("holder-changed");

    expect(mocks.consentCreate).not.toHaveBeenCalled();
    // The holder was read after the attendee's lock was taken.
    expect(mocks.calls.indexOf("lock")).toBeGreaterThanOrEqual(0);
    expect(mocks.calls.indexOf("lock")).toBeLessThan(mocks.calls.indexOf("read registration"));
  });

  it("stamps a new choice after the attendee's latest one, even when this clock is behind or ties (r4689764374)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const now = new Date("2026-11-24T18:00:10.000Z");
      vi.setSystemTime(now);
      // Behind: another instance's clock ran 5 minutes fast when it wrote the
      // latest row (a registration default, so it doesn't stop the opt-out).
      const ahead = new Date(now.getTime() + 5 * 60_000);
      mocks.consentFindMany.mockResolvedValue([scan(true, ahead.toISOString(), "registration")]);
      await capture(new Date("2026-11-24T18:00:00.000Z"));
      expect(scanWrites()[0].grantedAt.getTime()).toBe(ahead.getTime() + 1);
      expect(scanWrites()[0].createdAt.getTime()).toBe(ahead.getTime() + 1);

      // Tie: the latest row carries this exact millisecond.
      mocks.consentCreate.mockClear();
      mocks.consentFindMany.mockResolvedValue([scan(true, now.toISOString(), "registration")]);
      await capture(new Date("2026-11-24T18:00:00.000Z"));
      expect(scanWrites()[0].grantedAt.getTime()).toBe(now.getTime() + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stamps a later grant after the withdrawal before it, so it lifts it whatever the clocks say (r4689993570)", async () => {
    // A fast-clock instance stamped Ada's withdrawal 5 minutes ahead; a
    // verified grant written later by a slow-clock instance must still read
    // as later than that withdrawal.
    const ahead = new Date(Date.now() + 5 * 60_000);
    const withdrawn = {
      ...ACTIVE_GRANT,
      createdAt: new Date("2026-11-24T18:00:00Z"),
      grantedAt: new Date("2026-11-24T18:00:00Z"),
      withdrawnAt: ahead,
    };
    const db = {
      attendeeConsent: {
        findMany: vi.fn().mockResolvedValue([withdrawn]),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
        updateMany: vi.fn(),
      },
    };

    const grant = (await recordSponsorDataSharingConsent(db as never, {
      eventId: "evt_1",
      attendeeEmail: "ada@example.com",
      granted: true,
      eventName: "Example",
    })) as unknown as { createdAt: Date; withdrawnAt?: Date | null };

    expect(grant.createdAt.getTime()).toBe(ahead.getTime() + 1);
    expect(sponsorWithdrawalInForce([withdrawn, { ...ACTIVE_GRANT, createdAt: grant.createdAt, withdrawnAt: null }])).toBe(false);
  });

  it("stamps a withdrawal after the grants it withdraws, even when they were stamped ahead (r4689993570)", async () => {
    const ahead = new Date(Date.now() + 5 * 60_000);
    const db = {
      attendeeConsent: {
        findMany: vi.fn().mockResolvedValue([{ ...ACTIVE_GRANT, id: "consent_1", createdAt: ahead, grantedAt: ahead }]),
        updateMany: vi.fn(),
      },
    };

    await withdrawSponsorDataSharingConsent(db as never, { eventId: "evt_1", attendeeEmail: "ada@example.com" });

    expect(db.attendeeConsent.updateMany.mock.calls[0][0].data.withdrawnAt.getTime()).toBe(ahead.getTime() + 1);
  });

  it("keeps a withdrawal in force when skewed clocks stamped the withdrawn grant after its own withdrawal (r4689764408)", () => {
    const rows = [
      {
        purpose: "sponsor_data_sharing",
        granted: true,
        createdAt: new Date("2026-11-24T18:00:05Z"),
        withdrawnAt: new Date("2026-11-24T18:00:01Z"),
      },
    ];
    expect(sponsorWithdrawalInForce(rows)).toBe(true);
    // A grant that still stands after the withdrawal does lift it.
    expect(
      sponsorWithdrawalInForce([
        ...rows,
        { purpose: "sponsor_data_sharing", granted: true, createdAt: new Date("2026-11-24T19:00:00Z"), withdrawnAt: null },
      ])
    ).toBe(false);
  });
});

describe("badgeScanReferenceAtSubmit (r4690143370)", () => {
  it("reads the attendee's latest badge-scan stamp only for an opt-out", async () => {
    const latest = new Date("2026-11-20T00:00:00.000Z");
    const sharingLatest = new Date("2026-11-21T00:00:00.000Z");
    mocks.consentFindMany.mockImplementation(async ({ where }: { where: { purpose: string } }) =>
      where.purpose === "sponsor_badge_scan"
        ? [{ ...ACTIVE_GRANT, purpose: "sponsor_badge_scan", grantedAt: latest, createdAt: latest }]
        : [{ ...ACTIVE_GRANT, granted: false, grantedAt: sharingLatest, createdAt: sharingLatest }]
    );

    // Both stamps, so a deferred grant is judged against the submit too
    // (Codex r4696104292).
    await expect(
      badgeScanReferenceAtSubmit({ eventId: "evt_1", attendeeEmail: "Ada@Example.com", badgeScanOptOut: true })
    ).resolves.toEqual({ badgeScan: latest, sponsorSharing: sharingLatest });
    // Under the attendee's key, taken before the read, so a privacy-page
    // choice in flight commits first (r4691120966); SHARED, so a scripted
    // submit before the bot check can't stall the attendee's booth scans,
    // which hold the same key shared (r4695586045).
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.executeRaw.mock.calls.map((call) => call[1])).toEqual(["sponsor-consent:evt_1:ada@example.com"]);
    expect(lockSql()).toEqual([expect.stringMatching(/pg_advisory_xact_lock_shared\(/)]);
    expect(mocks.executeRaw.mock.invocationCallOrder[0]).toBeLessThan(mocks.consentFindMany.mock.invocationCallOrder[0]);
    expect(mocks.consentFindMany.mock.calls.map(([args]) => args.where)).toEqual([
      expect.objectContaining({ eventId: "evt_1", attendeeEmail: "ada@example.com", purpose: "sponsor_badge_scan" }),
      expect.objectContaining({ eventId: "evt_1", attendeeEmail: "ada@example.com", purpose: "sponsor_data_sharing" }),
    ]);

    mocks.consentFindMany.mockClear();
    await expect(
      badgeScanReferenceAtSubmit({ eventId: "evt_1", attendeeEmail: "ada@example.com", badgeScanOptOut: false })
    ).resolves.toBeUndefined();
    expect(mocks.consentFindMany).not.toHaveBeenCalled();
  });

  it.each([
    ["a malformed email", { eventId: "evt_1", attendeeEmail: "not-an-email" }],
    ["an empty email", { eventId: "evt_1", attendeeEmail: "" }],
    ["no event", { eventId: undefined, attendeeEmail: "ada@example.com" }],
    ["a blank event id", { eventId: "  ", attendeeEmail: "ada@example.com" }],
  ])("opens no transaction and takes no lock for %s", async (_label, input) => {
    await expect(badgeScanReferenceAtSubmit({ ...input, badgeScanOptOut: true })).resolves.toBeUndefined();

    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.executeRaw).not.toHaveBeenCalled();
    expect(mocks.consentFindMany).not.toHaveBeenCalled();
  });

  it("returns null stamps with no rows, and undefined when the read fails", async () => {
    mocks.consentFindMany.mockResolvedValue([]);
    await expect(
      badgeScanReferenceAtSubmit({ eventId: "evt_1", attendeeEmail: "ada@example.com", badgeScanOptOut: true })
    ).resolves.toEqual({ badgeScan: null, sponsorSharing: null });

    mocks.consentFindMany.mockRejectedValue(new Error("connection reset"));
    await expect(
      badgeScanReferenceAtSubmit({ eventId: "evt_1", attendeeEmail: "ada@example.com", badgeScanOptOut: true })
    ).resolves.toBeUndefined();

    // A lock that can't be had in time is no reference too.
    mocks.consentFindMany.mockResolvedValue([]);
    mocks.transaction.mockRejectedValueOnce(new Error("Timed out fetching a new connection from the connection pool"));
    await expect(
      badgeScanReferenceAtSubmit({ eventId: "evt_1", attendeeEmail: "ada@example.com", badgeScanOptOut: true })
    ).resolves.toBeUndefined();
  });
});

describe("retry holder digest and deferred grant (r4691120633, r4691119680)", () => {
  const job = {
    registrationId: "reg_1",
    eventId: "evt_1",
    requestedAt: "2026-11-24T18:00:00.000Z",
    choicesBefore: null as string | null,
  };
  const registration = (overrides: Record<string, unknown> = {}) => ({
    eventId: "evt_1",
    email: "Ada@Example.com",
    clerkUserId: "user_ada",
    transferredAt: null,
    status: "CONFIRMED",
    inventoryExpiresAt: null,
    createdAt: new Date("2026-11-24T17:59:00Z"),
    event: { name: "Example" },
    ...overrides,
  });
  const scanRows = () =>
    mocks.consentCreate.mock.calls
      .map((call) => call[0].data)
      .filter((data: Record<string, unknown>) => data.purpose === "sponsor_badge_scan");

  it("records nothing once the registration's email was edited without a transfer (r4691120633)", async () => {
    const withDigest = { ...job, holderDigest: badgeScanOptOutHolderDigest("reg_1", "ada@example.com") };
    mocks.registrationFindUnique.mockResolvedValue(registration({ email: "ada.new@example.com" }));
    mocks.consentFindMany.mockResolvedValue([]);

    await expect(recordLostBadgeScanOptOut(withDigest)).resolves.toBe("holder-changed");
    expect(scanRows()).toEqual([]);
  });

  it("goes by the holder digest, not by comparing transfer times across clocks", async () => {
    // transferredAt reads later than the request (a transfer and back, or a
    // fast clock), but the badge is still Ada's.
    const withDigest = { ...job, holderDigest: badgeScanOptOutHolderDigest("reg_1", "ada@example.com") };
    mocks.registrationFindUnique.mockResolvedValue(registration({ transferredAt: new Date("2026-11-24T19:00:00Z") }));
    mocks.consentFindMany.mockResolvedValue([]);

    await expect(recordLostBadgeScanOptOut(withDigest)).resolves.toBe("recorded");
    expect(scanRows()).toEqual([expect.objectContaining({ granted: false })]);
  });

  it("records the deferred grant for the same holder, and nothing once the holder changed (r4691119680)", async () => {
    const withGrant = {
      ...job,
      holderDigest: badgeScanOptOutHolderDigest("reg_1", "ada@example.com"),
      grantSponsorSharing: { sponsorTierIds: "all" as const },
    };
    mocks.registrationFindUnique.mockResolvedValue(registration());
    mocks.consentFindMany.mockResolvedValue([]);

    await expect(recordLostSponsorGrant(withGrant)).resolves.toBe("recorded");
    const grants = mocks.consentCreate.mock.calls
      .map((call) => call[0].data)
      .filter((data: Record<string, unknown>) => data.purpose === "sponsor_data_sharing");
    expect(grants).toEqual([expect.objectContaining({ granted: true, attendeeEmail: "ada@example.com" })]);

    mocks.consentCreate.mockClear();
    mocks.registrationFindUnique.mockResolvedValue(registration({ email: "grace@example.com" }));
    await expect(recordLostSponsorGrant(withGrant)).resolves.toBe("holder-changed");
    expect(mocks.consentCreate).not.toHaveBeenCalled();

    await expect(recordLostSponsorGrant(job)).resolves.toBe("none");
  });

  it("keeps a withdrawal in force when the deferred grant runs, even for a matched sign-in (r4691956936)", async () => {
    // Ada withdrew from the privacy page before the retry ran. Her account
    // has verified the email, which lets a fresh registration override an
    // earlier withdrawal; a retried grant is not a fresh choice.
    const withGrant = {
      ...job,
      holderDigest: badgeScanOptOutHolderDigest("reg_1", "ada@example.com"),
      // The withdrawal was already on record when the grant was queued, so
      // it isn't a newer answer; the withdrawal rule alone decides.
      grantSponsorSharing: { sponsorTierIds: "all" as const, sharingBefore: "2026-11-24T18:05:00.000Z" },
    };
    const withdrawn = {
      id: "consent_withdrawn",
      eventId: "evt_1",
      attendeeEmail: "ada@example.com",
      purpose: "sponsor_data_sharing",
      granted: true,
      grantedAt: new Date("2026-11-24T18:00:01Z"),
      createdAt: new Date("2026-11-24T18:00:01Z"),
      withdrawnAt: new Date("2026-11-24T18:05:00Z"),
    };
    mocks.registrationFindUnique.mockResolvedValue(registration());
    mocks.consentFindMany.mockResolvedValue([withdrawn]);
    mocks.verifiedOwners.mockResolvedValue(["user_ada"]);

    await expect(recordLostSponsorGrant(withGrant)).resolves.toBe("withdrawn");
    expect(mocks.consentCreate).not.toHaveBeenCalled();
    expect(mocks.verifiedOwners).not.toHaveBeenCalled();
  });

  it("skips the deferred grant when a newer sponsor-sharing answer is on record (r4695585866)", async () => {
    // Queued with Ada's latest stamp; she then left sponsor sharing unchecked
    // on another form, which recorded a refusal stamped after it.
    const reference = new Date("2026-11-24T18:00:00.500Z");
    const withGrant = {
      ...job,
      holderDigest: badgeScanOptOutHolderDigest("reg_1", "ada@example.com"),
      grantSponsorSharing: { sponsorTierIds: "all" as const, sharingBefore: reference.toISOString() },
    };
    const sharingRow = (at: Date, granted: boolean) => ({
      id: `sharing_${at.getTime()}`,
      eventId: "evt_1",
      attendeeEmail: "ada@example.com",
      purpose: "sponsor_data_sharing",
      granted,
      grantedAt: at,
      createdAt: at,
      withdrawnAt: null,
    });
    const grants = () =>
      mocks.consentCreate.mock.calls
        .map((call) => call[0].data)
        .filter((data: Record<string, unknown>) => data.purpose === "sponsor_data_sharing");
    mocks.registrationFindUnique.mockResolvedValue(registration());

    mocks.consentFindMany.mockResolvedValue([sharingRow(new Date(reference.getTime() + 1), false)]);
    await expect(recordLostSponsorGrant(withGrant)).resolves.toBe("superseded");
    expect(grants()).toEqual([]);

    // Rows at or before the reference are the history the form answered over.
    mocks.consentFindMany.mockResolvedValue([sharingRow(reference, false)]);
    await expect(recordLostSponsorGrant(withGrant)).resolves.toBe("recorded");
    expect(grants()).toEqual([expect.objectContaining({ granted: true })]);

    // With no reference, any sponsor-sharing row stands over the grant.
    mocks.consentCreate.mockClear();
    const { sharingBefore: _reference, ...noReference } = withGrant.grantSponsorSharing;
    await expect(recordLostSponsorGrant({ ...withGrant, grantSponsorSharing: noReference })).resolves.toBe("superseded");
    expect(grants()).toEqual([]);
  });

  describe("a registration that no longer holds a ticket", () => {
    const withGrant = {
      ...job,
      holderDigest: badgeScanOptOutHolderDigest("reg_1", "ada@example.com"),
      grantSponsorSharing: { sponsorTierIds: "all" as const, sharingBefore: null },
    };
    const sponsorRows = () =>
      mocks.consentCreate.mock.calls
        .map((call) => call[0].data)
        .filter((data: Record<string, unknown>) => data.purpose === "sponsor_data_sharing");
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    const minutesAhead = (minutes: number) => new Date(Date.now() + minutes * 60_000);

    it.each([
      ["CANCELLED", { status: "CANCELLED" }],
      ["DISPUTED", { status: "DISPUTED" }],
      ["GROUP_RESERVED", { status: "GROUP_RESERVED" }],
      ["PENDING past its hold", { status: "PENDING", createdAt: minutesAgo(90), inventoryExpiresAt: minutesAgo(30) }],
      // A legacy PENDING row with no inventoryExpiresAt gets the 45-minute
      // ceiling, not an open hold.
      ["legacy PENDING with no expiry, created 50 minutes ago", { status: "PENDING", createdAt: minutesAgo(50), inventoryExpiresAt: null }],
      // A far-off inventoryExpiresAt is still capped at 60 minutes from creation.
      ["PENDING past the 60-minute cap", { status: "PENDING", createdAt: minutesAgo(61), inventoryExpiresAt: minutesAhead(60) }],
    ])("records the opt-out but no deferred grant when the registration is %s", async (_label, state) => {
      mocks.registrationFindUnique.mockResolvedValue(registration(state));
      mocks.consentFindMany.mockResolvedValue([]);

      await expect(recordLostBadgeScanOptOut(withGrant)).resolves.toBe("recorded");
      expect(scanRows()).toEqual([expect.objectContaining({ granted: false })]);

      await expect(recordLostSponsorGrant(withGrant)).resolves.toBe("registration-inactive");
      expect(sponsorRows()).toEqual([]);
      expect(logMocks.warn).toHaveBeenCalledWith(
        expect.stringContaining("no longer holds a ticket"),
        expect.objectContaining({ code: "SPONSOR_GRANT_REGISTRATION_INACTIVE", registrationId: "reg_1" })
      );
    });

    it.each([
      ["CONFIRMED", { status: "CONFIRMED" }],
      ["CHECKED_IN", { status: "CHECKED_IN" }],
      ["PENDING within its hold", { status: "PENDING", createdAt: minutesAgo(10), inventoryExpiresAt: minutesAhead(50) }],
    ])("records the deferred grant when the registration is %s", async (_label, state) => {
      mocks.registrationFindUnique.mockResolvedValue(registration(state));
      mocks.consentFindMany.mockResolvedValue([]);

      await expect(recordLostSponsorGrant(withGrant)).resolves.toBe("recorded");
      expect(sponsorRows()).toEqual([expect.objectContaining({ granted: true })]);
    });

    it("records no grant when the registration is cancelled between the first read and the lock", async () => {
      mocks.registrationFindUnique.mockResolvedValue(registration());
      // Under the lock, FOR SHARE: the same holder, now cancelled.
      mocks.queryRaw.mockImplementation(async () => {
        mocks.calls.push("read registration");
        return [{
          eventId: "evt_1",
          email: "Ada@Example.com",
          transferredAt: null,
          status: "CANCELLED",
          inventoryExpiresAt: null,
          createdAt: minutesAgo(10),
        }];
      });
      mocks.consentFindMany.mockResolvedValue([]);

      await expect(recordLostSponsorGrant(withGrant)).resolves.toBe("registration-inactive");

      expect(sponsorRows()).toEqual([]);
      expect(mocks.calls.indexOf("lock")).toBeGreaterThanOrEqual(0);
      expect(mocks.calls.indexOf("lock")).toBeLessThan(mocks.calls.indexOf("read registration"));
      // The FOR SHARE read carries the fields the guard needs.
      const sql = (mocks.queryRaw.mock.calls[0][0] as string[]).join("?");
      expect(sql).toMatch(/"status", "inventoryExpiresAt", "createdAt" FROM "Registration" WHERE "id" = \? FOR SHARE/);
    });

    it("still records the opt-out when the registration was cancelled after the first read", async () => {
      mocks.registrationFindUnique.mockResolvedValue(registration());
      mocks.queryRaw.mockResolvedValue([{
        eventId: "evt_1",
        email: "Ada@Example.com",
        transferredAt: null,
        status: "CANCELLED",
        inventoryExpiresAt: null,
        createdAt: minutesAgo(10),
      }]);
      mocks.consentFindMany.mockResolvedValue([]);

      await expect(recordLostBadgeScanOptOut(withGrant)).resolves.toBe("recorded");
      expect(scanRows()).toEqual([expect.objectContaining({ granted: false })]);
    });
  });
});
