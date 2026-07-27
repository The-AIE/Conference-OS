/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Scheduled / on-demand Luma guest → Registration importer (#782 / MVP A2).
 *
 * Design:
 * - Poll `listGuests` (page-by-page) for every event with Luma enabled +
 *   `lumaEventId` in EventIntegration.config. Hourly Inngest cron is the
 *   primary path; organizers can also "Import now".
 * - **No schema**: Luma guest id is stored as synthetic
 *   `Registration.clerkUserId = "luma:{guestId}"`. Unmapped Luma fields land
 *   in DomainEvent.payload via `recordActivity` (audit / feed).
 * - Idempotent: re-run converges; identical rows count as skipped; cancelled
 *   / refunded Luma guests set Registration.status = CANCELLED (never delete).
 * - Fail-soft per guest; page-level Luma API errors stop further pages for
 *   that event but keep earlier upserts (partial progress).
 *
 * Secrets: never log LUMA_API_KEY or request auth headers.
 */

import "server-only";

import type { RegistrationStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import {
  ACTIVITY_EVENT_NAMES,
  type RecordActivityInput,
} from "@/lib/activity-write";
import { recordActivity } from "@/lib/activity-write-server";
import {
  createLumaClient,
  LUMA_INTEGRATION_ID,
  parseLumaEventConfig,
  type LumaClient,
  type LumaGuest,
  type LumaPage,
  type LumaResult,
} from "@/lib/luma";
import {
  applyCheckInMergeToImport,
  buildLumaCheckInActivity,
  resolveLumaCheckInQrCode,
  shouldEmitCheckInActivity,
} from "@/lib/luma-checkin-sync";

const log = createLogger("luma-guest-import");

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Prefix for synthetic clerkUserId that encodes the Luma guest api id. */
export const LUMA_CLERK_USER_PREFIX = "luma:";

/** DomainEvent name for organizer-visible import run summaries. */
export const LUMA_IMPORT_RUN_EVENT_NAME = "registration.luma_import_run";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME_MAX = 200;
const EMAIL_MAX = 320;
const PAYLOAD_JSON_MAX = 8_000;

const CANCELLED_APPROVAL = new Set([
  "cancelled",
  "canceled",
  "declined",
  "rejected",
  "refunded",
  "revoked",
  "removed",
]);

const PENDING_APPROVAL = new Set([
  "pending",
  "pending_approval",
  "pending_review",
  "invited",
  "waitlist",
  "waitlisted",
]);

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested without DB / network)
// ---------------------------------------------------------------------------

/**
 * True when a Registration.clerkUserId is a Luma import synthetic id
 * (`luma:{guestId}`), **not** a real Clerk session subject.
 *
 * Threat model (adversarial residual): never treat these as authenticated
 * Clerk users. Session auth always uses Clerk session.userId; comparing that
 * to `luma:…` must not grant attendee powers.
 */
export function isLumaSyntheticClerkUserId(
  clerkUserId: string | null | undefined,
): boolean {
  return parseLumaGuestIdFromClerkUserId(clerkUserId) !== null;
}

/**
 * Encode Luma guest id into Registration.clerkUserId (no schema).
 * Returns null when guest id is empty — callers must skip the row.
 */
export function lumaClerkUserId(lumaGuestId: string): string | null {
  const id = lumaGuestId?.trim() ?? "";
  if (!id) return null;
  // Avoid double-prefix if callers already pass a synthetic id.
  if (id.startsWith(LUMA_CLERK_USER_PREFIX)) {
    const rest = id.slice(LUMA_CLERK_USER_PREFIX.length).trim();
    if (!rest) return null;
    return `${LUMA_CLERK_USER_PREFIX}${rest}`.slice(0, 190);
  }
  return `${LUMA_CLERK_USER_PREFIX}${id}`.slice(0, 190);
}

/** Inverse of lumaClerkUserId; null when not a Luma-sourced clerkUserId. */
export function parseLumaGuestIdFromClerkUserId(
  clerkUserId: string | null | undefined,
): string | null {
  const v = clerkUserId?.trim() ?? "";
  if (!v.startsWith(LUMA_CLERK_USER_PREFIX)) return null;
  const id = v.slice(LUMA_CLERK_USER_PREFIX.length).trim();
  return id || null;
}

export function normalizeImportEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export function isValidImportEmail(email: string | null | undefined): boolean {
  const n = normalizeImportEmail(email);
  return n.length > 0 && n.length <= EMAIL_MAX && EMAIL_RE.test(n);
}

/**
 * Map Luma approval / check-in state onto RegistrationStatus.
 * Cancelled/refunded never delete — only flip status.
 */
export function mapLumaGuestToRegistrationStatus(
  guest: Pick<LumaGuest, "approvalStatus" | "checkedInAt">,
): RegistrationStatus {
  const approval = (guest.approvalStatus ?? "").trim().toLowerCase();
  if (approval && CANCELLED_APPROVAL.has(approval)) {
    return "CANCELLED";
  }
  if (guest.checkedInAt?.trim()) {
    return "CHECKED_IN";
  }
  if (approval && PENDING_APPROVAL.has(approval)) {
    return "PENDING";
  }
  // approved / confirmed / going / empty → CONFIRMED (Luma sold the seat)
  return "CONFIRMED";
}

export function splitGuestName(guest: Pick<
  LumaGuest,
  "firstName" | "lastName" | "name" | "email"
>): { firstName: string; lastName: string } {
  let first = (guest.firstName ?? "").trim().slice(0, NAME_MAX);
  let last = (guest.lastName ?? "").trim().slice(0, NAME_MAX);

  if (!first && !last) {
    const full = (guest.name ?? "").trim();
    if (full) {
      const space = full.indexOf(" ");
      if (space === -1) {
        first = full.slice(0, NAME_MAX);
      } else {
        first = full.slice(0, space).slice(0, NAME_MAX);
        last = full.slice(space + 1).trim().slice(0, NAME_MAX);
      }
    }
  }

  if (!first) {
    const emailLocal = normalizeImportEmail(guest.email).split("@")[0] ?? "";
    first = (emailLocal || "Guest").slice(0, NAME_MAX);
  }
  if (!last) {
    last = "Luma";
  }

  return { firstName: first, lastName: last };
}

/**
 * Build the mapped Registration fields + residual audit payload from a guest.
 * Residual holds every raw key not mapped 1:1 onto Registration columns.
 */
export function mapLumaGuestToRegistrationFields(guest: LumaGuest): {
  clerkUserId: string;
  email: string;
  firstName: string;
  lastName: string;
  status: RegistrationStatus;
  checkInAt: Date | null;
  /** Luma door QR when present; null leaves Prisma cuid default. */
  qrCode: string | null;
  /** Unmapped / raw Luma fields for DomainEvent audit payload. */
  auditPayload: Record<string, unknown>;
} {
  const { firstName, lastName } = splitGuestName(guest);
  const status = mapLumaGuestToRegistrationStatus(guest);
  const checkInAt =
    status !== "CANCELLED" && guest.checkedInAt?.trim()
      ? parseOptionalDate(guest.checkedInAt)
      : null;
  const qrCode = resolveLumaCheckInQrCode(guest);

  const mappedKeys = new Set([
    "id",
    "api_id",
    "user_email",
    "email",
    "userEmail",
    "user_name",
    "name",
    "userName",
    "user_first_name",
    "first_name",
    "firstName",
    "user_last_name",
    "last_name",
    "lastName",
    "approval_status",
    "approvalStatus",
    "status",
    "registered_at",
    "registeredAt",
    "checked_in_at",
    "checkedInAt",
    "check_in_qr_code",
    "checkInQrCode",
    "check_in_qr",
    "event_tickets",
    "eventTickets",
  ]);

  const residual: Record<string, unknown> = {};
  const raw = guest.raw && typeof guest.raw === "object" ? guest.raw : {};
  for (const [k, v] of Object.entries(raw)) {
    if (!mappedKeys.has(k)) residual[k] = v;
  }

  const clerkUserId = lumaClerkUserId(guest.id);
  if (!clerkUserId) {
    throw new Error("Luma guest missing id");
  }

  return {
    clerkUserId,
    email: normalizeImportEmail(guest.email),
    firstName,
    lastName,
    status,
    checkInAt,
    qrCode,
    auditPayload: {
      lumaGuestId: guest.id,
      approvalStatus: guest.approvalStatus,
      registeredAt: guest.registeredAt,
      checkedInAt: guest.checkedInAt,
      checkInQrCode: qrCode,
      residual,
    },
  };
}

function parseOptionalDate(value: string): Date | null {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms);
}

