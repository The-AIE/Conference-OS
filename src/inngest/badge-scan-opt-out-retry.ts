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
 * The step throws on a failed write, so Inngest retries it with backoff
 * until it lands. When retries run out, onFailure logs the
 * BADGE_SCAN_OPT_OUT_LOST code that operations alert on, so the opt-out can
 * be recorded by hand. The event carries ids, timestamps and a digest of the
 * holder's email only; the job reads the email from the registration. A
 * sponsor-sharing grant made beside the opt-out is recorded in its own step
 * once the opt-out has landed (#329 r4691119680).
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

/** Inngest's ceiling; with its backoff this spans days, not minutes. */
const BADGE_SCAN_OPT_OUT_RETRIES = 20;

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
  const tiers = (grantSponsorSharing as { sponsorTierIds?: unknown } | null | undefined)?.sponsorTierIds;
  if (tiers === "all" || (Array.isArray(tiers) && tiers.every((tier) => typeof tier === "string"))) {
    job.grantSponsorSharing = { sponsorTierIds: tiers as string[] | "all" };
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
    onFailure: async ({ event, error }) => {
      const job = lostOptOutFromUnknown(
        (event as { data?: { event?: { data?: unknown } } }).data?.event?.data
      );
      log.error("BADGE_SCAN_OPT_OUT_LOST: a badge-scan opt-out from registration was not recorded after every retry", {
        code: "BADGE_SCAN_OPT_OUT_LOST",
        registrationId: job?.registrationId ?? null,
        eventId: job?.eventId ?? null,
        errorName: error instanceof Error ? error.name : "unknown",
      });
    },
  },
  async ({ event, step }) => {
    const job = lostOptOutFromUnknown(event.data);
    if (!job) return { skipped: true as const, reason: "missing_fields" };
    const result = await step.run("record-opt-out", () => recordLostBadgeScanOptOut(job));
    if (!job.grantSponsorSharing || (result !== "recorded" && result !== "superseded")) return { result };
    const grant = await step.run("record-sponsor-grant", () => recordLostSponsorGrant(job));
    return { result, grant };
  }
);
