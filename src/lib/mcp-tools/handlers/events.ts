/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db";
import { planEventDateChange, readEventDatePatch, resolveEventDates } from "../../event-date-change";
import { type McpAuthContext } from "../../mcp-acl";
import { withSerializableRetry } from "../../prisma-retry";
import { invalidatePublicTicketRemainingCounts } from "../../public-ticket-remaining-cache";
import { audit, buildPatch, EVENT_STATUSES, optDate, reqStr, str } from "../_shared";
import { revalidateEventPage } from "./page-config";

// ═════════════════════════════════════════════════════════
//  EVENT-ADMIN TOOLS  (tier: event)
// ═════════════════════════════════════════════════════════

export async function updateEvent(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const evId = eventId ?? reqStr(params, "eventId");
  const patch = buildPatch(params, {
    name: (v) => str(v),
    description: (v) => str(v),
    status: (v) => {
      const s = str(v);
      if (s && !(EVENT_STATUSES as readonly string[]).includes(s)) {
        throw new Error(`Invalid status. One of: ${EVENT_STATUSES.join(", ")}`);
      }
      return s;
    },
    timezone: (v) => str(v),
    websiteUrl: (v) => str(v),
    supportEmail: (v) => str(v),
    hashtag: (v) => str(v),
    xHandle: (v) => str(v),
    linkedinUrl: (v) => str(v),
    cfpOpen: (v) => (typeof v === "boolean" ? v : undefined),
    cfpCloseDate: (v) => optDate(v),
    scholarshipOpen: (v) => (typeof v === "boolean" ? v : undefined),
    ticketSaleOpen: (v) => (typeof v === "boolean" ? v : undefined),
    agentEnabled: (v) => (typeof v === "boolean" ? v : undefined),
    agentName: (v) => str(v),
    agentGreeting: (v) => str(v),
    totalCapacity: (v) => (typeof v === "number" ? Math.trunc(v) : undefined),
  });
  const datePatch = readEventDatePatch(params);
  const scheduleOnDateChange = params.scheduleOnDateChange;
  // The organizer UI can also answer "clear", which deletes every session
  // (purgeScheduleForDateChange). That purge is deliberately not reachable
  // from an API key: it stays a human decision behind the UI's confirmation.
  if (scheduleOnDateChange !== undefined && scheduleOnDateChange !== "keep") {
    throw new Error(
      'scheduleOnDateChange accepts only "keep"; clearing the schedule on a date change is only available in the organizer UI'
    );
  }
  if (Object.keys(patch).length === 0 && !datePatch) {
    throw new Error("No updatable event fields provided");
  }

  const { updated, previous } = await withSerializableRetry(async (tx) => {
    let previous: { startDate: Date; endDate: Date } | null = null;
    if (datePatch) {
      const existing = await tx.event.findUnique({
        where: { id: evId },
        select: { startDate: true, endDate: true, _count: { select: { sessions: true } } },
      });
      if (!existing) throw new Error("Event not found");
      const next = resolveEventDates(existing, datePatch);
      const plan = planEventDateChange(
        { ...existing, sessionCount: existing._count.sessions },
        next,
        "keep"
      );
      // Require explicit confirmation when date changes move an existing schedule to different days,
      // matching the Event Details form. Only keep is accepted here, so plan.shouldClearSchedule remains
      // false.
      if (plan.needsScheduleConfirmation && scheduleOnDateChange !== "keep") {
        throw new Error(
          `This event has ${plan.sessionCount} sessions and the new dates move to different calendar days (UTC), which leaves the schedule on its current days. Send scheduleOnDateChange: "keep" to confirm.`
        );
      }
      previous = { startDate: existing.startDate, endDate: existing.endDate };
    }
    const updated = await tx.event.update({
      where: { id: evId },
      data: { ...patch, ...datePatch } as Prisma.EventUpdateInput,
      select: { id: true, name: true, slug: true, status: true, updatedAt: true },
    });
    return { updated, previous };
  });
  // Status/end-date changes can make a tier public or ineligible immediately.
  invalidatePublicTicketRemainingCounts();
  if ("cfpOpen" in patch || "cfpCloseDate" in patch) {
    const { cfpPublicRevalidationPaths } = await import("../../cfp-public-copy");
    const { revalidatePath } = await import("next/cache");
    for (const path of cfpPublicRevalidationPaths(updated.slug)) revalidatePath(path);
    revalidatePath(`/organizer/events/${updated.slug}/settings`);
  } else if (previous) {
    await revalidateEventPage(updated.slug);
  }
  await audit(ctx, "MCP_UPDATE_EVENT", "event", evId, {
    eventId: evId,
    patch: {
      ...patch,
      ...(datePatch?.startDate ? { startDate: datePatch.startDate.toISOString() } : {}),
      ...(datePatch?.endDate ? { endDate: datePatch.endDate.toISOString() } : {}),
    },
    ...(previous
      ? {
          previousStartDate: previous.startDate.toISOString(),
          previousEndDate: previous.endDate.toISOString(),
        }
      : {}),
  });
  return updated;
}