/** True when an existing row already matches the mapped Luma guest (no-op). */
export function registrationMatchesLumaImport(
  existing: {
    email: string;
    firstName: string;
    lastName: string;
    status: RegistrationStatus | string;
    checkInAt: Date | null;
  },
  mapped: {
    email: string;
    firstName: string;
    lastName: string;
    status: RegistrationStatus;
    checkInAt: Date | null;
  },
): boolean {
  if (normalizeImportEmail(existing.email) !== mapped.email) return false;
  if (existing.firstName.trim() !== mapped.firstName) return false;
  if (existing.lastName.trim() !== mapped.lastName) return false;
  if (existing.status !== mapped.status) return false;
  const a = existing.checkInAt?.getTime() ?? null;
  const b = mapped.checkInAt?.getTime() ?? null;
  return a === b;
}

export function boundAuditPayload(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  try {
    const json = JSON.stringify(payload);
    if (json.length <= PAYLOAD_JSON_MAX) return payload;
    return {
      ...payload,
      residual: { _truncated: true, originalBytes: json.length },
    };
  } catch {
    return { lumaGuestId: payload.lumaGuestId ?? null, residual: {} };
  }
}

// ---------------------------------------------------------------------------
// Injectable store (unit tests inject fakes; production uses Prisma)
// ---------------------------------------------------------------------------

