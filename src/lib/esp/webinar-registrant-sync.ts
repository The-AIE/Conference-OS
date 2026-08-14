/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * VirtualRegistration ↔ Beehiiv webinar registrant sync (#469).
 *
 * Direction rules (documented for PR / operators):
 *
 * **COS → Beehiiv (push)**
 * - Only when VirtualSession.provider === BEEHIIV, externalId is set, and
 *   Beehiiv webinars env is configured.
 * - Adds/updates the registrant via BeehiivWebinarsClient.addRegistrant.
 * - On success: stores Beehiiv registrant id on VirtualRegistration.externalId
 *   and sets espSynced = true.
 * - Consent: skips push when the person has opted out of email + event_updates
 *   (B8 / CommPreference). Default is opted-in (same as canSend).
 * - never throws user-facing; returns a typed result and writes EspSync rows.
 *
 * **Beehiiv → COS (pull)**
 * - Lists Beehiiv registrants for the webinar and upserts by
 *   (virtualSessionId + normalized email).
 * - Fill-empty / last-write: COS-owned fields (firstName, lastName,
 *   organization, registrationId, joinedAt, leftAt, watchTimeSeconds) are
 *   never overwritten when already set. externalId and espSynced are updated
 *   from Beehiiv. Missing names are filled from Beehiiv when COS is empty.
 * - Idempotent; safe to re-run.
 */

import { createLogger } from "@/lib/logger";
import { prisma } from "@/lib/db";
import {
  canSend,
  type CommPreferenceDb,
} from "@/lib/comm-preferences";
import {
  createBeehiivWebinarsClient,
  isBeehiivWebinarsConfigured,
  type BeehiivWebinarsClient,
  type BeehiivWebinarRegistrant,
} from "@/lib/esp/beehiiv-webinars";
import { recordVirtualRegistrationActivity } from "@/lib/activity-write-server";

const log = createLogger("lib-esp-webinar-registrant-sync");

export type PushSkipReason =
  | "not_found"
  | "not_beehiiv"
  | "missing_external_id"
  | "not_configured"
  | "consent_opted_out"
  | "already_synced"
  | "not_supported"
  | "error";

export type PushResult =
  | {
      status: "ok";
      virtualRegistrationId: string;
      beehiivRegistrantId: string;
      alreadySynced?: boolean;
    }
  | {
      status: "skipped";
      reason: PushSkipReason;
      message: string;
      virtualRegistrationId?: string;
    }
  | {
      status: "failed";
      reason: "error" | "not_supported" | "not_configured";
      message: string;
      virtualRegistrationId: string;
    };

export type PullResult = {
  status: "ok" | "skipped" | "failed";
  reason?: string;
  message?: string;
  virtualSessionId?: string;
  listed: number;
  created: number;
  updated: number;
  unchanged: number;
};

export type AutoEnrollResult = {
  registrationId: string;
  created: number;
  existing: number;
  enqueued: number;
  skippedReason?: string;
};

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function emptyToNull(value: string | null | undefined): string | null {
  const t = value?.trim();
  return t ? t : null;
}

/** Prisma P2002 unique constraint violation (e.g. concurrent second writer). */
function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "P2002",
  );
}

async function logEspSync(input: {
  eventId: string;
  direction: "OUTBOUND" | "INBOUND";
  recordId: string;
  status: "SUCCESS" | "FAILED" | "SKIPPED";
  espContactId?: string | null;
  errorMessage?: string | null;
}): Promise<void> {
  try {
    await prisma.espSync.create({
      data: {
        eventId: input.eventId,
        provider: "BEEHIIV",
        direction: input.direction,
        recordType: "VIRTUAL_REGISTRATION",
        recordId: input.recordId,
        espContactId: input.espContactId ?? null,
        status: input.status,
        errorMessage: input.errorMessage ?? null,
      },
    });
  } catch (err) {
    log.error("[webinar-registrant-sync] EspSync log failed", err instanceof Error ? err.message : "unknown");
  }
}

