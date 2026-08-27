'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { computePaidPromoRoi, upsertSpendSnapshots } from "@/lib/promotions/attribution-server";
import { fetchAllChannelPerformance } from "@/lib/promotions/spend";
import type { ChannelRoiRow } from "@/lib/promotions/attribution";

export type SyncPromoSpendResult =
  | {
      success: true;
      written: number;
      degraded: Array<{ provider: string; reason?: string }>;
      byChannel: ChannelRoiRow[];
      notes: string[];
    }
  | { success: false; error: string };

/**
 * Attempt live spend pulls from configured channel providers and upsert any
 * snapshots into PromoChannelPerformance. Always safe when providers degrade —
 * attribution still shows UTM registrations without spend.
 */

export async function syncPromoChannelSpend(input: {
  eventId: string;
  slug: string;
}): Promise<SyncPromoSpendResult> {
  await requireAdmin();

  const event = await prisma.event.findFirst({
    where: { id: input.eventId, slug: input.slug },
    select: { id: true, timezone: true },
  });
  if (!event) {
    return { success: false, error: 'Event not found.' };
  }

  const through = new Date();
  const from = new Date(through.getTime() - 30 * 24 * 60 * 60 * 1000);

  const live = await fetchAllChannelPerformance({
    eventId: event.id,
    eventSlug: input.slug,
    range: { from, through },
  });

  // Persist per-day only when providers return real snapshots. Degraded empty
  // results intentionally write nothing so UI keeps "missing spend" honesty.
  let written = 0;
  if (live.snapshots.length > 0) {
    // Bucket by UTC day so multi-day pulls land on the correct metricDate.
    const byDay = new Map<string, typeof live.snapshots>();
    for (const snap of live.snapshots) {
      // Providers that do not yet stamp dates are stored on "today".
      const dayKey = through.toISOString().slice(0, 10);
      const list = byDay.get(dayKey) ?? [];
      list.push(snap);
      byDay.set(dayKey, list);
    }
    for (const [day, snaps] of byDay) {
      const [y, m, d] = day.split('-').map(Number);
      const metricDate = new Date(Date.UTC(y, m - 1, d));
      // Prefer the first non-stub provider label on the batch.
      const provider =
        live.results.find((r) => !r.degraded || r.snapshots.length > 0)
          ?.provider ?? 'manual';
      written += await upsertSpendSnapshots(prisma, {
        eventId: event.id,
        metricDate,
        provider,
        snapshots: snaps,
      });
    }
  }

  const roi = await computePaidPromoRoi({
    eventId: event.id,
    timezone: event.timezone || 'America/New_York',
    touch: 'last',
  });

  revalidatePath(`/organizer/events/${input.slug}/promotions`);

  return {
    success: true,
    written,
    degraded: live.degradedProviders,
    byChannel: roi.byChannel,
    notes: [
      ...roi.notes,
      ...live.degradedProviders
        .map((d) => d.reason)
        .filter((r): r is string => Boolean(r)),
    ],
  };
}