export type LumaImportTargetEvent = {
  eventId: string;
  eventSlug: string;
  eventName: string;
  lumaEventId: string;
  lumaCalendarId: string | null;
  ticketTypeId: string;
};

export type LumaImportExistingRegistration = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  status: RegistrationStatus;
  checkInAt: Date | null;
  clerkUserId: string;
  /** Present when store selects it (for Luma QR convergence). */
  qrCode?: string | null;
};

export type LumaImportRegistrationWrite = {
  eventId: string;
  ticketTypeId: string;
  clerkUserId: string;
  email: string;
  firstName: string;
  lastName: string;
  status: RegistrationStatus;
  checkInAt: Date | null;
  /** When set, persists Luma `check_in_qr_code` for COS door scans. */
  qrCode?: string | null;
};

export interface LumaGuestImportStore {
  listConfiguredEvents(): Promise<LumaImportTargetEvent[]>;
  getEventBySlug(slug: string): Promise<LumaImportTargetEvent | null>;
  findByLumaClerkUserId(
    eventId: string,
    clerkUserId: string,
  ): Promise<LumaImportExistingRegistration | null>;
  createRegistration(
    data: LumaImportRegistrationWrite,
  ): Promise<LumaImportExistingRegistration>;
  updateRegistration(
    id: string,
    data: Omit<LumaImportRegistrationWrite, "eventId" | "ticketTypeId" | "clerkUserId"> & {
      clerkUserId?: string;
    },
  ): Promise<LumaImportExistingRegistration>;
}

export type LumaGuestImportActivityWriter = (
  input: RecordActivityInput,
) => Promise<unknown>;

export type LumaGuestListPageFn = (
  eventId: string,
  options: {
    paginationCursor?: string | null;
    paginationLimit?: number;
  },
) => Promise<LumaResult<LumaPage<LumaGuest>>>;

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

export type LumaGuestImportCounts = {
  created: number;
  updated: number;
  skipped: number;
  errored: number;
  pages: number;
  guestsSeen: number;
};

export type LumaGuestImportEventResult = {
  eventId: string;
  eventSlug: string;
  lumaEventId: string;
  status: "ok" | "skipped" | "error";
  reason?: string;
  message?: string;
  counts: LumaGuestImportCounts;
  /** First few guest-level errors (no secrets / no full payloads). */
  errors: Array<{ lumaGuestId?: string; message: string }>;
};

