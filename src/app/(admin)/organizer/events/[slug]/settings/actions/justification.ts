'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { actionFailure, isAppError } from "@/lib/errors";
import { requireEventPermission } from "@/lib/event-permission";
import { prisma } from "@/lib/db";
import { isNextControlFlowError } from "@/lib/next-control-flow";
import { settingsWriteFailure } from "../action-result";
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
  try { await requireEventPermission("event:manage", { eventId }); }
  catch (error) {
    if (!isNextControlFlowError(error) && isAppError(error) && ['ERR_AUTH_001', 'ERR_AUTH_002', 'ERR_AUTH_003', 'ERR_AUTH_004'].includes(error.code)) return actionFailure(error.code);
    throw error;
  }

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true },
  });
  if (!event) return actionFailure('ERR_API_002');

  const { parseValueBullets } = await import(
    '@/lib/justification-letter'
  );

  // Normalize through the same pure parser the renderer uses, so what an
  // organizer saves is exactly what the letter will show.
  const valueBullets = parseValueBullets(data.valueBullets);

  if ([data.roiHourlyRate, data.roiHoursSavedPerWeek].some(value => value != null && Number.isFinite(value) && Math.round(value) > 100_000)) return actionFailure('ERR_API_012');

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

  const saved = await prisma.eventJustificationConfig.upsert({
    where: { eventId },
    create: { eventId, ...payload },
    update: payload,
  }).catch(settingsWriteFailure);
  if (saved && 'ok' in saved) return saved;

  revalidatePath(`/organizer/events/${event.slug}/settings`);
  revalidatePath(`/events/${event.slug}/convince-your-boss`);
  return { success: true };
}
