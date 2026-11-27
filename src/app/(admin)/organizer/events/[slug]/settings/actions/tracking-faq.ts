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
 * The lifecycle action cancels single-ticket registrations before expiring Stripe sessions,
 * rechecking demoMode at the database write and excluding group seats for their separate sweep.
 * Only a successful cancellation may trigger expiration so a concurrent toggle-off cannot
 * invalidate a legitimately pending checkout.
 */