export type LumaGuestImportBatchResult = {
  ranAt: string;
  considered: number;
  results: LumaGuestImportEventResult[];
  totals: LumaGuestImportCounts;
};

function emptyCounts(): LumaGuestImportCounts {
  return {
    created: 0,
    updated: 0,
    skipped: 0,
    errored: 0,
    pages: 0,
    guestsSeen: 0,
  };
}

function sumCounts(parts: LumaGuestImportCounts[]): LumaGuestImportCounts {
  return parts.reduce(
    (acc, c) => ({
      created: acc.created + c.created,
      updated: acc.updated + c.updated,
      skipped: acc.skipped + c.skipped,
      errored: acc.errored + c.errored,
      pages: acc.pages + c.pages,
      guestsSeen: acc.guestsSeen + c.guestsSeen,
    }),
    emptyCounts(),
  );
}

// ---------------------------------------------------------------------------
// Core import (injectable)
// ---------------------------------------------------------------------------

export type ImportLumaGuestsForEventOptions = {
  store: LumaGuestImportStore;
  target: LumaImportTargetEvent;
  listGuestsPage?: LumaGuestListPageFn;
  client?: LumaClient;
  writeActivity?: LumaGuestImportActivityWriter;
  /** Max guest list pages (default 200). */
  maxPages?: number;
  paginationLimit?: number;
  /** When true, skip writing DomainEvent activity (tests). */
  dryActivity?: boolean;
};

/**
 * Import one ConferenceOS event's Luma guests into Registration.
 * Page failures stop further pages; per-guest failures are counted and skipped.
 */
export async function importLumaGuestsForEvent(
  options: ImportLumaGuestsForEventOptions,
): Promise<LumaGuestImportEventResult> {
  const {
    store,
    target,
    maxPages = 200,
    paginationLimit = 100,
    dryActivity = false,
  } = options;

  const writeActivity: LumaGuestImportActivityWriter =
    options.writeActivity ??
    (async (input) => {
      if (dryActivity) return { ok: true, id: "dry", created: true };
      return recordActivity(input);
    });

  const listPage: LumaGuestListPageFn =
    options.listGuestsPage ??
    ((eventId, pageOptions) => {
      const client = options.client ?? createLumaClient();
      return client.listGuests(eventId, pageOptions);
    });

  const counts = emptyCounts();
  const errors: LumaGuestImportEventResult["errors"] = [];
  let cursor: string | null = null;
  let pageFailed = false;
  let pageFailMessage: string | undefined;

  const max = Math.max(1, maxPages);

  for (let page = 0; page < max; page++) {
    const pageResult = await listPage(target.lumaEventId, {
      paginationCursor: cursor,
      paginationLimit,
    });

    if (pageResult.status === "not_configured") {
      return finalizeEventResult({
        target,
        status: "skipped",
        reason: "not_configured",
        message: pageResult.message,
        counts,
        errors,
        writeActivity,
        dryActivity,
      });
    }

    if (pageResult.status !== "ok") {
      pageFailed = true;
      pageFailMessage = pageResult.message;
      counts.errored += 1;
      errors.push({
        message: `page ${page + 1}: ${pageResult.message}`.slice(0, 200),
      });
      // Keep partial progress from earlier pages; stop pagination.
      break;
    }

    counts.pages += 1;
    const entries = pageResult.data.entries ?? [];

    for (const guest of entries) {
      counts.guestsSeen += 1;
      try {
        const outcome = await upsertOneGuest({
          store,
          target,
          guest,
          writeActivity,
          dryActivity,
        });
        counts[outcome] += 1;
      } catch (err) {
        counts.errored += 1;
        const message =
          err instanceof Error ? err.message.slice(0, 200) : "guest upsert failed";
        // Never log secrets; guest id is non-secret Luma public id.
        log.warn("luma_guest_upsert_failed", {
          scope: "luma-guest-import",
          eventId: target.eventId,
          lumaGuestId: guest?.id ? String(guest.id).slice(0, 64) : undefined,
          message,
        });
        if (errors.length < 20) {
          errors.push({
            lumaGuestId: guest?.id ? String(guest.id).slice(0, 64) : undefined,
            message,
          });
        }
      }
    }

    if (!pageResult.data.hasMore || !pageResult.data.nextCursor) {
      break;
    }
    cursor = pageResult.data.nextCursor;
  }

  return finalizeEventResult({
    target,
    status: pageFailed ? "error" : "ok",
    reason: pageFailed ? "page_failed" : undefined,
    message: pageFailMessage,
    counts,
    errors,
    writeActivity,
    dryActivity,
  });
}

