"use server";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { isPartnerOnboardingWizardEnabled } from "@/lib/partner-onboarding-core";
import {
  issuePartnerOnboardingInvite,
} from "@/lib/partner-onboarding-server";

export type InvitePartnerResult = {
  success: boolean;
  error?: string;
  expiresAt?: string;
};

export async function invitePartnerToOnboardingAction(
  slug: string,
  eventSponsorId: string,
  email?: string
): Promise<InvitePartnerResult> {
  if (!isPartnerOnboardingWizardEnabled()) {
    return { success: false, error: "Partner onboarding is turned off." };
  }

  await requireEventPermission("event:manage", { eventSlug: slug });
  const user = await getCurrentUser();
  if (!user) {
    return { success: false, error: "Sign in as an organizer to send invites." };
  }

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });
  if (!event) {
    return { success: false, error: "Event not found." };
  }

  const eventSponsor = await prisma.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId: event.id },
    include: {
      sponsor: {
        select: {
          id: true,
          contactEmail: true,
          contacts: { where: { isPrimary: true }, take: 1, select: { email: true } },
        },
      },
    },
  });
  if (!eventSponsor) {
    return { success: false, error: "Sponsorship not found for this event." };
  }

  const targetEmail =
    email?.trim() ||
    eventSponsor.sponsor.contacts[0]?.email ||
    eventSponsor.sponsor.contactEmail;

  const result = await issuePartnerOnboardingInvite({
    sponsorId: eventSponsor.sponsor.id,
    eventSponsorId: eventSponsor.id,
    email: targetEmail,
    issuedByUserId: user.id,
  });

  if (!result.ok) {
    return { success: false, error: result.message };
  }

  revalidatePath(`/organizer/events/${slug}/sponsorship`);
  return { success: true, expiresAt: result.expiresAt.toISOString() };
}