export type WebinarRegistrantSyncDeps = {
  client?: BeehiivWebinarsClient;
  /** Injectable for tests; defaults to prisma as CommPreferenceDb. */
  canSendFn?: (
    email: string,
    channel: "email",
    category: "event_updates",
  ) => Promise<boolean>;
  /** When true, skip push if already espSynced with externalId (default true). */
  skipIfAlreadySynced?: boolean;
};

function resolveClient(deps?: WebinarRegistrantSyncDeps): BeehiivWebinarsClient {
  return deps?.client ?? createBeehiivWebinarsClient();
}

async function resolveCanSend(
  email: string,
  deps?: WebinarRegistrantSyncDeps,
): Promise<boolean> {
  if (deps?.canSendFn) {
    return deps.canSendFn(email, "email", "event_updates");
  }
  return canSend(
    email,
    "email",
    "event_updates",
    prisma as unknown as CommPreferenceDb,
  );
}

/**
 * Push a single VirtualRegistration to Beehiiv (COS → Beehiiv).
 * Safe to call repeatedly (idempotent when already synced).
 */
export async function pushVirtualRegistrationToBeehiiv(
  virtualRegistrationId: string,
  deps: WebinarRegistrantSyncDeps = {},
): Promise<PushResult> {
  const id = virtualRegistrationId?.trim();
  if (!id) {
    return {
      status: "skipped",
      reason: "not_found",
      message: "virtualRegistrationId is required",
    };
  }

  const row = await prisma.virtualRegistration.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      organization: true,
      externalId: true,
      espSynced: true,
      virtualSession: {
        select: {
          id: true,
          provider: true,
          externalId: true,
          session: {
            select: {
              eventId: true,
            },
          },
        },
      },
    },
  });

  if (!row) {
    return {
      status: "skipped",
      reason: "not_found",
      message: "VirtualRegistration not found",
      virtualRegistrationId: id,
    };
  }

  const eventId = row.virtualSession.session.eventId;
  const webinarId = row.virtualSession.externalId?.trim() ?? "";

  if (row.virtualSession.provider !== "BEEHIIV") {
    return {
      status: "skipped",
      reason: "not_beehiiv",
      message: "Virtual session is not a Beehiiv webinar",
      virtualRegistrationId: id,
    };
  }

  if (!webinarId) {
    await logEspSync({
      eventId,
      direction: "OUTBOUND",
      recordId: id,
      status: "SKIPPED",
      errorMessage: "VirtualSession.externalId is not set",
    });
    return {
      status: "skipped",
      reason: "missing_external_id",
      message: "VirtualSession.externalId is not set",
      virtualRegistrationId: id,
    };
  }

  if (!isBeehiivWebinarsConfigured()) {
    await logEspSync({
      eventId,
      direction: "OUTBOUND",
      recordId: id,
      status: "SKIPPED",
      errorMessage: "Beehiiv webinars not configured",
    });
    return {
      status: "failed",
      reason: "not_configured",
      message:
        "Beehiiv webinars are not configured (BEEHIIV_API_KEY + BEEHIIV_PUBLICATION_ID)",
      virtualRegistrationId: id,
    };
  }

  const skipIfAlreadySynced = deps.skipIfAlreadySynced !== false;
  if (skipIfAlreadySynced && row.espSynced && row.externalId?.trim()) {
    return {
      status: "ok",
      virtualRegistrationId: id,
      beehiivRegistrantId: row.externalId.trim(),
      alreadySynced: true,
    };
  }

  const allowed = await resolveCanSend(row.email, deps);
  if (!allowed) {
    await logEspSync({
      eventId,
      direction: "OUTBOUND",
      recordId: id,
      status: "SKIPPED",
      errorMessage: "CommPreference opt-out (email/event_updates)",
    });
    return {
      status: "skipped",
      reason: "consent_opted_out",
      message: "Skipped push due to email/event_updates opt-out",
      virtualRegistrationId: id,
    };
  }

  const client = resolveClient(deps);
  const result = await client.addRegistrant(webinarId, {
    email: normalizeEmail(row.email),
    firstName: emptyToNull(row.firstName) ?? undefined,
    lastName: emptyToNull(row.lastName) ?? undefined,
    extra: row.organization
      ? { organization: row.organization }
      : undefined,
  });

  if (result.status === "not_configured") {
    await logEspSync({
      eventId,
      direction: "OUTBOUND",
      recordId: id,
      status: "SKIPPED",
      errorMessage: result.message,
    });
    return {
      status: "failed",
      reason: "not_configured",
      message: result.message,
      virtualRegistrationId: id,
    };
  }

  if (result.status === "not_supported") {
    await logEspSync({
      eventId,
      direction: "OUTBOUND",
      recordId: id,
      status: "SKIPPED",
      errorMessage: result.message,
    });
    return {
      status: "failed",
      reason: "not_supported",
      message: result.message,
      virtualRegistrationId: id,
    };
  }

  if (result.status === "error") {
    await logEspSync({
      eventId,
      direction: "OUTBOUND",
      recordId: id,
      status: "FAILED",
      errorMessage: result.message,
    });
    // #788: failed Beehiiv pushes must surface in the organizer feed, not only EspSync.
    await recordVirtualRegistrationActivity({
      eventId,
      action: "updated",
      source: "native",
      virtualRegistrationId: id,
      virtualSessionId: row.virtualSession.id,
      firstName: row.firstName,
      lastName: row.lastName,
      email: row.email,
      espSynced: false,
      beehiivSyncStatus: "FAILED",
      beehiivSyncError: result.message,
      externalId: row.externalId,
      updateKind: "esp_failed",
    });
    return {
      status: "failed",
      reason: "error",
      message: result.message,
      virtualRegistrationId: id,
    };
  }

  const beehiivId =
    result.data.id?.trim() ||
    // Some APIs return empty id on upsert-by-email; keep a stable email-scoped tag.
    `email:${normalizeEmail(row.email)}`;

  await prisma.virtualRegistration.update({
    where: { id },
    data: {
      externalId: beehiivId,
      espSynced: true,
    },
  });

  await logEspSync({
    eventId,
    direction: "OUTBOUND",
    recordId: id,
    status: "SUCCESS",
    espContactId: beehiivId,
  });

  await recordVirtualRegistrationActivity({
    eventId,
    action: "updated",
    source: "native",
    virtualRegistrationId: id,
    virtualSessionId: row.virtualSession.id,
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    espSynced: true,
    beehiivSyncStatus: "SUCCESS",
    externalId: beehiivId,
    updateKind: "esp_success",
  });

  return {
    status: "ok",
    virtualRegistrationId: id,
    beehiivRegistrantId: beehiivId,
  };
}