async function upsertOneGuest(params: {
  store: LumaGuestImportStore;
  target: LumaImportTargetEvent;
  guest: LumaGuest;
  writeActivity: LumaGuestImportActivityWriter;
  dryActivity: boolean;
}): Promise<"created" | "updated" | "skipped"> {
  const { store, target, guest, writeActivity, dryActivity } = params;

  const guestId = guest?.id?.trim() ?? "";
  if (!guestId) {
    throw new Error("Luma guest missing id");
  }
  if (!isValidImportEmail(guest.email)) {
    throw new Error("Luma guest missing valid email");
  }

  const mapped = mapLumaGuestToRegistrationFields(guest);
  const existing = await store.findByLumaClerkUserId(
    target.eventId,
    mapped.clerkUserId,
  );

  // #783: never demote COS CHECKED_IN when Luma poll lacks check-in.
  const merged = applyCheckInMergeToImport({
    existing,
    mappedStatus: mapped.status,
    mappedCheckInAt: mapped.checkInAt,
  });

  const effective = {
    email: mapped.email,
    firstName: mapped.firstName,
    lastName: mapped.lastName,
    status: merged.status,
    checkInAt: merged.checkInAt,
    qrCode: mapped.qrCode,
  };

  const qrConverged =
    !mapped.qrCode ||
    !existing?.qrCode ||
    existing.qrCode === mapped.qrCode;

  if (
    existing &&
    registrationMatchesLumaImport(existing, effective) &&
    qrConverged
  ) {
    return "skipped";
  }

  const previousCheckIn = existing
    ? { status: existing.status, checkInAt: existing.checkInAt }
    : null;

  if (existing) {
    await store.updateRegistration(existing.id, {
      email: effective.email,
      firstName: effective.firstName,
      lastName: effective.lastName,
      status: effective.status,
      checkInAt: effective.checkInAt,
      ...(mapped.qrCode ? { qrCode: mapped.qrCode } : {}),
    });

    if (
      !dryActivity &&
      shouldEmitCheckInActivity({
        previous: previousCheckIn,
        next: { status: effective.status, checkInAt: effective.checkInAt },
      })
    ) {
      try {
        await writeActivity(
          buildLumaCheckInActivity({
            eventId: target.eventId,
            registrationId: existing.id,
            firstName: effective.firstName,
            lastName: effective.lastName,
            email: effective.email,
            checkInAt: effective.checkInAt,
            lumaGuestId: guestId,
          }),
        );
      } catch (err) {
        log.warn("luma_checkin_activity_failed", {
          scope: "luma-guest-import",
          eventId: target.eventId,
          registrationId: existing.id,
          message: err instanceof Error ? err.message.slice(0, 200) : "unknown",
        });
      }
    }

    return "updated";
  }

  const created = await store.createRegistration({
    eventId: target.eventId,
    ticketTypeId: target.ticketTypeId,
    clerkUserId: mapped.clerkUserId,
    email: effective.email,
    firstName: effective.firstName,
    lastName: effective.lastName,
    status: effective.status,
    checkInAt: effective.checkInAt,
    ...(mapped.qrCode ? { qrCode: mapped.qrCode } : {}),
  });

  if (!dryActivity) {
    const display =
      [effective.firstName, effective.lastName].filter(Boolean).join(" ").trim() ||
      effective.email;
    const audit = boundAuditPayload(mapped.auditPayload);
    await writeActivity({
      eventId: target.eventId,
      name: ACTIVITY_EVENT_NAMES.registrationImported,
      summary: `${display} imported from Luma`,
      subject: { kind: "registration", id: created.id },
      fields: {
        source: "luma",
        lumaGuestId: guestId,
        email: effective.email,
        firstName: effective.firstName,
        lastName: effective.lastName,
        status: effective.status,
        // Audit residual / unmapped Luma fields (DomainEvent.payload column).
        lumaPayload: audit,
      },
      actorType: "SYSTEM",
      actorId: "luma-guest-import",
      idempotencyKey: `registration.imported:luma:${guestId}`,
    });

    if (
      shouldEmitCheckInActivity({
        previous: null,
        next: { status: effective.status, checkInAt: effective.checkInAt },
      })
    ) {
      try {
        await writeActivity(
          buildLumaCheckInActivity({
            eventId: target.eventId,
            registrationId: created.id,
            firstName: effective.firstName,
            lastName: effective.lastName,
            email: effective.email,
            checkInAt: effective.checkInAt,
            lumaGuestId: guestId,
          }),
        );
      } catch (err) {
        log.warn("luma_checkin_activity_failed", {
          scope: "luma-guest-import",
          eventId: target.eventId,
          registrationId: created.id,
          message: err instanceof Error ? err.message.slice(0, 200) : "unknown",
        });
      }
    }
  }

  return "created";
}

