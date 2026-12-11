'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { settingsRefusal } from "@/lib/settings-contract";
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { revalidatePath } from "next/cache";

export interface EventJustificationConfigUpdateInput {
  enabled: boolean;
  valueBullets: string[];
  roiHourlyRate: number | null;
  roiHoursSavedPerWeek: number | null;
  showRoiMath: boolean;
  showKnowledgeShare: boolean;
  receiptLine: string | null;
  introOverride: string | null;
  closingOverride: string | null;
}

/**
 * Upsert the per-event justification-letter config. Only persuasion copy lives
 * here — dates, venue, price, and the early-bird deadline are derived from
 * Event/TicketType at render time and are deliberately NOT settable.
 */

export async function updateEventJustificationConfig(
  eventId: string,
  data: EventJustificationConfigUpdateInput
) {
  await requireEventPermission("event:manage", { eventId });

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) {
    throw new Error('Event not found');
  }

  const { MAX_VALUE_BULLETS, parseValueBullets } = await import(
    '@/lib/justification-letter'
  );

  // Normalize through the same pure parser the renderer uses, so what an
  // organizer saves is exactly what the letter will show.
  const valueBullets = parseValueBullets(data.valueBullets);
  if (Array.isArray(data.valueBullets) && data.valueBullets.filter(value => typeof value === 'string' && value.trim()).length > MAX_VALUE_BULLETS) {
    return settingsRefusal('bullets');
  }

  if ([data.roiHourlyRate, data.roiHoursSavedPerWeek].some(value => value != null && Number.isFinite(value) && Math.round(value) > 100_000)) return settingsRefusal('roi');

  const positiveIntOrNull = (value: number | null) => {
    if (value == null || !Number.isFinite(value)) return null;
    const rounded = Math.round(value);
    if (rounded <= 0) return null;
    return rounded;
  };

  const emptyToNull = (value: string | null | undefined) => {
    const t = (value ?? '').trim();
    return t.length > 0 ? t : null;
  };

  const payload = {
    enabled: Boolean(data.enabled),
    valueBullets,
    roiHourlyRate: positiveIntOrNull(data.roiHourlyRate),
    roiHoursSavedPerWeek: positiveIntOrNull(data.roiHoursSavedPerWeek),
    showRoiMath: Boolean(data.showRoiMath),
    showKnowledgeShare: Boolean(data.showKnowledgeShare),
    receiptLine: emptyToNull(data.receiptLine),
    introOverride: emptyToNull(data.introOverride),
    closingOverride: emptyToNull(data.closingOverride),
  };

  await prisma.eventJustificationConfig.upsert({
    where: { eventId },
    create: { eventId, ...payload },
    update: payload,
  });

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  revalidatePath(`/events/${event.slug}/convince-your-boss`);
  return { success: true };
}
