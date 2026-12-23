/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  recordLostBadgeScanOptOut: vi.fn(),
  recordLostSponsorGrant: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/sponsor-consent-server", () => ({
  BADGE_SCAN_OPT_OUT_RETRY_EVENT: "consent/badge-scan-opt-out.retry",
  recordLostBadgeScanOptOut: mocks.recordLostBadgeScanOptOut,
  recordLostSponsorGrant: mocks.recordLostSponsorGrant,
}));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: mocks.logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

import {
  lostOptOutFromUnknown,
  reportBadgeScanOptOutLost,
  reportRetryLost,
  runBadgeScanOptOutRetry,
  SponsorGrantStepError,
  type BadgeScanRetryStep,
} from "../../src/inngest/badge-scan-opt-out-retry";
import { functions } from "../../src/inngest/functions";

describe("badge-scan opt-out retry job (#329 r4683800289)", () => {
  it("keeps the reference stamp when the event carries one, and drops one it can't read (r4689992633)", () => {
    const base = { registrationId: "reg_1", eventId: "evt_1", requestedAt: "2026-11-24T18:00:00.000Z" };
    expect(lostOptOutFromUnknown({ ...base, choicesBefore: "2026-11-24T18:05:00.000Z" })).toEqual({
      ...base,
      choicesBefore: "2026-11-24T18:05:00.000Z",
    });
    expect(lostOptOutFromUnknown({ ...base, choicesBefore: null })).toEqual({ ...base, choicesBefore: null });
    expect(lostOptOutFromUnknown({ ...base, choicesBefore: "not a date" })).toEqual(base);
    expect(lostOptOutFromUnknown(base)).toEqual(base);
  });

  it("keeps a valid holder digest and grant, and drops malformed ones (r4691120633, r4691119680)", () => {
    const base = { registrationId: "reg_1", eventId: "evt_1", requestedAt: "2026-11-24T18:00:00.000Z" };
    const digest = "a".repeat(64);
    expect(
      lostOptOutFromUnknown({ ...base, holderDigest: digest, grantSponsorSharing: { sponsorTierIds: ["tier_1"] } })
    ).toEqual({ ...base, holderDigest: digest, grantSponsorSharing: { sponsorTierIds: ["tier_1"] } });
    expect(lostOptOutFromUnknown({ ...base, grantSponsorSharing: { sponsorTierIds: "all" } })).toEqual({
      ...base,
      grantSponsorSharing: { sponsorTierIds: "all" },
    });
    expect(lostOptOutFromUnknown({ ...base, holderDigest: "not-hex", grantSponsorSharing: { sponsorTierIds: [7] } })).toEqual(base);
  });

  it("keeps the grant's sponsor-sharing reference, null included, and drops an unreadable one (r4695585866)", () => {
    const base = { registrationId: "reg_1", eventId: "evt_1", requestedAt: "2026-11-24T18:00:00.000Z" };
    const grant = (sharingBefore: unknown) =>
      lostOptOutFromUnknown({ ...base, grantSponsorSharing: { sponsorTierIds: "all", sharingBefore } })?.grantSponsorSharing;
    expect(grant("2026-11-24T17:00:00.000Z")).toEqual({ sponsorTierIds: "all", sharingBefore: "2026-11-24T17:00:00.000Z" });
    expect(grant(null)).toEqual({ sponsorTierIds: "all", sharingBefore: null });
    expect(grant("not a date")).toEqual({ sponsorTierIds: "all" });
    expect(grant(undefined)).toEqual({ sponsorTierIds: "all" });
  });

  it("accepts only a payload with a registration, an event and a valid request time", () => {
    const job = { registrationId: "reg_1", eventId: "evt_1", requestedAt: "2026-11-24T18:00:00.000Z" };
    expect(lostOptOutFromUnknown(job)).toEqual(job);
    for (const bad of [
      null,
      "reg_1",
      { ...job, registrationId: "" },
      { ...job, eventId: 7 },
      { ...job, requestedAt: "yesterday" },
      { registrationId: "reg_1", eventId: "evt_1" },
    ]) {
      expect(lostOptOutFromUnknown(bad)).toBeNull();
    }
  });

  describe("which loss gets alerted (r4695583526)", () => {
    const job = {
      registrationId: "reg_1",
      eventId: "evt_1",
      requestedAt: "2026-11-24T18:00:00.000Z",
      grantSponsorSharing: { sponsorTierIds: "all" },
    };
    // Runs each step once; a step listed in `failing` throws as Inngest does
    // once that step has run out of retries.
    const stepFailing = (...failing: string[]): BadgeScanRetryStep => ({
      run: async (id, fn) => {
        if (failing.includes(id)) throw Object.assign(new Error(`step ${id} failed`), { name: "StepError" });
        return fn();
      },
    });
    const codes = () => mocks.logError.mock.calls.map(([, fields]) => (fields as { code?: string }).code);

    beforeEach(() => {
      mocks.recordLostBadgeScanOptOut.mockReset().mockResolvedValue("recorded");
      mocks.recordLostSponsorGrant.mockReset().mockResolvedValue("recorded");
      mocks.logError.mockReset();
    });

    // Runs the job the way Inngest drives it: a step that succeeded is
    // memoized and not run again, a step whose callback throws rejects into
    // the handler, and if the run then throws, the whole run is invoked again
    // until the failing step has had `retries` retries. A handler that
    // swallows the rejection ends the run there, and the step is never retried.
    const runWithRetries = async (retries: number) => {
      const done = new Map<string, unknown>();
      const failures = new Map<string, number>();
      const step: BadgeScanRetryStep = {
        run: async (id, fn) => {
          if (done.has(id)) return done.get(id) as never;
          try {
            const value = await fn();
            done.set(id, value);
            return value;
          } catch (error) {
            failures.set(id, (failures.get(id) ?? 0) + 1);
            throw error;
          }
        },
      };
      for (;;) {
        try {
          return await runBadgeScanOptOutRetry(step, job);
        } catch (error) {
          if (Math.max(0, ...failures.values()) > retries) throw error;
        }
      }
    };

    it("retries a failed grant step, so the opt-in is recorded rather than dropped", async () => {
      mocks.recordLostSponsorGrant.mockReset().mockRejectedValueOnce(new Error("db down")).mockResolvedValue("recorded");
      await expect(runWithRetries(20)).resolves.toEqual({ result: "recorded", grant: "recorded" });
      expect(mocks.recordLostSponsorGrant).toHaveBeenCalledTimes(2);
      expect(mocks.recordLostBadgeScanOptOut).toHaveBeenCalledTimes(1);
      expect(codes()).toEqual([]);
    });

    it("lets a grant step out of retries fail the run, and onFailure reports SPONSOR_GRANT_LOST, not a lost opt-out", async () => {
      const cause = Object.assign(new Error("db down"), { name: "PrismaClientKnownRequestError" });
      mocks.recordLostSponsorGrant.mockReset().mockRejectedValue(cause);
      const failure = await runWithRetries(2).then(
        () => null,
        (error: unknown) => error
      );
      expect(failure).toBeInstanceOf(SponsorGrantStepError);
      expect(mocks.recordLostSponsorGrant).toHaveBeenCalledTimes(3);
      expect(codes()).toEqual([]);

      // onFailure sees the error after a JSON round trip; only name, message
      // and cause survive it.
      const deserialized = Object.assign(new Error("sponsor-sharing grant not recorded", { cause }), {
        name: "SponsorGrantStepError",
      });
      reportRetryLost(job, deserialized);
      expect(codes()).toEqual(["SPONSOR_GRANT_LOST"]);
      expect(mocks.logError.mock.calls[0][1]).toMatchObject({
        registrationId: "reg_1",
        eventId: "evt_1",
        errorName: "PrismaClientKnownRequestError",
      });
    });

    it("lets a lost opt-out fail the run, and onFailure says the grant went with it", async () => {
      await expect(runBadgeScanOptOutRetry(stepFailing("record-opt-out"), job)).rejects.toThrow("record-opt-out");
      expect(mocks.recordLostSponsorGrant).not.toHaveBeenCalled();
      expect(codes()).toEqual([]);

      reportRetryLost(job, new Error("gone"));
      expect(codes()).toEqual(["BADGE_SCAN_OPT_OUT_LOST"]);
      expect(mocks.logError.mock.calls[0][1]).toMatchObject({ registrationId: "reg_1", sponsorGrantDropped: true });

      mocks.logError.mockReset();
      const { grantSponsorSharing: _grant, ...optOutOnly } = job;
      reportBadgeScanOptOutLost(optOutOnly, new Error("gone"));
      expect(mocks.logError.mock.calls[0][1]).toMatchObject({ sponsorGrantDropped: false });
    });

    it("records the grant when both steps land", async () => {
      await expect(runBadgeScanOptOutRetry(stepFailing(), job)).resolves.toEqual({ result: "recorded", grant: "recorded" });
      expect(codes()).toEqual([]);
    });
  });

  it("is registered with the app's Inngest functions", async () => {
    const { badgeScanOptOutRetry } = await import("../../src/inngest/badge-scan-opt-out-retry");
    expect(functions).toContain(badgeScanOptOutRetry);
  });
});
