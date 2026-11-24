/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Server-side booth lead-capture: issue / list / revoke tokens and capture
 * leads with device binding + idempotent offline replay (#1249 F-39).
 *
 * Token storage is SHA-256 only — never log or persist the raw token.
 */

import "server-only";

import type { Lead, LeadSource, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import {
  boothTokenDisplayLabel,
  evaluateBoothStaffToken,
  hashBoothStaffToken,
  isBoothStaffTokenShape,
  isDeviceFingerprintShape,
  isIdempotencyKeyShape,
  issueBoothStaffTokenMaterial,
  resolveBoothTokenTtlMs,
} from "@/lib/booth-staff-tokens";
import {
  leadContactContainsCiphertextInput,
  sealLeadContactFields,
  withOpenedLeadContactFields,
} from "@/lib/lead-contact-encryption";
import { getSponsorConsentStatus } from "@/lib/sponsor-consent";

const log = createLogger("booth-lead-capture");

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

export type LeadContactInput = {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  companyName?: string | null;
  jobTitle?: string | null;
};

function normalizeContactField(
  value: unknown,
  maxLen: number
): string | null {
  if (value == null) return null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function normalizeLeadContact(input: LeadContactInput): {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  companyName: string | null;
  jobTitle: string | null;
} {
  const emailRaw = normalizeContactField(input.email, 320);
  return {
    firstName: normalizeContactField(input.firstName, 120),
    lastName: normalizeContactField(input.lastName, 120),
    email: emailRaw ? emailRaw.toLowerCase() : null,
    companyName: normalizeContactField(input.companyName, 200),
    jobTitle: normalizeContactField(input.jobTitle, 200),
  };
}

// ─── Issuance / revoke (organizer) ───────────────────────────────────────────

export type IssueBoothStaffTokenResult =
  | {
      ok: true;
      /** Raw secret — return once in the HTTP body; never log. */
      rawToken: string;
      token: {
        id: string;
        eventSponsorId: string;
        issuedAt: Date;
        expiresAt: Date;
        displayLabel: string;
      };
    }
  | { ok: false; error: string };

/**
 * Issue a booth staff token for one EventSponsor. Organizer auth is the
 * caller's responsibility (requireAdmin).
 */
export async function issueBoothStaffToken(input: {
  eventSponsorId: string;
  /** Must belong to the same event as the EventSponsor (defense in depth). */
  eventId: string;
  issuedByUserId: string;
  /** Lifetime in hours; default 24; clamped 1–168. */
  ttlHours?: number | null;
  now?: Date;
}): Promise<IssueBoothStaffTokenResult> {
  const sponsor = await prisma.eventSponsor.findFirst({
    where: { id: input.eventSponsorId, eventId: input.eventId },
    select: { id: true },
  });
  if (!sponsor) {
    return { ok: false, error: "Event sponsor not found for this event." };
  }

  const now = input.now ?? new Date();
  const material = issueBoothStaffTokenMaterial({
    ttlMs: resolveBoothTokenTtlMs(input.ttlHours),
    now,
  });

  const row = await prisma.boothStaffToken.create({
    data: {
      eventSponsorId: sponsor.id,
      tokenHash: material.tokenHash,
      issuedByUserId: input.issuedByUserId,
      issuedAt: now,
      expiresAt: material.expiresAt,
    },
    select: {
      id: true,
      eventSponsorId: true,
      issuedAt: true,
      expiresAt: true,
      tokenHash: true,
    },
  });

  // Log only non-secret identifiers.
  log.info("booth_staff_token_issued", {
    tokenId: row.id,
    eventSponsorId: row.eventSponsorId,
    issuedByUserId: input.issuedByUserId,
    expiresAt: row.expiresAt.toISOString(),
  });

  return {
    ok: true,
    rawToken: material.rawToken,
    token: {
      id: row.id,
      eventSponsorId: row.eventSponsorId,
      issuedAt: row.issuedAt,
      expiresAt: row.expiresAt,
      displayLabel: boothTokenDisplayLabel(row.tokenHash),
    },
  };
}

export type RevokeBoothStaffTokenResult =
  | { ok: true; alreadyRevoked: boolean }
  | { ok: false; error: string };

export async function revokeBoothStaffToken(input: {
  tokenId: string;
  eventId: string;
  now?: Date;
}): Promise<RevokeBoothStaffTokenResult> {
  const now = input.now ?? new Date();
  const existing = await prisma.boothStaffToken.findFirst({
    where: {
      id: input.tokenId,
      eventSponsor: { eventId: input.eventId },
    },
    select: { id: true, revokedAt: true, eventSponsorId: true },
  });
  if (!existing) {
    return { ok: false, error: "Token not found for this event." };
  }
  if (existing.revokedAt != null) {
    return { ok: true, alreadyRevoked: true };
  }

  await prisma.boothStaffToken.update({
    where: { id: existing.id },
    data: { revokedAt: now },
  });

  log.info("booth_staff_token_revoked", {
    tokenId: existing.id,
    eventSponsorId: existing.eventSponsorId,
  });

  return { ok: true, alreadyRevoked: false };
}

export type BoothStaffTokenListItem = {
  id: string;
  eventSponsorId: string;
  sponsorCompanyName: string;
  displayLabel: string;
  issuedAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  deviceBound: boolean;
  status: "active" | "expired" | "revoked";
};

export async function listBoothStaffTokensForEvent(
  eventId: string,
  now: Date = new Date()
): Promise<BoothStaffTokenListItem[]> {
  const rows = await prisma.boothStaffToken.findMany({
    where: { eventSponsor: { eventId } },
    orderBy: { issuedAt: "desc" },
    select: {
      id: true,
      eventSponsorId: true,
      tokenHash: true,
      issuedAt: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      deviceFingerprint: true,
      eventSponsor: {
        select: { sponsor: { select: { companyName: true } } },
      },
    },
  });

  return rows.map((row) => {
    let status: BoothStaffTokenListItem["status"] = "active";
    if (row.revokedAt != null) status = "revoked";
    else if (row.expiresAt.getTime() <= now.getTime()) status = "expired";
    return {
      id: row.id,
      eventSponsorId: row.eventSponsorId,
      sponsorCompanyName: row.eventSponsor.sponsor.companyName,
      displayLabel: boothTokenDisplayLabel(row.tokenHash),
      issuedAt: row.issuedAt,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      lastUsedAt: row.lastUsedAt,
      deviceBound: row.deviceFingerprint != null,
      status,
    };
  });
}

// ─── Capture (device / token auth) ───────────────────────────────────────────

/** Generic failure body — same for invalid, expired, revoked, wrong device. */
export const BOOTH_AUTH_FAILURE = {
  error: "Invalid or unauthorized booth token.",
} as const;

/**
 * A badge QR carries only the registration's opaque `qrCode`; it never holds
 * a name or email. Shapes in use: cuid, `transfer_<nanoid>`, `eb:<barcode>`.
 */
const BADGE_CODE_SHAPE = /^[A-Za-z0-9_:-]{8,128}$/;

export function isBadgeCodeShape(value: unknown): value is string {
  return typeof value === "string" && BADGE_CODE_SHAPE.test(value);
}

/** Registration statuses whose badge can be scanned at a booth. */
const SCANNABLE_REGISTRATION_STATUSES = ["CONFIRMED", "CHECKED_IN"] as const;

/** Malformed input only; an unknown but well-formed code gets BADGE_CONSENT_REQUIRED. */
export const BADGE_NOT_RECOGNIZED = "Invalid badge code.";
/**
 * Same response whether the code matches no eligible registration or the
 * attendee hasn't opted in, so a booth can't tell which (or that a code
 * exists at all).
 */
export const BADGE_CONSENT_REQUIRED =
  "Not saved: there are no details this attendee has agreed to share with sponsors. Attendees choose whether to share in their event profile.";

export const BADGE_REPLAY_CONFLICT =
  "That idempotency key was already used for a different capture.";

export const BADGE_CAPTURE_RETRY =
  "That scan overlapped a change to the attendee's sharing choice. Scan again.";

/** Audit action that marks a lead as badge-derived and names its registration. */
const BADGE_DISCLOSE_ACTION = "sponsor_attendee.booth_scan_disclose";

function isSerializationFailure(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2034"
  );
}

export type CaptureLeadInput = {
  rawToken: string;
  deviceFingerprint: string;
  idempotencyKey: string;
  /**
   * Manual entry: contact details the booth staff typed in with the
   * attendee's verbal consent. Mutually exclusive with `badgeCode`.
   */
  contact?: LeadContactInput;
  /**
   * Badge scan: the opaque code read from the attendee's badge QR. The
   * server resolves it to a registration and releases contact details only
   * when the attendee has active sponsor data-sharing consent. The badge
   * itself never carries personal data. Mutually exclusive with `contact`.
   */
  badgeCode?: string | null;
  /** Optional client-reported capture time (e.g. offline queue). */
  capturedAt?: Date | null;
  now?: Date;
};

export type CaptureLeadResult =
  | {
      ok: true;
      lead: {
        id: string;
        eventSponsorId: string;
        source: LeadSource;
        capturedAt: Date;
        firstName: string | null;
        lastName: string | null;
        email: string | null;
        companyName: string | null;
        jobTitle: string | null;
      };
      /** False when offline replay returned the existing row. */
      created: boolean;
    }
  | {
      /**
       * Badge scan of an attendee without active sponsor-sharing consent:
       * no lead is captured and no personal data is returned. Not an error
       * for the device (the route answers 200), so an offline queue won't
       * retry it.
       */
      ok: false;
      consentRequired: true;
      error: string;
      status?: undefined;
    }
  | { ok: false; status: 400 | 401; error: string; consentRequired?: undefined };

function hasAnyContactField(contact: LeadContactInput | undefined): boolean {
  if (!contact) return false;
  return Object.values(contact).some(
    (value) => typeof value === "string" && value.trim().length > 0
  );
}

export type LeadPublicFields = {
  id: string;
  eventSponsorId: string;
  source: LeadSource;
  capturedAt: Date;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  companyName: string | null;
  jobTitle: string | null;
};

function sameAddress(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = typeof a === "string" ? a.trim().toLowerCase() : "";
  const right = typeof b === "string" ? b.trim().toLowerCase() : "";
  return left.length > 0 && left === right;
}

function leadPublicFields(lead: Lead, eventSponsorId: string): LeadPublicFields {
  const opened = withOpenedLeadContactFields(lead, eventSponsorId);
  return {
    id: lead.id,
    eventSponsorId: lead.eventSponsorId,
    source: lead.source,
    capturedAt: lead.capturedAt,
    firstName: opened.firstName ?? null,
    lastName: opened.lastName ?? null,
    email: opened.email ?? null,
    companyName: opened.companyName ?? null,
    jobTitle: opened.jobTitle ?? null,
  };
}

/**
 * #1249 authorization boundary: a lead belongs to a sponsor iff
 * `Lead.eventSponsorId` matches. Always filter by eventSponsorId — never
 * trust a bare leadId from a request without this scope.
 */
export async function getLeadForEventSponsor(input: {
  leadId: string;
  eventSponsorId: string;
}): Promise<Lead | null> {
  const row = await prisma.lead.findFirst({
    where: {
      id: input.leadId,
      eventSponsorId: input.eventSponsorId,
    },
  });
  if (!row) return null;
  return withOpenedLeadContactFields(row, row.eventSponsorId);
}

/**
 * Default page size for sponsor lead lists (#1250).
 *
 * 50 is large enough for a busy booth half-day without an unbounded DOM,
 * small enough that one page + one contact batch stays a fixed query budget.
 * Callers may request up to {@link SPONSOR_LEADS_MAX_PAGE_SIZE}.
 */
export const SPONSOR_LEADS_DEFAULT_PAGE_SIZE = 50;

/** Hard cap so a hostile or buggy caller cannot reintroduce unbounded load. */
export const SPONSOR_LEADS_MAX_PAGE_SIZE = 100;

export type ListLeadsForEventSponsorResult = {
  leads: LeadPublicFields[];
  /** Total rows owned by this eventSponsorId (ignores take/skip). */
  total: number;
  take: number;
  skip: number;
};

/**
 * List leads owned by one EventSponsor (newest first), with a bounded page.
 * Same eventSponsorId boundary as capture and getLeadForEventSponsor.
 *
 * Always returns `total` so callers can show "N of M" instead of silently
 * truncating. `take` is clamped to [1, SPONSOR_LEADS_MAX_PAGE_SIZE];
 * `skip` is clamped to ≥ 0.
 */
export async function listLeadsForEventSponsor(
  eventSponsorId: string,
  options?: { take?: number; skip?: number },
): Promise<ListLeadsForEventSponsorResult> {
  const rawTake = options?.take ?? SPONSOR_LEADS_DEFAULT_PAGE_SIZE;
  const take = Math.min(
    Math.max(1, Math.floor(Number(rawTake)) || SPONSOR_LEADS_DEFAULT_PAGE_SIZE),
    SPONSOR_LEADS_MAX_PAGE_SIZE,
  );
  const rawSkip = options?.skip ?? 0;
  const skip = Math.max(0, Math.floor(Number(rawSkip)) || 0);

  const where = { eventSponsorId };
  const [rows, total] = await Promise.all([
    prisma.lead.findMany({
      where,
      orderBy: { capturedAt: "desc" },
      take,
      skip,
    }),
    prisma.lead.count({ where }),
  ]);

  return {
    leads: rows.map((row) => leadPublicFields(row, row.eventSponsorId)),
    total,
    take,
    skip,
  };
}

/**
 * Verify booth staff token + device fingerprint, then create a BOOTH_SCAN
 * lead (idempotent on token + idempotencyKey).
 */
export async function captureBoothLead(
  input: CaptureLeadInput
): Promise<CaptureLeadResult> {
  const now = input.now ?? new Date();

  if (!isBoothStaffTokenShape(input.rawToken)) {
    return { ok: false, status: 401, error: BOOTH_AUTH_FAILURE.error };
  }
  if (!isDeviceFingerprintShape(input.deviceFingerprint)) {
    return { ok: false, status: 400, error: "Invalid device fingerprint." };
  }
  if (!isIdempotencyKeyShape(input.idempotencyKey)) {
    return { ok: false, status: 400, error: "Invalid idempotency key." };
  }

  // A supplied badge code is always a badge scan: an empty or malformed one
  // is rejected, never silently treated as manual entry.
  const badgeProvided = input.badgeCode !== undefined && input.badgeCode !== null;
  const badgeCode =
    typeof input.badgeCode === "string" ? input.badgeCode.trim() : "";
  if (badgeProvided) {
    if (!isBadgeCodeShape(badgeCode)) {
      return { ok: false, status: 400, error: BADGE_NOT_RECOGNIZED };
    }
    if (hasAnyContactField(input.contact)) {
      return {
        ok: false,
        status: 400,
        error: "Send either a badge code or contact fields, not both.",
      };
    }
  }
  const isBadgeScan = badgeProvided;

  // Finding 1: untrusted capture input must never take the ciphertext path.
  // Reject submitted contact fields that look like enc:v1: before any decrypt.
  if (input.contact && leadContactContainsCiphertextInput(input.contact)) {
    return { ok: false, status: 400, error: "Invalid contact field." };
  }

  const tokenHash = hashBoothStaffToken(input.rawToken);
  const token = await prisma.boothStaffToken.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      eventSponsorId: true,
      deviceFingerprint: true,
      expiresAt: true,
      revokedAt: true,
    },
  });

  const evaluation = evaluateBoothStaffToken({
    tokenHashMatch: token != null,
    revokedAt: token?.revokedAt ?? null,
    expiresAt: token?.expiresAt ?? new Date(0),
    deviceFingerprint: token?.deviceFingerprint ?? null,
    presentedDeviceFingerprint: input.deviceFingerprint,
    now,
  });

  if (!evaluation.ok || !token) {
    // Same response for invalid / expired / revoked / device_mismatch.
    log.info("booth_token_auth_failed", {
      reason: evaluation.ok ? "missing" : evaluation.reason,
      // Never log raw token or full hash.
      tokenId: token?.id,
    });
    return { ok: false, status: 401, error: BOOTH_AUTH_FAILURE.error };
  }

  // Bind device on first use; reject concurrent claim by another device.
  const bind = await prisma.boothStaffToken.updateMany({
    where: {
      id: token.id,
      revokedAt: null,
      expiresAt: { gt: now },
      OR: [
        { deviceFingerprint: null },
        { deviceFingerprint: input.deviceFingerprint },
      ],
    },
    data: {
      deviceFingerprint: input.deviceFingerprint,
      lastUsedAt: now,
    },
  });

  if (bind.count === 0) {
    log.info("booth_token_auth_failed", {
      reason: "device_mismatch",
      tokenId: token.id,
    });
    return { ok: false, status: 401, error: BOOTH_AUTH_FAILURE.error };
  }

  const eventSponsorId = token.eventSponsorId?.trim();
  if (!eventSponsorId) {
    return { ok: false, status: 400, error: "Invalid contact field." };
  }

  let contactInput: LeadContactInput = input.contact ?? {};
  let badgeRegistrationId: string | null = null;
  let badgeEventId: string | null = null;
  let badgeConsentSubject: {
    attendeeEmail: string;
    clerkUserId: string | null;
  } | null = null;
  if (isBadgeScan) {
    // The QR is only a pointer. Resolve it here, inside this sponsor's event,
    // and release contact details only under active sponsor-sharing consent.
    const sponsor = await prisma.eventSponsor.findFirst({
      where: { id: eventSponsorId },
      select: { eventId: true },
    });
    if (!sponsor?.eventId) {
      return { ok: false, status: 400, error: BADGE_NOT_RECOGNIZED };
    }
    const registration = await prisma.registration.findFirst({
      where: {
        eventId: sponsor.eventId,
        qrCode: badgeCode as string,
        status: { in: [...SCANNABLE_REGISTRATION_STATUSES] },
      },
      select: {
        id: true,
        clerkUserId: true,
        firstName: true,
        lastName: true,
        email: true,
        organization: true,
        jobTitle: true,
      },
    });
    if (!registration) {
      log.info("booth_badge_scan_no_disclosure", {
        tokenId: token.id,
        reason: "unresolved",
      });
      return { ok: false, consentRequired: true, error: BADGE_CONSENT_REQUIRED };
    }
    const consent = await getSponsorConsentStatus(prisma, {
      eventId: sponsor.eventId,
      attendeeEmail: registration.email,
      clerkUserId: registration.clerkUserId,
    });
    if (!consent.active) {
      log.info("booth_badge_scan_no_disclosure", {
        tokenId: token.id,
        reason: `consent_${consent.status}`,
      });
      return { ok: false, consentRequired: true, error: BADGE_CONSENT_REQUIRED };
    }
    badgeRegistrationId = registration.id;
    badgeConsentSubject = {
      attendeeEmail: registration.email,
      clerkUserId: registration.clerkUserId,
    };
    badgeEventId = sponsor.eventId;
    contactInput = {
      firstName: registration.firstName,
      lastName: registration.lastName,
      email: registration.email,
      companyName: registration.organization,
      jobTitle: registration.jobTitle,
    };
  }

  // Normalize BEFORE seal so decrypted values stay the CRM-matching form.
  const contact = normalizeLeadContact(contactInput);
  const sealed = sealLeadContactFields(contact, eventSponsorId);
  const capturedAt =
    input.capturedAt instanceof Date && !Number.isNaN(input.capturedAt.getTime())
      ? input.capturedAt
      : now;

  const data: Prisma.LeadCreateInput = {
    eventSponsor: { connect: { id: token.eventSponsorId } },
    source: "BOOTH_SCAN",
    capturedByToken: { connect: { id: token.id } },
    idempotencyKey: input.idempotencyKey,
    firstName: sealed.firstName,
    lastName: sealed.lastName,
    email: sealed.email,
    companyName: sealed.companyName,
    jobTitle: sealed.jobTitle,
    capturedAt,
  };

  try {
    // A badge-scan disclosure and its audit commit together, after consent is
    // re-read inside the same serializable transaction: a withdrawal that
    // commits first blocks the disclosure, and a concurrent one aborts this
    // transaction (P2034) instead of racing it. If the audit can't be written
    // the lead isn't either, so a replay always finds an audited lead.
    const registrationId = badgeRegistrationId;
    const consentSubject = badgeConsentSubject;
    const lead = registrationId && consentSubject && badgeEventId
      ? await prisma.$transaction(
          async (tx) => {
            const recheck = await getSponsorConsentStatus(tx, {
              eventId: badgeEventId as string,
              attendeeEmail: consentSubject.attendeeEmail,
              clerkUserId: consentSubject.clerkUserId,
            });
            if (!recheck.active) return null;
            const created = await tx.lead.create({ data });
            // No personal data in the diff: identifiers and the legal basis only.
            await tx.auditLog.create({
              data: {
                actorType: "API_KEY",
                actorId: `booth_token:${token.id}`,
                action: BADGE_DISCLOSE_ACTION,
                entityType: "Registration",
                entityId: registrationId,
                diff: {
                  eventId: badgeEventId,
                  eventSponsorId,
                  leadId: created.id,
                  basis: "sponsor_data_sharing_consent",
                },
              },
            });
            return created;
          },
          { isolationLevel: "Serializable", maxWait: 5_000, timeout: 10_000 }
        )
      : await prisma.lead.create({ data });
    if (lead === null) {
      return { ok: false, consentRequired: true, error: BADGE_CONSENT_REQUIRED };
    }
    return { ok: true, lead: leadPublicFields(lead, eventSponsorId), created: true };
  } catch (error) {
    if (isSerializationFailure(error)) {
      return { ok: false, status: 400, error: BADGE_CAPTURE_RETRY };
    }
    if (!isUniqueViolation(error)) throw error;

    // Offline replay: unique (capturedByTokenId, idempotencyKey) — return existing.
    const existing = await prisma.lead.findUnique({
      where: {
        capturedByTokenId_idempotencyKey: {
          capturedByTokenId: token.id,
          idempotencyKey: input.idempotencyKey,
        },
      },
    });
    if (!existing) {
      // Extremely rare race: constraint hit but row gone — treat as retryable failure.
      log.warn("booth_lead_idempotency_refetch_miss", {
        tokenId: token.id,
      });
      return {
        ok: false,
        status: 400,
        error: "Lead replay conflict; retry the capture.",
      };
    }
    // Bind a replay to how the original lead was captured. A badge-derived
    // lead has its disclosure audit, which names the registration; a manual
    // lead has none. A badge replay must be the same registration (whose
    // consent this request just re-checked), and a manual request may never
    // replay a badge-derived lead. Emails aren't unique per event, so the
    // registration id is the identity that counts.
    const origin = await prisma.auditLog.findFirst({
      where: {
        action: BADGE_DISCLOSE_ACTION,
        entityType: "Registration",
        diff: { path: ["leadId"], equals: existing.id },
      },
      select: { entityId: true },
    });
    const originRegistrationId = origin?.entityId ?? null;
    const sameOrigin = isBadgeScan
      ? originRegistrationId !== null && originRegistrationId === badgeRegistrationId
      : originRegistrationId === null;
    if (!sameOrigin) {
      return { ok: false, status: 400, error: BADGE_REPLAY_CONFLICT };
    }
    const replayed = leadPublicFields(existing, eventSponsorId);
    // A ticket transfer keeps the registration id but replaces the holder
    // (name, email, sign-in, badge). Consent was just checked for the current
    // holder, so a badge replay must also return that holder's own lead.
    if (isBadgeScan && !sameAddress(replayed.email, contact.email)) {
      return { ok: false, status: 400, error: BADGE_REPLAY_CONFLICT };
    }
    return { ok: true, lead: replayed, created: false };
  }
}