/**
 * Pull Beehiiv webinar registrants into VirtualRegistration (Beehiiv → COS).
 * Fill-empty only for COS name fields; always update externalId/espSynced.
 */
export async function pullBeehiivRegistrantsForSession(
  virtualSessionId: string,
  deps: WebinarRegistrantSyncDeps = {},
): Promise<PullResult> {
  const id = virtualSessionId?.trim();
  if (!id) {
    return {
      status: "skipped",
      reason: "not_found",
      message: "virtualSessionId is required",
      listed: 0,
      created: 0,
      updated: 0,
      unchanged: 0,
    };
  }

  const session = await prisma.virtualSession.findUnique({
    where: { id },
    select: {
      id: true,
      provider: true,
      externalId: true,
      session: { select: { eventId: true } },
    },
  });

  if (!session) {
    return {
      status: "skipped",
      reason: "not_found",
      message: "VirtualSession not found",
      virtualSessionId: id,
      listed: 0,
      created: 0,
      updated: 0,
      unchanged: 0,
    };
  }

  if (session.provider !== "BEEHIIV") {
    return {
      status: "skipped",
      reason: "not_beehiiv",
      message: "Virtual session is not a Beehiiv webinar",
      virtualSessionId: id,
      listed: 0,
      created: 0,
      updated: 0,
      unchanged: 0,
    };
  }

  const webinarId = session.externalId?.trim() ?? "";
  if (!webinarId) {
    return {
      status: "skipped",
      reason: "missing_external_id",
      message: "VirtualSession.externalId is not set",
      virtualSessionId: id,
      listed: 0,
      created: 0,
      updated: 0,
      unchanged: 0,
    };
  }

  if (!isBeehiivWebinarsConfigured()) {
    return {
      status: "failed",
      reason: "not_configured",
      message: "Beehiiv webinars are not configured",
      virtualSessionId: id,
      listed: 0,
      created: 0,
      updated: 0,
      unchanged: 0,
    };
  }

  const client = resolveClient(deps);
  const listedResult = await client.listRegistrants(webinarId);

  if (listedResult.status !== "ok") {
    await logEspSync({
      eventId: session.session.eventId,
      direction: "INBOUND",
      recordId: id,
      status: listedResult.status === "error" ? "FAILED" : "SKIPPED",
      errorMessage: listedResult.message,
    });
    return {
      status: listedResult.status === "error" ? "failed" : "skipped",
      reason: listedResult.status,
      message: listedResult.message,
      virtualSessionId: id,
      listed: 0,
      created: 0,
      updated: 0,
      unchanged: 0,
    };
  }

  let created = 0;
  let updated = 0;
  let unchanged = 0;

  for (const registrant of listedResult.data) {
    const outcome = await upsertFromBeehiivRegistrant(
      session.id,
      session.session.eventId,
      registrant,
    );
    if (outcome === "created") created += 1;
    else if (outcome === "updated") updated += 1;
    else unchanged += 1;
  }

  await logEspSync({
    eventId: session.session.eventId,
    direction: "INBOUND",
    recordId: id,
    status: "SUCCESS",
    errorMessage: `listed=${listedResult.data.length} created=${created} updated=${updated}`,
  });

  return {
    status: "ok",
    virtualSessionId: id,
    listed: listedResult.data.length,
    created,
    updated,
    unchanged,
  };
}

