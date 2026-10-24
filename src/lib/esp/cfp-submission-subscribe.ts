/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Push a new CFP submitter onto the deployment Beehiiv publication and
 * tag them (#2309).
 *
 * Never throws. The CFP action schedules this with `after()` so the
 * Beehiiv round trips cannot delay the response. Replays must not call it.
 *
 * Existing subscribers are tagged with `applyTag` (POST one tag). Do not
 * `updateContact({ tags })`: Beehiiv's subscription PATCH replaces the
 * tag array and would drop tags the person already has.
 */

import { createLogger } from "@/lib/logger";
import { prisma } from "@/lib/db";
import { getEspProvider } from "@/lib/esp/index";
import { resolveCfpSubmissionTags } from "@/lib/esp/cfp-submission-tags";
import { resolveEspBinding } from "@/lib/site-integration-settings";
import {
  normalizeEmailAddress,
  normalizeVerifiedEmails,
} from "@/lib/identity/verified-emails";

const log = createLogger("cfp-submission-subscribe");

/** Same EventIntegration row `syncRegistration` reads for Beehiiv config. */
const BEEHIIV_INTEGRATION_ID = "beehiiv";

/**
 * Fail closed. A signed-in caller can type someone else's address on the
 * proposal; that address is not consent to subscribe them.
 */
const UNVERIFIED_ACCOUNT_EMAIL =
  "submission email is not a verified email of the submitting account";

function submissionEmailIsVerifiedAccount(
  submissionEmail: string,
  verifiedAccountEmails: readonly string[] | null | undefined,
): boolean {
  const email = normalizeEmailAddress(submissionEmail);
  if (!email || !verifiedAccountEmails || verifiedAccountEmails.length === 0) {
    return false;
  }
  return normalizeVerifiedEmails(verifiedAccountEmails).includes(email);
}

export type CfpEspSubscribeStatus =
  | "pushed"
  | "tagged-existing"
  | "skipped"
  | "failed";

export async function subscribeCfpSubmitterToEsp(input: {
  submissionId: string;
  /** Verified addresses on the account that submitted. Empty or absent skips. */
  verifiedAccountEmails?: readonly string[] | null;
}): Promise<{ status: CfpEspSubscribeStatus; reason?: string }> {
  let eventSlug: string | undefined;
  try {
    const submission = await prisma.cfpSubmission.findUnique({
      where: { id: input.submissionId },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        organization: true,
        jobTitle: true,
        event: {
          select: {
            id: true,
            slug: true,
            name: true,
            startDate: true,
            timezone: true,
            espProvider: true,
            espListId: true,
            espEnabled: true,
          },
        },
      },
    });

    if (!submission) {
      return { status: "skipped", reason: "submission not found" };
    }

    eventSlug = submission.event.slug;

    if (
      !submissionEmailIsVerifiedAccount(
        submission.email,
        input.verifiedAccountEmails,
      )
    ) {
      return { status: "skipped", reason: UNVERIFIED_ACCOUNT_EMAIL };
    }

    const binding = await resolveEspBinding({
      eventFallback: {
        espEnabled: submission.event.espEnabled,
        espProvider: submission.event.espProvider,
        espListId: submission.event.espListId,
      },
    });

    if (!binding.espEnabled || !binding.espProvider || !binding.espListId) {
      return { status: "skipped", reason: "ESP not configured" };
    }
    if (binding.espProvider !== "BEEHIIV") {
      return { status: "skipped", reason: "ESP provider is not Beehiiv" };
    }

    // Pass the resolved list id through. Omitting it makes the provider
    // read its legacy env var and ignore the site binding (see getEspProvider).
    const provider = await getEspProvider(binding.espProvider, binding.espListId);
    if (!provider) {
      return { status: "skipped", reason: "ESP provider not available" };
    }

    const integration = await prisma.eventIntegration.findUnique({
      where: {
        eventId_integrationId: {
          eventId: submission.event.id,
          integrationId: BEEHIIV_INTEGRATION_ID,
        },
      },
      select: { config: true },
    });
    const storedTags = readConfigKey(integration?.config, "cfpSubmissionTags");
    const tags = resolveCfpSubmissionTags(
      storedTags,
      submission.event.startDate,
      submission.event.timezone,
    );

    const existing = await provider.getContact(submission.email);
    if (!existing) {
      await provider.addContact({
        email: submission.email,
        firstName: submission.firstName,
        lastName: submission.lastName,
        organization: submission.organization || "",
        jobTitle: submission.jobTitle || "",
        eventSlug: submission.event.slug,
        tags,
      });
      return { status: "pushed" };
    }

    for (const tag of tags) {
      await provider.applyTag(existing.externalId, tag);
    }
    return { status: "tagged-existing" };
  } catch (error) {
    // Name only. error.message and error.stack can carry provider bodies
    // (tokens, bearer secrets). The slug and submission id identify the row.
    const safeReason = error instanceof Error ? error.name : "unknown error";
    log.error("Failed to subscribe CFP submitter to ESP", safeReason, {
      eventSlug,
      submissionId: input.submissionId,
    });
    return { status: "failed", reason: safeReason };
  }
}

function readConfigKey(config: unknown, key: string): unknown {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return undefined;
  }
  return (config as Record<string, unknown>)[key];
}
