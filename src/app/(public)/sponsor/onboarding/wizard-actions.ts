"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from "next/cache";
import { requirePageActor } from "@/lib/auth";
import type { IdentityActor } from "@/lib/identity/types";
import type { Prisma } from "@prisma/client";
import { createLogger } from "@/lib/logger";
import { type LegacyEvidence, SponsorContactScopeError, withSponsorContactTransaction } from "@/lib/sponsor-contact-revocation";
import { isPrismaSerializationConflict } from "@/lib/prisma-retry";
import {
  addOrgPartnerContact,
  deleteOrgPartnerContact,
  updateOrgPartnerContact,
} from "@/lib/org-partner-contacts";
import { normalizeOptionalHttpUrl } from "@/lib/url-validation";
import { recordActivity } from "@/lib/activity-write-server";
import { ACTIVITY_EVENT_NAMES } from "@/lib/activity-write";
import {
  isWizardStep,
  nextWizardStep,
  type PartnerOnboardingStep,
} from "@/lib/partner-onboarding-core";
import { requireBoundInvite, saveWizardStep } from "@/lib/partner-onboarding-server";

type ActionResult = { success: boolean; error?: string; warning?: string | null };

const log = createLogger("sponsor-onboarding");

const SIGN_IN_ERROR = "Sign in to continue onboarding.";

function contactParent(invite: { sponsorId: string; eventSponsorId: string | null }) {
  if (!invite.eventSponsorId) throw new Error("Missing sponsorship");
  return { kind: "sponsor" as const, id: invite.sponsorId, wizardEventSponsorId: invite.eventSponsorId };
}

async function boundAction(
  inviteId: string,
  actor: IdentityActor,
  run: (access: Extract<Awaited<ReturnType<typeof requireBoundInvite>>, { ok: true }>, tx: Prisma.TransactionClient, proof?: LegacyEvidence) => Promise<ActionResult>,
  complete = false,
): Promise<ActionResult> {
  try {
    const result = await withSponsorContactTransaction(async (tx, proof) => {
      const access = await requireBoundInvite(inviteId, actor, tx);
      return access.ok ? run(access, tx, proof) : { success: false, error: access.error };
    });
    if (result.success) {
      revalidatePath(`/sponsor/onboarding/${inviteId}`);
      if (complete) revalidatePath("/sponsor");
    }
    return result;
  } catch (error) {
    if (error instanceof SponsorContactScopeError) return { success: false, error: error.message };
    // Error names and messages can contain subject data; log only fixed classifications.
    log.warn("Onboarding action failed", {
      errorClass: isPrismaSerializationConflict(error) ? "SerializationConflict" : error instanceof Error ? "Error" : "Unknown",
    });
    // Fail closed on a concurrent revocation or database failure.
    return { success: false, error: "This onboarding session is unavailable." };
  }
}

export async function saveOnboardingProfileAction(
  inviteId: string,
  input: { companyName: string; website: string; description: string }
): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(() => null);
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  return boundAction(inviteId, actor, async (access, tx) => {
    const companyName = input.companyName.trim();
    if (!companyName || companyName.length > 120) {
      return { success: false, error: "Enter a company name (max 120 characters)." };
    }

    let website: string | null = null;
    try {
      website =
        input.website.trim() === ""
          ? null
          : normalizeOptionalHttpUrl(input.website, { label: "Website" });
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Enter a valid website URL.",
      };
    }

    await tx.sponsor.update({
      where: { id: access.invite.sponsorId },
      data: {
        companyName,
        website,
        description: input.description.trim() || null,
      },
    });
    await saveWizardStep(inviteId, "contacts", tx);
    return { success: true };
  });
}

export async function addOnboardingContactAction(
  inviteId: string,
  input: { name: string; email: string; role: string; isPrimary: boolean }
): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(() => null);
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  return boundAction(inviteId, actor, async (access, tx, proof) => {
    const result = await addOrgPartnerContact(
      contactParent(access.invite),
      input, tx, proof
    );
    return { success: true, warning: result.warning };
  });
}

export async function updateOnboardingContactAction(
  inviteId: string,
  contactId: string,
  input: { name: string; email: string; role: string; isPrimary: boolean }
): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(() => null);
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  return boundAction(inviteId, actor, async (access, tx, proof) => {
    const result = await updateOrgPartnerContact(
      contactParent(access.invite),
      contactId,
      input, tx, proof
    );
    return { success: true, warning: result.warning };
  });
}

export async function deleteOnboardingContactAction(
  inviteId: string,
  contactId: string
): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(() => null);
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  return boundAction(inviteId, actor, async (access, tx, proof) => {
    await deleteOrgPartnerContact(
      contactParent(access.invite),
      contactId, tx, proof
    );
    return { success: true };
  });
}

export async function saveOnboardingLogoAction(
  inviteId: string,
  logoUrl: string
): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(() => null);
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  return boundAction(inviteId, actor, async (access, tx) => {
    let normalized: string | null = null;
    try {
      normalized =
        logoUrl.trim() === ""
          ? null
          : normalizeOptionalHttpUrl(logoUrl, { label: "Logo URL", kind: "image" });
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Enter a valid image URL.",
      };
    }

    await tx.sponsor.update({
      where: { id: access.invite.sponsorId },
      data: { logoUrl: normalized },
    });
    if (access.invite.eventSponsorId) {
      await tx.eventSponsor.update({
        where: { id: access.invite.eventSponsorId },
        data: { logoUrl: normalized },
      });
    }
    await saveWizardStep(inviteId, "review", tx);
    return { success: true };
  });
}

export async function advanceOnboardingStepAction(
  inviteId: string,
  from: PartnerOnboardingStep
): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(() => null);
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  return boundAction(inviteId, actor, async (access, tx) => {
    if (!isWizardStep(from)) {
      return { success: false, error: "Unknown onboarding step." };
    }
    const next = nextWizardStep(from);
    await saveWizardStep(inviteId, next, tx);
    return { success: true };
  });
}

export async function completeOnboardingAction(inviteId: string): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(() => null);
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  return boundAction(inviteId, actor, async (access, tx) => {
    await saveWizardStep(inviteId, "complete", tx);
    if (access.invite.eventSponsor?.eventId) {
      await recordActivity({
        eventId: access.invite.eventSponsor.eventId,
        name: ACTIVITY_EVENT_NAMES.sponsorOnboardingCompleted,
        summary: "Partner onboarding completed",
        subject: { kind: "sponsor", id: access.invite.sponsorId },
        actorType: "HUMAN",
        actorId: access.user.id,
      }, tx, { transactional: true });
    }
    return { success: true };
  }, true);
}