/**
 * Upsert a Beehiiv registrant into VirtualRegistration by
 * (virtualSessionId, normalized email). Uses the #578 unique constraint:
 * findUnique + create with P2002 recovery, then fill-empty update.
 */
async function upsertFromBeehiivRegistrant(
  virtualSessionId: string,
  eventId: string,
  registrant: BeehiivWebinarRegistrant,
): Promise<"created" | "updated" | "unchanged"> {
  const email = normalizeEmail(registrant.email ?? "");
  if (!email) return "unchanged";

  const beehiivId =
    registrant.id?.trim() || `email:${email}`;

  let existing = await prisma.virtualRegistration.findUnique({
    where: {
      virtualSessionId_email: { virtualSessionId, email },
    },
  });

  if (!existing) {
    try {
      const created = await prisma.virtualRegistration.create({
        data: {
          virtualSessionId,
          email,
          firstName: emptyToNull(registrant.firstName) ?? "Guest",
          lastName: emptyToNull(registrant.lastName) ?? "",
          organization: null,
          externalId: beehiivId,
          espSynced: true,
          watchTimeSeconds: 0,
        },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          externalId: true,
          espSynced: true,
        },
      });
      await recordVirtualRegistrationActivity({
        eventId,
        action: "created",
        source: "beehiiv_pull",
        virtualRegistrationId: created.id,
        virtualSessionId,
        firstName: created.firstName,
        lastName: created.lastName,
        email: created.email,
        espSynced: created.espSynced,
        beehiivSyncStatus: "SUCCESS",
        externalId: created.externalId,
      });
      return "created";
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
      // Concurrent writer (auto-enroll or parallel reconcile) won the insert.
      existing = await prisma.virtualRegistration.findUnique({
        where: {
          virtualSessionId_email: { virtualSessionId, email },
        },
      });
      if (!existing) return "unchanged";
    }
  }

  const nextFirst =
    emptyToNull(existing.firstName) ??
    emptyToNull(registrant.firstName) ??
    existing.firstName;
  const nextLast =
    emptyToNull(existing.lastName) ??
    emptyToNull(registrant.lastName) ??
    existing.lastName;
  const nextExternal = existing.externalId?.trim() || beehiivId;
  const needsUpdate =
    !existing.espSynced ||
    existing.externalId !== nextExternal ||
    existing.firstName !== nextFirst ||
    existing.lastName !== nextLast ||
    existing.email !== email;

  if (!needsUpdate) return "unchanged";

  const updated = await prisma.virtualRegistration.update({
    where: { id: existing.id },
    data: {
      email,
      firstName: nextFirst,
      lastName: nextLast,
      externalId: nextExternal,
      espSynced: true,
    },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      externalId: true,
      espSynced: true,
    },
  });
  await recordVirtualRegistrationActivity({
    eventId,
    action: "updated",
    source: "beehiiv_pull",
    virtualRegistrationId: updated.id,
    virtualSessionId,
    firstName: updated.firstName,
    lastName: updated.lastName,
    email: updated.email,
    espSynced: updated.espSynced,
    beehiivSyncStatus: "SUCCESS",
    externalId: updated.externalId,
    updateKind: "beehiiv_pull",
  });
  return "updated";
}

