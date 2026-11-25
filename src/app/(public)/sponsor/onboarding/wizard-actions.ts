"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from "next/cache";
import { requirePageActor } from "@/lib/auth";
import type { IdentityActor } from "@/lib/identity/types";
import { prisma } from "@/lib/db";
import {
  addOrgPartnerContact,
  deleteOrgPartnerContact,
  updateOrgPartnerContact,
} from "@/lib/org-partner-contacts";
import { normalizeOptionalHttpUrl } from "@/lib/url-validation";
import { recordActivity } from "@/lib/activity-write-server";
import { ACTIVITY_EVENT_NAMES } from "@/lib/activity-write";
import {
  decideRedeem,
  isWizardStep,
  nextWizardStep,
  type PartnerOnboardingStep,
} from "@/lib/partner-onboarding-core";
import { loadOnboardingWizard, saveWizardStep } from "@/lib/partner-onboarding-server";

type ActionResult = { success: boolean; error?: string; warning?: string | null };

const SIGN_IN_ERROR = "Sign in to continue onboarding.";

async function requireBoundInvite(inviteId: string, user: IdentityActor) {
  const invite = await loadOnboardingWizard(inviteId);
  if (!invite) {
    return { ok: false as const, error: "This onboarding session was not found." };
  }
  const decision = decideRedeem({
    invite: {
      status: invite.status,
      email: invite.email,
      sponsorId: invite.sponsorId,
      expiresAt: invite.expiresAt,
    },
    sessionEmail: user.email,
    sessionPresent: true,
    now: new Date(),
    ticketPresented: false,
  });
  if (!decision.ok) {
    return { ok: false as const, error: decision.message };
  }
  if (user.role !== "sponsor" && user.role !== "admin") {
    return { ok: false as const, error: "This session cannot open partner onboarding." };
  }
  return { ok: true as const, user, invite };
}

export async function saveOnboardingProfileAction(
  inviteId: string,
  input: { companyName: string; website: string; description: string }
): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(
    () => null
  );
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  const access = await requireBoundInvite(inviteId, actor);
  if (!access.ok) return { success: false, error: access.error };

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

  await prisma.sponsor.update({
    where: { id: access.invite.sponsorId },
    data: {
      companyName,
      website,
      description: input.description.trim() || null,
    },
  });
  await saveWizardStep(inviteId, "contacts");
  revalidatePath(`/sponsor/onboarding/${inviteId}`);
  return { success: true };
}

export async function addOnboardingContactAction(
  inviteId: string,
  input: { name: string; email: string; role: string; isPrimary: boolean }
): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(
    () => null
  );
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  const access = await requireBoundInvite(inviteId, actor);
  if (!access.ok) return { success: false, error: access.error };
  try {
    const result = await addOrgPartnerContact(
      { kind: "sponsor", id: access.invite.sponsorId },
      input
    );
    revalidatePath(`/sponsor/onboarding/${inviteId}`);
    return { success: true, warning: result.warning };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Could not add contact.",
    };
  }
}

export async function updateOnboardingContactAction(
  inviteId: string,
  contactId: string,
  input: { name: string; email: string; role: string; isPrimary: boolean }
): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(
    () => null
  );
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  const access = await requireBoundInvite(inviteId, actor);
  if (!access.ok) return { success: false, error: access.error };
  try {
    const result = await updateOrgPartnerContact(
      { kind: "sponsor", id: access.invite.sponsorId },
      contactId,
      input
    );
    revalidatePath(`/sponsor/onboarding/${inviteId}`);
    return { success: true, warning: result.warning };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Could not update contact.",
    };
  }
}

export async function deleteOnboardingContactAction(
  inviteId: string,
  contactId: string
): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(
    () => null
  );
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  const access = await requireBoundInvite(inviteId, actor);
  if (!access.ok) return { success: false, error: access.error };
  try {
    await deleteOrgPartnerContact(
      { kind: "sponsor", id: access.invite.sponsorId },
      contactId
    );
    revalidatePath(`/sponsor/onboarding/${inviteId}`);
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Could not remove contact.",
    };
  }
}

export async function saveOnboardingLogoAction(
  inviteId: string,
  logoUrl: string
): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(
    () => null
  );
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  const access = await requireBoundInvite(inviteId, actor);
  if (!access.ok) return { success: false, error: access.error };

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

  await prisma.sponsor.update({
    where: { id: access.invite.sponsorId },
    data: { logoUrl: normalized },
  });
  if (access.invite.eventSponsorId) {
    await prisma.eventSponsor.update({
      where: { id: access.invite.eventSponsorId },
      data: { logoUrl: normalized },
    });
  }
  await saveWizardStep(inviteId, "review");
  revalidatePath(`/sponsor/onboarding/${inviteId}`);
  return { success: true };
}

export async function advanceOnboardingStepAction(
  inviteId: string,
  from: PartnerOnboardingStep
): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(
    () => null
  );
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  const access = await requireBoundInvite(inviteId, actor);
  if (!access.ok) return { success: false, error: access.error };
  if (!isWizardStep(from)) {
    return { success: false, error: "Unknown onboarding step." };
  }
  const next = nextWizardStep(from);
  await saveWizardStep(inviteId, next);
  revalidatePath(`/sponsor/onboarding/${inviteId}`);
  return { success: true };
}

export async function completeOnboardingAction(inviteId: string): Promise<ActionResult> {
  const actor = await requirePageActor(`/sponsor/onboarding/${inviteId}`).catch(
    () => null
  );
  if (!actor) return { success: false, error: SIGN_IN_ERROR };
  const access = await requireBoundInvite(inviteId, actor);
  if (!access.ok) return { success: false, error: access.error };
  await saveWizardStep(inviteId, "complete");
  if (access.invite.eventSponsor?.eventId) {
    await recordActivity({
      eventId: access.invite.eventSponsor.eventId,
      name: ACTIVITY_EVENT_NAMES.sponsorOnboardingCompleted,
      summary: `${access.invite.sponsor.companyName} finished partner onboarding`,
      subject: { kind: "sponsor", id: access.invite.sponsorId },
      actorType: "HUMAN",
      actorId: access.user.id,
    });
  }
  revalidatePath(`/sponsor/onboarding/${inviteId}`);
  revalidatePath("/sponsor");
  return { success: true };
}
