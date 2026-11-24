'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { customDomainChallengeHostname, customDomainTxtRecordValue, normalizeCustomDomain, verifyCustomDomainDns } from "@/lib/custom-domain";

export type CustomDomainSettingsDto = {
  customDomain: string | null;
  /** Domain the organizer is about to verify (not stored until verified). */
  challengeHostname: string | null;
  txtRecordValue: string | null;
};

export async function getCustomDomainChallenge(
  eventId: string,
  domainInput: string,
): Promise<
  | { success: true; domain: string; challengeHostname: string; txtRecordValue: string }
  | { success: false; error: string }
> {
  await requireEventPermission("event:manage", { eventId });
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true },
  });
  if (!event) return { success: false, error: 'Event not found' };

  const domain = normalizeCustomDomain(domainInput);
  if (!domain) {
    return {
      success: false,
      error: 'Enter a valid hostname (e.g. conference.example.com), without https://',
    };
  }

  const taken = await prisma.event.findFirst({
    where: { customDomain: domain, NOT: { id: eventId } },
    select: { id: true },
  });
  if (taken) {
    return { success: false, error: 'That domain is already assigned to another event' };
  }

  return {
    success: true,
    domain,
    challengeHostname: customDomainChallengeHostname(domain),
    txtRecordValue: customDomainTxtRecordValue(eventId, domain),
  };
}

/**
 * Verify DNS TXT ownership, then store Event.customDomain (or clear when empty).
 */

export async function verifyAndSetCustomDomain(
  eventId: string,
  domainInput: string | null,
): Promise<
  | { success: true; customDomain: string | null }
  | { success: false; error: string }
> {
  await requireEventPermission("event:manage", { eventId });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) return { success: false, error: 'Event not found' };

  // Clear
  if (domainInput == null || domainInput.trim() === '') {
    await prisma.event.update({
      where: { id: eventId },
      data: { customDomain: null },
    });
    revalidatePath(`/organizer/events/${event.slug}/settings`);
    revalidatePath(`/events/${event.slug}`);
    revalidatePath('/sitemap.xml');
    return { success: true, customDomain: null };
  }

  const domain = normalizeCustomDomain(domainInput);
  if (!domain) {
    return {
      success: false,
      error: 'Enter a valid hostname (e.g. conference.example.com), without https://',
    };
  }

  const taken = await prisma.event.findFirst({
    where: { customDomain: domain, NOT: { id: eventId } },
    select: { id: true },
  });
  if (taken) {
    return { success: false, error: 'That domain is already assigned to another event' };
  }

  const dns = await verifyCustomDomainDns(eventId, domain);
  if (!dns.ok) {
    return { success: false, error: dns.reason };
  }

  await prisma.event.update({
    where: { id: eventId },
    data: { customDomain: domain },
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  revalidatePath(`/events/${event.slug}`);
  revalidatePath('/sitemap.xml');
  return { success: true, customDomain: domain };
}

// ─── EMBEDS (#137) ─────────────────────────────────────────