async function finalizeEventResult(params: {
  target: LumaImportTargetEvent;
  status: LumaGuestImportEventResult["status"];
  reason?: string;
  message?: string;
  counts: LumaGuestImportCounts;
  errors: LumaGuestImportEventResult["errors"];
  writeActivity: LumaGuestImportActivityWriter;
  dryActivity: boolean;
}): Promise<LumaGuestImportEventResult> {
  const { target, status, reason, message, counts, errors, writeActivity, dryActivity } =
    params;

  if (!dryActivity) {
    const summary = [
      `Luma import for ${target.eventName || target.eventSlug}:`,
      `${counts.created} created,`,
      `${counts.updated} updated,`,
      `${counts.skipped} skipped,`,
      `${counts.errored} errored`,
      `(${counts.guestsSeen} guests / ${counts.pages} pages)`,
    ].join(" ");

    try {
      await writeActivity({
        eventId: target.eventId,
        name: LUMA_IMPORT_RUN_EVENT_NAME,
        summary: summary.slice(0, 280),
        fields: {
          source: "luma",
          lumaEventId: target.lumaEventId,
          status,
          reason: reason ?? null,
          message: message ? message.slice(0, 200) : null,
          created: counts.created,
          updated: counts.updated,
          skipped: counts.skipped,
          errored: counts.errored,
          pages: counts.pages,
          guestsSeen: counts.guestsSeen,
        },
        actorType: "SYSTEM",
        actorId: "luma-guest-import",
        // No idempotencyKey — each run is a distinct organizer-visible summary.
      });
    } catch (err) {
      log.warn("luma_import_run_activity_failed", {
        scope: "luma-guest-import",
        eventId: target.eventId,
        message: err instanceof Error ? err.message.slice(0, 200) : "unknown",
      });
    }
  }

  log.info("luma_guest_import_event", {
    scope: "luma-guest-import",
    eventId: target.eventId,
    eventSlug: target.eventSlug,
    // lumaEventId is a public Luma id, not a secret.
    lumaEventId: target.lumaEventId,
    status,
    reason: reason ?? undefined,
    created: counts.created,
    updated: counts.updated,
    skipped: counts.skipped,
    errored: counts.errored,
    guestsSeen: counts.guestsSeen,
    pages: counts.pages,
  });

  return {
    eventId: target.eventId,
    eventSlug: target.eventSlug,
    lumaEventId: target.lumaEventId,
    status,
    reason,
    message,
    counts,
    errors,
  };
}

