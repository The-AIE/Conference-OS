'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { normalizeAnalyticsId } from "@/lib/analytics-ids";
import { validateCustomHeadScripts } from "@/lib/security-headers";

export async function updateTracking(
  eventId: string,
  data: {
    gaMeasurementId: string | null;
    metaPixelId: string | null;
    linkedinPartnerId: string | null;
    customHeadScripts: string | null;
  }
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireEventPermission("event:manage", { eventId });

  const customCheck = validateCustomHeadScripts(data.customHeadScripts);
  if (!customCheck.ok) {
    return customCheck;
  }

  const updated = await prisma.event.update({
    where: { id: eventId },
    data: {
      // Analytics ids reach inline script bodies on public event pages, so
      // only vendor-shaped values are persisted (see @/lib/analytics-ids).
      gaMeasurementId: normalizeAnalyticsId(
        "gaMeasurementId",
        data.gaMeasurementId
      ),
      metaPixelId: normalizeAnalyticsId("metaPixelId", data.metaPixelId),
      linkedinPartnerId: normalizeAnalyticsId(
        "linkedinPartnerId",
        data.linkedinPartnerId
      ),
      customHeadScripts: data.customHeadScripts,
    },
  });

  revalidatePath(`/organizer/events/${updated.slug}/settings`);
  revalidatePath(`/${updated.slug}`);
  return { ok: true };
}

// ─── KNOWLEDGE BASE (FAQ) ──────────────────────────────────
// These items are the editable knowledge the AI support agent draws on, and
// they also power any public FAQ list. Only published items reach the agent.

export async function createFaqItem(
  eventId: string,
  data: {
    question: string;
    answer: string;
    category: string | null;
    displayOrder: number;
    isPublished: boolean;
  }
) {
  await requireEventPermission("event:manage", { eventId });

  const faqItem = await prisma.faqItem.create({
    data: { eventId, ...data },
  });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });

  if (event) {
    revalidatePath(`/organizer/events/${event.slug}/settings`);
  }

  return faqItem;
}

export async function updateFaqItem(
  faqItemId: string,
  data: Partial<{
    question: string;
    answer: string;
    category: string | null;
    displayOrder: number;
    isPublished: boolean;
  }>
) {
  await requireEventPermission("event:manage", { resource: "faqItem", id: faqItemId });

  const faqItem = await prisma.faqItem.update({
    where: { id: faqItemId },
    data,
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${faqItem.event.slug}/settings`);
  return faqItem;
}

export async function deleteFaqItem(faqItemId: string) {
  await requireEventPermission("event:manage", { resource: "faqItem", id: faqItemId });

  const faqItem = await prisma.faqItem.delete({
    where: { id: faqItemId },
    include: { event: { select: { slug: true } } },
  });

  revalidatePath(`/organizer/events/${faqItem.event.slug}/settings`);
  return faqItem;
}

/**
 * #1464: best-effort expire+cancel of open single-ticket checkout sessions
 * when demo mode turns on. Group-order seats are excluded (see #1569).
 *
 * Cancel each registration BEFORE expiring its Stripe session, and only
 * expire when the cancel actually took effect (round-4 review finding):
 * re-checking demoMode at write time (not the value this call started
 * with) stops a concurrent toggle-OFF from cancelling a registration
 * that is legitimately PENDING again, but the two calls are still
 * separate requests — doing the DB transition FIRST and gating the
 * Stripe call on its result means a toggle-OFF that lands between the
 * findMany and here leaves BOTH the registration PENDING and its
 * checkout session untouched, instead of leaving the registration
 * correctly PENDING but its still-valid session irreversibly expired.
 *
 * Not exported: "use server" modules may only export async functions, and
 * this is an internal step of updateDemoMode, not an action.
 */
