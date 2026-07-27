/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Inngest jobs for Luma guest → Registration import (#782 / MVP A2).
 *
 * - Hourly cron: poll every event with Luma enabled + lumaEventId.
 * - On-demand event: organizer "Import now" or ops trigger for one event.
 *
 * The poll is the reconciler: idempotent upserts, cancelled guests flip
 * status, re-runs self-heal. No webhook signature path here (that is #513).
 */

import { inngest } from "@/inngest/client";
import { createLogger } from "@/lib/logger";
import { runLumaGuestImport } from "@/lib/luma-guest-import";

const jobLog = createLogger("inngest-luma-guest-import");

/** Inngest event name for on-demand / single-event import. */
export const LUMA_GUESTS_IMPORT_EVENT = "luma/guests.import" as const;

export interface LumaGuestsImportEventData {
  /** ConferenceOS event slug (preferred for organizer triggers). */
  eventSlug?: string;
  /** Internal event id (optional alternative to slug). */
  eventId?: string;
}

/**
 * Hourly guest poll for all Luma-configured events.
 * Safe no-op when LUMA_API_KEY missing or no events configured.
 */
export const lumaGuestImportCron = inngest.createFunction(
  {
    id: "luma-guest-import-hourly",
    triggers: { cron: "20 * * * *" },
    retries: 2,
  },
  async ({ step }) => {
    const result = await step.run("import-all-luma-events", async () => {
      return runLumaGuestImport();
    });

    // Structured counts only — never secrets.
    jobLog.info("luma_guest_import_cron", {
      scope: "inngest-luma-guest-import",
      considered: result.considered,
      created: result.totals.created,
      updated: result.totals.updated,
      skipped: result.totals.skipped,
      errored: result.totals.errored,
      guestsSeen: result.totals.guestsSeen,
    });

    return result;
  },
);

/**
 * On-demand import for one event (or all when slug/id omitted).
 * Send `{ name: "luma/guests.import", data: { eventSlug } }`.
 */
export const lumaGuestImportOnDemand = inngest.createFunction(
  {
    id: "luma-guest-import-on-demand",
    triggers: { event: LUMA_GUESTS_IMPORT_EVENT },
    retries: 3,
  },
  async ({ event, step }) => {
    const data = (event.data ?? {}) as LumaGuestsImportEventData;
    const eventSlug = data.eventSlug?.trim() || undefined;
    const eventId = data.eventId?.trim() || undefined;

    const result = await step.run("import-luma-guests", async () => {
      return runLumaGuestImport({ eventSlug, eventId });
    });

    jobLog.info("luma_guest_import_on_demand", {
      scope: "inngest-luma-guest-import",
      eventSlug: eventSlug ?? null,
      eventId: eventId ?? null,
      considered: result.considered,
      created: result.totals.created,
      updated: result.totals.updated,
      skipped: result.totals.skipped,
      errored: result.totals.errored,
    });

    return result;
  },
);
