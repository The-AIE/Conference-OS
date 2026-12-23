/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Durable retry for a badge-scan opt-out that couldn't be recorded when the
 * attendee registered (owner decision 2026-11-24, #329 r4683800289).
 *
 * | Function                  | Trigger                                   | Idempotency                         |
 * |---------------------------|-------------------------------------------|-------------------------------------|
 * | badge-scan-opt-out-retry  | event `consent/badge-scan-opt-out.retry`  | send id per registration + request; |
 * |                           |                                           | a later choice supersedes the retry |
 *
 * Each step throws on a failed write, so Inngest retries it with backoff
 * until it lands. When the opt-out step runs out of retries, onFailure logs
 * the BADGE_SCAN_OPT_OUT_LOST code that operations alert on, so the opt-out
 * can be recorded by hand, and says whether a sponsor-sharing grant was
 * dropped with it. A sponsor-sharing grant made beside the opt-out is
 * recorded in its own step once the opt-out has landed, and is retried the
 * same way. When that step runs out of retries, onFailure logs
 * SPONSOR_GRANT_LOST instead, so operations never re-record an opt-out that
 * is already there (#329). The event carries ids, timestamps and
 * a digest of the holder's email only; the job reads the email from the
 * registration.
 */

import { inngest } from "@/inngest/client";
import { createLogger } from "@/lib/logger";
import {
  BADGE_SCAN_OPT_OUT_RETRY_EVENT,
  recordLostBadgeScanOptOut,
  recordLostSponsorGrant,
  type LostBadgeScanOptOut,
} from "@/lib/sponsor-consent-server";

const log = createLogger("badge-scan-opt-out-retry");

/** The step tool the job uses; a fake in tests. */
export type BadgeScanRetryStep = {
  run: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
};

/** Inngest's ceiling; with its backoff this spans days, not minutes. */
const BADGE_SCAN_OPT_OUT_RETRIES = 20;

/**
 * What the grant step throws. Inngest keeps an error's name through the
 * failure event, so onFailure can tell a lost grant from a lost opt-out.
 */
export class SponsorGrantStepError extends Error {
  constructor(cause: unknown) {
    super("sponsor-sharing grant not recorded", { cause });
    this.name = "SponsorGrantStepError";
  }
}

/** The job's payload, or null when an event doesn't carry one. */
export function lostOptOutFromUnknown(data: unknown): LostBadgeScanOptOut | null {
  if (!data || typeof data !== "object") return null;
  const { registrationId, eventId, requestedAt, choicesBefore, holderDigest, grantSponsorSharing } =
    data as Record<string, unknown>;
  if (typeof registrationId !== "string" || !registrationId) return null;
  if (typeof eventId !== "string" || !eventId) return null;
  if (typeof requestedAt !== "string" || Number.isNaN(Date.parse(requestedAt))) return null;
  const job: LostBadgeScanOptOut = { registrationId, eventId, requestedAt };
  if (typeof holderDigest === "string" && /^[0-9a-f]{64}$/.test(holderDigest)) job.holderDigest = holderDigest;
  const grant = grantSponsorSharing as { sponsorTierIds?: unknown; sharingBefore?: unknown } | null | undefined;
  const tiers = grant?.sponsorTierIds;
  if (tiers === "all" || (Array.isArray(tiers) && tiers.every((tier) => typeof tier === "string"))) {
    job.grantSponsorSharing = { sponsorTierIds: tiers as string[] | "all" };
    // The submit-time reference the grant must be newer than (r4695585866,
    // r4696104292); a missing or unreadable one is left out, so any
    // sponsor-sharing answer stands over it.
    const before = grant?.sharingBefore;
    if (before === null) job.grantSponsorSharing.sharingBefore = null;
    else if (typeof before === "string" && !Number.isNaN(Date.parse(before))) {
      job.grantSponsorSharing.sharingBefore = before;
    }
  }
  if (choicesBefore === null) return { ...job, choicesBefore: null };
  if (typeof choicesBefore === "string" && !Number.isNaN(Date.parse(choicesBefore))) {
    return { ...job, choicesBefore };
  }
  // Absent or unreadable: no reference, so the opt-out is always recorded.
  return job;
}

export const badgeScanOptOutRetry = inngest.createFunction(
  {
    id: "badge-scan-opt-out-retry",
    triggers: { event: BADGE_SCAN_OPT_OUT_RETRY_EVENT },
    retries: BADGE_SCAN_OPT_OUT_RETRIES,
    onFailure: async ({ event, error }) =>
      reportRetryLost((event as { data?: { event?: { data?: unknown } } }).data?.event?.data, error),
  },
  async ({ event, step }) => runBadgeScanOptOutRetry(step as unknown as BadgeScanRetryStep, event.data)
);

/**
 * The job: the opt-out first, then any grant made beside it. A failed write
 * in either step throws out of the run, so Inngest retries that step; the
 * opt-out step's result is memoized and is not written again.
 */
export async function runBadgeScanOptOutRetry(step: BadgeScanRetryStep, data: unknown) {
  const job = lostOptOutFromUnknown(data);
  if (!job) return { skipped: true as const, reason: "missing_fields" };
  const result = await step.run("record-opt-out", () => recordLostBadgeScanOptOut(job));
  if (!job.grantSponsorSharing || (result !== "recorded" && result !== "superseded")) return { result };
  const grant = await step.run("record-sponsor-grant", async () => {
    try {
      return await recordLostSponsorGrant(job);
    } catch (error) {
      throw new SponsorGrantStepError(error);
    }
  });
  return { result, grant };
}

/**
 * onFailure: a step ran out of retries. Only the grant step's error reports
 * SPONSOR_GRANT_LOST; any other failure, an unrecognized one included, is
 * treated as a lost opt-out.
 */
export function reportRetryLost(data: unknown, error: unknown): void {
  if (error instanceof Error && error.name === "SponsorGrantStepError") {
    reportSponsorGrantLost(data, error);
    return;
  }
  reportBadgeScanOptOutLost(data, error);
}

function reportSponsorGrantLost(data: unknown, error: Error): void {
  const job = lostOptOutFromUnknown(data);
  log.error("SPONSOR_GRANT_LOST: a sponsor-sharing grant from registration was not recorded after every retry; the badge-scan opt-out is recorded", {
    code: "SPONSOR_GRANT_LOST",
    registrationId: job?.registrationId ?? null,
    eventId: job?.eventId ?? null,
    errorName: error.cause instanceof Error ? error.cause.name : "unknown",
  });
}

/** The opt-out step ran out of retries. */
export function reportBadgeScanOptOutLost(data: unknown, error: unknown): void {
  const job = lostOptOutFromUnknown(data);
  log.error("BADGE_SCAN_OPT_OUT_LOST: a badge-scan opt-out from registration was not recorded after every retry", {
    code: "BADGE_SCAN_OPT_OUT_LOST",
    registrationId: job?.registrationId ?? null,
    eventId: job?.eventId ?? null,
    // The grant only follows a recorded opt-out, so it was dropped too and
    // needs recording by hand once the opt-out is.
    sponsorGrantDropped: Boolean(job?.grantSponsorSharing),
    errorName: error instanceof Error ? error.name : "unknown",
  });
}