export type ImportLumaGuestsBatchOptions = {
  store: LumaGuestImportStore;
  listGuestsPage?: LumaGuestListPageFn;
  client?: LumaClient;
  writeActivity?: LumaGuestImportActivityWriter;
  maxPages?: number;
  paginationLimit?: number;
  dryActivity?: boolean;
  /** Optional single-event filter (slug or internal event id). */
  eventSlug?: string;
  eventId?: string;
  now?: Date;
};

/**
 * Import guests for every Luma-configured event (cron path), or one event.
 */
export async function importLumaGuestsBatch(
  options: ImportLumaGuestsBatchOptions,
): Promise<LumaGuestImportBatchResult> {
  const ranAt = (options.now ?? new Date()).toISOString();

  let targets: LumaImportTargetEvent[];
  if (options.eventSlug?.trim()) {
    const one = await options.store.getEventBySlug(options.eventSlug.trim());
    targets = one ? [one] : [];
  } else if (options.eventId?.trim()) {
    const all = await options.store.listConfiguredEvents();
    targets = all.filter((t) => t.eventId === options.eventId!.trim());
  } else {
    targets = await options.store.listConfiguredEvents();
  }

  const results: LumaGuestImportEventResult[] = [];

  for (const target of targets) {
    const result = await importLumaGuestsForEvent({
      store: options.store,
      target,
      listGuestsPage: options.listGuestsPage,
      client: options.client,
      writeActivity: options.writeActivity,
      maxPages: options.maxPages,
      paginationLimit: options.paginationLimit,
      dryActivity: options.dryActivity,
    });
    results.push(result);
  }

  return {
    ranAt,
    considered: targets.length,
    results,
    totals: sumCounts(results.map((r) => r.counts)),
  };
}

// ---------------------------------------------------------------------------
// Prisma store
// ---------------------------------------------------------------------------

function parseConfigRecord(
  value: unknown,
): Record<string, string> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string") out[k] = v;
    else if (typeof v === "number" || typeof v === "boolean") out[k] = String(v);
  }
  return out;
}

