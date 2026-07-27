/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  createPrismaLumaGuestImportStore,
  runLumaGuestImport,
  type LumaGuestImportCounts,
} from "@/lib/luma-guest-import";
import { isLumaConfigured } from "@/lib/luma";

export type ImportLumaGuestsNowResult =
  | {
      success: true;
      message: string;
      counts: LumaGuestImportCounts;
      status: "ok" | "skipped" | "error";
      reason?: string;
    }
  | {
      success: false;
      error: string;
      code?:
        | "unauthorized"
        | "not_found"
        | "not_configured"
        | "luma_disabled"
        | "no_luma_event"
        | "no_ticket_type"
        | "import_failed";
    };

/**
 * On-demand Luma guest import for the organizer registrations page (#782).
 * Runs the same upsert path as the hourly Inngest cron (synchronous so the
 * organizer gets created/updated/skipped/errored counts immediately).
 *
 * Admin-gated via requireAdmin — Demo Mode UI may still call this only when
 * an organizer session exists; mutations on demo seed data are acceptable for
 * admin ops (same posture as other organizer ticket tools).
 */
export async function importLumaGuestsNowAction(
  eventSlug: string,
): Promise<ImportLumaGuestsNowResult> {
  try {
    await requireAdmin();
  } catch {
    return { success: false, error: "Unauthorized", code: "unauthorized" };
  }

  const slug = eventSlug?.trim();
  if (!slug) {
    return { success: false, error: "Event not found", code: "not_found" };
  }

  if (!isLumaConfigured()) {
    return {
      success: false,
      error:
        "Luma is not configured. Set LUMA_API_KEY in the deployment environment.",
      code: "not_configured",
    };
  }

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) {
    return { success: false, error: "Event not found", code: "not_found" };
  }

  const store = createPrismaLumaGuestImportStore();
  const target = await store.getEventBySlug(event.slug);
  if (!target) {
    // Distinguish common misconfigurations for the organizer.
    const integration = await prisma.eventIntegration.findUnique({
      where: {
        eventId_integrationId: {
          eventId: event.id,
          integrationId: "luma",
        },
      },
      select: { enabled: true, config: true },
    });
    if (!integration?.enabled) {
      return {
        success: false,
        error:
          "Enable the Luma integration for this event (Integrations → Luma).",
        code: "luma_disabled",
      };
    }
    const ticketCount = await prisma.ticketType.count({
      where: { eventId: event.id },
    });
    if (ticketCount === 0) {
      return {
        success: false,
        error: "Create at least one ticket type before importing Luma guests.",
        code: "no_ticket_type",
      };
    }
    return {
      success: false,
      error:
        "Set Luma Event ID on Integrations → Luma (config.lumaEventId) before importing.",
      code: "no_luma_event",
    };
  }

  try {
    const batch = await runLumaGuestImport({ eventSlug: event.slug });
    const row = batch.results[0];
    if (!row) {
      return {
        success: false,
        error: "Import did not run for this event.",
        code: "import_failed",
      };
    }

    revalidatePath(`/organizer/events/${event.slug}/registrations`);
    revalidatePath(`/organizer/events/${event.slug}/activity`);

    const c = row.counts;
    const message = [
      `Luma import finished:`,
      `${c.created} created,`,
      `${c.updated} updated,`,
      `${c.skipped} skipped,`,
      `${c.errored} errored`,
      `(${c.guestsSeen} guests)`,
    ].join(" ");

    if (row.status === "skipped") {
      return {
        success: true,
        message: row.message ?? message,
        counts: c,
        status: "skipped",
        reason: row.reason,
      };
    }

    if (row.status === "error" && c.guestsSeen === 0 && c.created === 0) {
      return {
        success: false,
        error: row.message ?? "Luma import failed",
        code: "import_failed",
      };
    }

    return {
      success: true,
      message,
      counts: c,
      status: row.status,
      reason: row.reason,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message.slice(0, 200) : "Import failed";
    // Never surface secrets if a stack somehow included env material.
    const safe = /api[_-]?key|x-luma-api-key/i.test(message)
      ? "Luma import failed"
      : message;
    return { success: false, error: safe, code: "import_failed" };
  }
}