/**
 * Reconcile all BEEHIIV VirtualSessions that have an externalId (cron path).
 */
export async function reconcileAllBeehiivWebinarRegistrants(
  deps: WebinarRegistrantSyncDeps = {},
): Promise<{
  sessions: number;
  results: PullResult[];
}> {
  const sessions = await prisma.virtualSession.findMany({
    where: {
      provider: "BEEHIIV",
      externalId: { not: null },
    },
    select: { id: true, externalId: true },
  });

  const withId = sessions.filter((s) => s.externalId?.trim());
  const results: PullResult[] = [];
  for (const s of withId) {
    results.push(await pullBeehiivRegistrantsForSession(s.id, deps));
  }
  return { sessions: withId.length, results };
}

/**
 * Auto-enroll a confirmed Registration into Beehiiv-backed virtual sessions
 * when the ticket is virtual (isVirtual) or the registration is already linked
 * to a VirtualRegistration. Creates missing VirtualRegistration rows and
 * returns their ids for enqueue (caller should push via Inngest).
 *
 * Does not throw on partial failure of individual creates.
 */
export async function autoEnrollVirtualRegistrationsForRegistration(
  registrationId: string,
): Promise<{
  registrationId: string;
  virtualRegistrationIds: string[];
  created: number;
  existing: number;
  skippedReason?: string;
}> {
  const id = registrationId?.trim();
  if (!id) {
    return {
      registrationId: "",
      virtualRegistrationIds: [],
      created: 0,
      existing: 0,
      skippedReason: "missing_id",
    };
  }

  const registration = await prisma.registration.findUnique({
    where: { id },
    select: {
      id: true,
      status: true,
      email: true,
      firstName: true,
      lastName: true,
      organization: true,
      eventId: true,
      ticketType: { select: { isVirtual: true } },
      virtualRegistrations: {
        select: { id: true, virtualSessionId: true },
      },
    },
  });

  if (!registration) {
    return {
      registrationId: id,
      virtualRegistrationIds: [],
      created: 0,
      existing: 0,
      skippedReason: "not_found",
    };
  }

  if (registration.status !== "CONFIRMED") {
    return {
      registrationId: id,
      virtualRegistrationIds: [],
      created: 0,
      existing: 0,
      skippedReason: "not_confirmed",
    };
  }

  const linkedIds = registration.virtualRegistrations.map((v) => v.id);
  const shouldAutoEnrollAllBeehiiv = registration.ticketType.isVirtual;

  if (!shouldAutoEnrollAllBeehiiv && linkedIds.length === 0) {
    return {
      registrationId: id,
      virtualRegistrationIds: [],
      created: 0,
      existing: 0,
      skippedReason: "not_virtual_ticket",
    };
  }

  const beehiivSessions = shouldAutoEnrollAllBeehiiv
    ? await prisma.virtualSession.findMany({
        where: {
          provider: "BEEHIIV",
          externalId: { not: null },
          session: { eventId: registration.eventId },
        },
        select: { id: true, externalId: true },
      })
    : [];

  const targetSessionIds = new Set<string>(
    beehiivSessions
      .filter((s) => s.externalId?.trim())
      .map((s) => s.id),
  );

  // Always include sessions already linked on this registration.
  for (const vr of registration.virtualRegistrations) {
    targetSessionIds.add(vr.virtualSessionId);
  }

  if (targetSessionIds.size === 0) {
    return {
      registrationId: id,
      virtualRegistrationIds: linkedIds,
      created: 0,
      existing: linkedIds.length,
      skippedReason: "no_beehiiv_sessions",
    };
  }

  let created = 0;
  let existing = 0;
  const allIds: string[] = [];
  const email = normalizeEmail(registration.email);

  for (const virtualSessionId of targetSessionIds) {
    // #578: upsert on @@unique([virtualSessionId, email]). Find first for the
    // common path; create with P2002 recovery closes the concurrent gap with
    // Beehiiv reconcile.
    const found = await prisma.virtualRegistration.findUnique({
      where: {
        virtualSessionId_email: { virtualSessionId, email },
      },
      select: { id: true, registrationId: true },
    });

    if (found) {
      existing += 1;
      allIds.push(found.id);
      if (!found.registrationId) {
        await prisma.virtualRegistration.update({
          where: { id: found.id },
          data: { registrationId: registration.id },
        });
        await recordVirtualRegistrationActivity({
          eventId: registration.eventId,
          action: "updated",
          source: "native",
          virtualRegistrationId: found.id,
          virtualSessionId,
          firstName: registration.firstName,
          lastName: registration.lastName,
          email,
          espSynced: false,
          beehiivSyncStatus: "PENDING",
          updateKind: "link_registration",
        });
      }
      continue;
    }

    try {
      const row = await prisma.virtualRegistration.create({
        data: {
          virtualSessionId,
          registrationId: registration.id,
          firstName: registration.firstName,
          lastName: registration.lastName,
          email,
          organization: registration.organization,
          watchTimeSeconds: 0,
          espSynced: false,
        },
        select: { id: true },
      });
      created += 1;
      allIds.push(row.id);
      await recordVirtualRegistrationActivity({
        eventId: registration.eventId,
        action: "created",
        source: "native",
        virtualRegistrationId: row.id,
        virtualSessionId,
        firstName: registration.firstName,
        lastName: registration.lastName,
        email,
        espSynced: false,
        beehiivSyncStatus: "PENDING",
      });
    } catch (err) {
      if (!isUniqueConstraintError(err)) {
        log.error("[webinar-registrant-sync] auto-enroll create failed", err instanceof Error ? err.message : "unknown");
        continue;
      }
      // Second writer lost the race — load the winner and link if needed.
      const winner = await prisma.virtualRegistration.findUnique({
        where: {
          virtualSessionId_email: { virtualSessionId, email },
        },
        select: { id: true, registrationId: true },
      });
      if (!winner) continue;
      existing += 1;
      allIds.push(winner.id);
      if (!winner.registrationId) {
        await prisma.virtualRegistration.update({
          where: { id: winner.id },
          data: { registrationId: registration.id },
        });
        await recordVirtualRegistrationActivity({
          eventId: registration.eventId,
          action: "updated",
          source: "native",
          virtualRegistrationId: winner.id,
          virtualSessionId,
          firstName: registration.firstName,
          lastName: registration.lastName,
          email,
          espSynced: false,
          beehiivSyncStatus: "PENDING",
          updateKind: "link_registration",
        });
      }
    }
  }

  return {
    registrationId: id,
    virtualRegistrationIds: allIds,
    created,
    existing,
  };
}