async function resolveTicketTypeId(eventId: string): Promise<string | null> {
  const row = await prisma.ticketType.findFirst({
    where: { eventId },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return row?.id ?? null;
}

function toExisting(row: {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  status: RegistrationStatus;
  checkInAt: Date | null;
  clerkUserId: string;
  qrCode?: string | null;
}): LumaImportExistingRegistration {
  return {
    id: row.id,
    email: row.email,
    firstName: row.firstName,
    lastName: row.lastName,
    status: row.status,
    checkInAt: row.checkInAt,
    clerkUserId: row.clerkUserId,
    qrCode: row.qrCode ?? null,
  };
}

/**
 * Production Prisma store for Luma guest import.
 * Only includes events with EventIntegration(luma) enabled + lumaEventId.
 */
export function createPrismaLumaGuestImportStore(): LumaGuestImportStore {
  return {
    async listConfiguredEvents() {
      const rows = await prisma.eventIntegration.findMany({
        where: {
          integrationId: LUMA_INTEGRATION_ID,
          enabled: true,
        },
        select: {
          config: true,
          event: {
            select: {
              id: true,
              slug: true,
              name: true,
            },
          },
        },
      });

      const targets: LumaImportTargetEvent[] = [];
      for (const row of rows) {
        const cfg = parseLumaEventConfig(parseConfigRecord(row.config));
        if (!cfg.lumaEventId) continue;
        const ticketTypeId = await resolveTicketTypeId(row.event.id);
        if (!ticketTypeId) {
          log.warn("luma_import_skip_no_ticket_type", {
            scope: "luma-guest-import",
            eventId: row.event.id,
            eventSlug: row.event.slug,
          });
          continue;
        }
        targets.push({
          eventId: row.event.id,
          eventSlug: row.event.slug,
          eventName: row.event.name,
          lumaEventId: cfg.lumaEventId,
          lumaCalendarId: cfg.lumaCalendarId,
          ticketTypeId,
        });
      }
      return targets;
    },

    async getEventBySlug(slug: string) {
      const event = await prisma.event.findUnique({
        where: { slug },
        select: {
          id: true,
          slug: true,
          name: true,
          integrations: {
            where: { integrationId: LUMA_INTEGRATION_ID },
            select: { enabled: true, config: true },
            take: 1,
          },
        },
      });
      if (!event) return null;
      const integration = event.integrations[0];
      if (!integration?.enabled) return null;
      const cfg = parseLumaEventConfig(parseConfigRecord(integration.config));
      if (!cfg.lumaEventId) return null;
      const ticketTypeId = await resolveTicketTypeId(event.id);
      if (!ticketTypeId) return null;
      return {
        eventId: event.id,
        eventSlug: event.slug,
        eventName: event.name,
        lumaEventId: cfg.lumaEventId,
        lumaCalendarId: cfg.lumaCalendarId,
        ticketTypeId,
      };
    },

    async findByLumaClerkUserId(eventId, clerkUserId) {
      const row = await prisma.registration.findFirst({
        where: { eventId, clerkUserId },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          status: true,
          checkInAt: true,
          clerkUserId: true,
          qrCode: true,
        },
      });
      return row ? toExisting(row) : null;
    },

    async createRegistration(data) {
      try {
        const row = await prisma.registration.create({
          data: {
            eventId: data.eventId,
            ticketTypeId: data.ticketTypeId,
            clerkUserId: data.clerkUserId,
            email: data.email,
            firstName: data.firstName,
            lastName: data.lastName,
            status: data.status,
            checkInAt: data.checkInAt,
            ...(data.qrCode ? { qrCode: data.qrCode } : {}),
          },
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            status: true,
            checkInAt: true,
            clerkUserId: true,
            qrCode: true,
          },
        });
        return toExisting(row);
      } catch (err) {
        // Fail-soft on qrCode uniqueness: retry without Luma QR (cuid default).
        if (data.qrCode) {
          log.warn("luma_import_qr_conflict_retry", {
            scope: "luma-guest-import",
            eventId: data.eventId,
            message: err instanceof Error ? err.message.slice(0, 200) : "qr conflict",
          });
          const row = await prisma.registration.create({
            data: {
              eventId: data.eventId,
              ticketTypeId: data.ticketTypeId,
              clerkUserId: data.clerkUserId,
              email: data.email,
              firstName: data.firstName,
              lastName: data.lastName,
              status: data.status,
              checkInAt: data.checkInAt,
            },
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              status: true,
              checkInAt: true,
              clerkUserId: true,
              qrCode: true,
            },
          });
          return toExisting(row);
        }
        throw err;
      }
    },

    async updateRegistration(id, data) {
      try {
        const row = await prisma.registration.update({
          where: { id },
          data: {
            email: data.email,
            firstName: data.firstName,
            lastName: data.lastName,
            status: data.status,
            checkInAt: data.checkInAt,
            ...(data.qrCode ? { qrCode: data.qrCode } : {}),
          },
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            status: true,
            checkInAt: true,
            clerkUserId: true,
            qrCode: true,
          },
        });
        return toExisting(row);
      } catch (err) {
        if (data.qrCode) {
          log.warn("luma_import_qr_update_conflict", {
            scope: "luma-guest-import",
            registrationId: id,
            message: err instanceof Error ? err.message.slice(0, 200) : "qr conflict",
          });
          const row = await prisma.registration.update({
            where: { id },
            data: {
              email: data.email,
              firstName: data.firstName,
              lastName: data.lastName,
              status: data.status,
              checkInAt: data.checkInAt,
            },
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              status: true,
              checkInAt: true,
              clerkUserId: true,
              qrCode: true,
            },
          });
          return toExisting(row);
        }
        throw err;
      }
    },
  };
}

/**
 * Convenience: run batch import against Prisma + live Luma client.
 * Used by Inngest cron and organizer "Import now".
 */
export async function runLumaGuestImport(options: {
  eventSlug?: string;
  eventId?: string;
  client?: LumaClient;
  maxPages?: number;
} = {}): Promise<LumaGuestImportBatchResult> {
  return importLumaGuestsBatch({
    store: createPrismaLumaGuestImportStore(),
    client: options.client,
    eventSlug: options.eventSlug,
    eventId: options.eventId,
    maxPages: options.maxPages,
  });
}
