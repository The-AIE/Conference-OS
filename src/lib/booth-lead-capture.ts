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

import { createHash } from "node:crypto";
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
import {
  getBadgeScanSharing,
  lockSponsorConsentForDisclosure,
  normalizeConsentEmail,
  type BadgeScanSharing,
} from "@/lib/sponsor-consent";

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
 * The Eventbrite importer stores any nonempty barcode after `eb:`, so a short
 * barcode makes a code under eight characters; the `eb:` form accepts those
 * (CodeRabbit r4684772440). The character class still refuses a vCard, an
 * email address or JSON.
 */
const BADGE_CODE_SHAPE = /^(?:[A-Za-z0-9_:-]{8,128}|eb:[A-Za-z0-9_:-]{1,125})$/;

export function isBadgeCodeShape(value: unknown): value is string {
  return typeof value === "string" && BADGE_CODE_SHAPE.test(value);
}

/**
 * A one-way hash of a scanned badge code, kept in the disclosure audit so a
 * retry can be confirmed as the same scan without storing the code itself.
 */
function hashBadgeCode(badgeCode: string): string {
  return createHash("sha256").update(badgeCode, "utf8").digest("hex");
}

/** The badge-code hash a disclosure audit recorded, if any. */
function auditBadgeCodeHash(diff: Prisma.JsonValue | null | undefined): string | null {
  if (!diff || typeof diff !== "object" || Array.isArray(diff)) return null;
  const hash = (diff as Record<string, unknown>).badgeCodeHash;
  return typeof hash === "string" ? hash : null;
}

type BadgeDisclosureCheck =
  | { kind: "changed" }
  | { kind: "sharing-off"; basis: BadgeScanSharing["basis"] }
  | { kind: "ok"; basis: BadgeScanSharing["basis"] };

/**
 * Every badge disclosure makes these checks, in this order, inside its
 * transaction, and the order is the security property:
 *
 * 1. Take this attendee's consent lock, shared with other scans of them and
 *    exclusive with anything that turns their sharing off.
 * 2. Re-read the registration FOR SHARE, so a transfer or cancellation can't
 *    change it until this commits; a different holder means "changed".
 * 3. Read badge-scan sharing for this badge's holder: the registration's own
 *    email. A badge scan shares only when currentBadgeScanSharing says so: not
 *    after the holder turned it off, and not for a holder never shown the
 *    disclosure. Never their Clerk id, which a buyer who
 *    registered a colleague shares with the colleague's registration, so the
 *    buyer's choice would decide for them.
 *
 * Both the capture and its replay call this; neither repeats the steps.
 */
async function checkBadgeDisclosure(
  tx: Prisma.TransactionClient,
  badge: { eventId: string; registration: BadgeHolderSnapshot & { id: string } },
  badgeCode: string
): Promise<BadgeDisclosureCheck> {
  await lockSponsorConsentForDisclosure(tx, badge.eventId, badge.registration.email);
  const current = await readBadgeHolderForShare(tx, {
    registrationId: badge.registration.id,
    badgeCode,
  });
  if (!current || !sameHolderSnapshot(current, badge.registration)) return { kind: "changed" };
  const sharing = await getBadgeScanSharing(tx, {
    eventId: badge.eventId,
    attendeeEmail: badge.registration.email,
  });
  return sharing.sharing
    ? { kind: "ok", basis: sharing.basis }
    : { kind: "sharing-off", basis: sharing.basis };
}

/** Registration statuses whose badge can be scanned at a booth. */
const SCANNABLE_REGISTRATION_STATUSES = ["CONFIRMED", "CHECKED_IN"] as const;

/** Malformed input only; an unknown but well-formed code gets BADGE_SHARING_OFF. */
export const BADGE_NOT_RECOGNIZED = "Invalid badge code.";
/**
 * Same response body whether the code matches no eligible registration or
 * the attendee turned badge-scan sharing off. Response time still differs (an unknown code
 * returns after one lookup), so this hides the answer, not that a code
 * exists; rate limits and non-guessable badge codes carry the rest.
 */
export const BADGE_SHARING_OFF =
  "Not saved: this badge has no details to share. Attendees can turn off badge-scan sharing on their event privacy page.";

export const BADGE_REPLAY_CONFLICT =
  "That idempotency key was already used for a different capture.";

export const BADGE_CAPTURE_RETRY =
  "That badge changed while the scan was saving (for example, the ticket was transferred). Scan again.";

/** Audit action that marks a lead as badge-derived and names its registration. */
const BADGE_DISCLOSE_ACTION = "sponsor_attendee.booth_scan_disclose";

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
   * server resolves it to a registration and releases contact details
   * unless the attendee turned badge-scan sharing off. The badge
   * itself never carries personal data. Mutually exclusive with `contact`.
   */
  badgeCode?: string | null;
  /** Optional client-reported capture time (e.g. offline queue). */
  capturedAt?: Date | null;
  /**
   * Set by the route when this token's scan rate is past the anomaly
   * threshold (still allowed). Logged here, once the token is resolved, so
   * the warning carries the token id an operator revokes by.
   */
  rateAnomaly?: { hitsUsed: number; threshold: number; limit: number };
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
       * Badge scan of an attendee who turned badge-scan sharing off (or a
       * code that matches no scannable badge): no lead is captured and no
       * personal data is returned. Not an error
       * for the device (the route answers 200), so an offline queue won't
       * retry it.
       */
      ok: false;
      sharingOff: true;
      error: string;
      status?: undefined;
    }
  | { ok: false; status: 400 | 401 | 409; error: string; sharingOff?: undefined };

/** The contact fields a badge scan must not carry. */
export const LEAD_CONTACT_FIELDS = ["firstName", "lastName", "email", "companyName", "jobTitle"] as const;

/**
 * The contact fields actually supplied: anything but undefined, null or a
 * blank string (an empty form sends blanks). The one rule for "a badge scan
 * carries no contact fields", used by the route on the raw body and here on
 * the normalized input (r4685404125).
 */
export function suppliedContactFields(fields: Partial<Record<string, unknown>> | undefined): string[] {
  if (!fields) return [];
  return LEAD_CONTACT_FIELDS.filter((field) => {
    const value = fields[field];
    return value !== undefined && value !== null && !(typeof value === "string" && value.trim() === "");
  });
}

function hasAnyContactField(contact: LeadContactInput | undefined): boolean {
  return suppliedContactFields(contact).length > 0;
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

/** The registration fields a badge capture copies into the lead. */
export type BadgeHolderSnapshot = {
  clerkUserId: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string;
  organization: string | null;
  jobTitle: string | null;
};


/**
 * Re-read a badge's registration inside a transaction, FOR SHARE: the row
 * must still have this badge code and a scannable status, and a concurrent
 * transfer or cancellation (an UPDATE) waits until the transaction ends.
 * Returns null when the badge no longer matches.
 */
export async function readBadgeHolderForShare(
  tx: Pick<Prisma.TransactionClient, "$queryRaw">,
  input: { registrationId: string; badgeCode: string }
): Promise<BadgeHolderSnapshot | null> {
  const rows = await tx.$queryRaw<BadgeHolderSnapshot[]>`
    SELECT "clerkUserId", "firstName", "lastName", "email", "organization", "jobTitle"
    FROM "Registration"
    WHERE "id" = ${input.registrationId}
      AND "qrCode" = ${input.badgeCode}
      AND "status"::text = ANY(${[...SCANNABLE_REGISTRATION_STATUSES]})
    FOR SHARE`;
  return rows.length === 1 ? rows[0] : null;
}

function sameHolderSnapshot(a: BadgeHolderSnapshot, b: BadgeHolderSnapshot): boolean {
  return (
    a.clerkUserId === b.clerkUserId &&
    a.firstName === b.firstName &&
    a.lastName === b.lastName &&
    a.email === b.email &&
    a.organization === b.organization &&
    a.jobTitle === b.jobTitle
  );
}

function withoutContact(lead: LeadPublicFields): LeadPublicFields {
  return {
    ...lead,
    firstName: null,
    lastName: null,
    email: null,
    companyName: null,
    jobTitle: null,
  };
}

function sameAddress(a: string | null | undefined, b: string | null | undefined): boolean {
  // The consent lookup's own normalizer, so "the address whose sharing was
  // checked" means the same thing here as there (r4685405016).
  const left = typeof a === "string" ? normalizeConsentEmail(a) : "";
  const right = typeof b === "string" ? normalizeConsentEmail(b) : "";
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
  if (input.rateAnomaly) {
    log.warn("booth_lead_capture_rate_anomaly", {
      code: "BOOTH_CAPTURE_RATE_ANOMALY",
      tokenId: token.id,
      ...input.rateAnomaly,
    });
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

  // The lead this token already stored under this idempotency key, and how it
  // was captured: a badge-derived lead has a disclosure audit naming its
  // registration and holder; a manual lead has none.
  const findEarlierCapture = async (registrationId?: string) => {
    const existing = await prisma.lead.findUnique({
      where: {
        capturedByTokenId_idempotencyKey: {
          capturedByTokenId: token.id,
          idempotencyKey: input.idempotencyKey,
        },
      },
    });
    if (!existing) return null;
    const origin = await prisma.auditLog.findFirst({
      where: {
        action: BADGE_DISCLOSE_ACTION,
        entityType: "Registration",
        // Narrowed to the scanned registration when the badge resolved.
        ...(registrationId ? { entityId: registrationId } : {}),
        diff: { path: ["leadId"], equals: existing.id },
      },
      select: { entityId: true, diff: true },
    });
    return { existing, origin: origin ?? null };
  };

  let contactInput: LeadContactInput = input.contact ?? {};
  let badge: {
    eventId: string;
    registration: BadgeHolderSnapshot & { id: string };
  } | null = null;
  if (isBadgeScan) {
    // The QR is only a pointer. Resolve it here, inside this sponsor's event;
    // contact details are released only while the holder's badge-scan
    // sharing is on, checked inside the write transaction below.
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
      // An offline queue retrying a scan this device already saved, whose
      // badge stopped resolving since (the ticket was transferred, which
      // issues a new code, or cancelled): confirm the earlier save so staff
      // don't think it was lost, and share nothing about anyone.
      // Only a true retry: the earlier disclosure must have recorded this same
      // code's hash, not just any badge lead under this key.
      const earlier = await findEarlierCapture();
      if (earlier?.origin && auditBadgeCodeHash(earlier.origin.diff) === hashBadgeCode(badgeCode as string)) {
        return {
          ok: true,
          lead: withoutContact(leadPublicFields(earlier.existing, eventSponsorId)),
          created: false,
        };
      }
      log.info("booth_badge_scan_no_disclosure", {
        tokenId: token.id,
        reason: "unresolved",
      });
      return { ok: false, sharingOff: true, error: BADGE_SHARING_OFF };
    }
    badge = { eventId: sponsor.eventId, registration };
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


  // A badge replay is the same registration scanned with the same badge code,
  // which the disclosure audit records as a hash. A Clerk id is not a holder
  // identity: a buyer's id is stamped on the colleagues' registrations they
  // bought. Matching the replay says only that the earlier save happened;
  // whether its details come back is decided separately, by badge-scan
  // sharing for the current holder's email.
  // Every disclosure row this code writes carries the hash, so one without it
  // never matches: there is no weaker fallback.
  const isSameBadgeCapture = (
    earlier: NonNullable<Awaited<ReturnType<typeof findEarlierCapture>>>
  ): boolean => {
    if (!badge || earlier.origin?.entityId !== badge.registration.id) return false;
    const recordedHash = auditBadgeCodeHash(earlier.origin.diff);
    return recordedHash !== null && recordedHash === hashBadgeCode(badgeCode as string);
  };

  try {
    let outcome: { kind: "created"; lead: Lead } | { kind: "changed" } | { kind: "sharing-off" };
    if (badge) {
      const { eventId: badgeEventId, registration } = badge;
      // A badge disclosure and its audit commit together, or not at all, after
      // checkBadgeDisclosure's locked re-reads.
      outcome = await prisma.$transaction(
        async (tx) => {
          const check = await checkBadgeDisclosure(tx, badge as NonNullable<typeof badge>, badgeCode as string);
          if (check.kind === "changed") return { kind: "changed" } as const;
          if (check.kind === "sharing-off") {
            log.info("booth_badge_scan_no_disclosure", {
              tokenId: token.id,
              reason: `sharing_off_${check.basis}`,
            });
            return { kind: "sharing-off" } as const;
          }
          const created = await tx.lead.create({ data });
          // No personal data in the diff: identifiers and the legal basis only.
          await tx.auditLog.create({
            data: {
              actorType: "API_KEY",
              actorId: `booth_token:${token.id}`,
              action: BADGE_DISCLOSE_ACTION,
              entityType: "Registration",
              entityId: registration.id,
              diff: {
                eventId: badgeEventId,
                eventSponsorId,
                leadId: created.id,
                holderUserId: registration.clerkUserId,
                badgeCodeHash: hashBadgeCode(badgeCode as string),
                // A badge scan is consent to share with the scanning sponsor;
                // "choice" if the attendee confirmed it, "default" if not.
                basis: "badge_scan_consent",
                sharingBasis: check.basis,
              },
            },
          });
          return { kind: "created", lead: created } as const;
        },
        { maxWait: 5_000, timeout: 10_000 }
      );
    } else {
      outcome = { kind: "created", lead: await prisma.lead.create({ data }) };
    }

    if (outcome.kind === "changed") {
      return { ok: false, status: 409, error: BADGE_CAPTURE_RETRY };
    }
    if (outcome.kind === "sharing-off") {
      // A retry of a scan that was saved before the attendee stopped sharing:
      // say it was saved, but return none of their details.
      const earlier = await findEarlierCapture(badge?.registration.id);
      if (earlier && isSameBadgeCapture(earlier)) {
        return {
          ok: true,
          lead: withoutContact(leadPublicFields(earlier.existing, eventSponsorId)),
          created: false,
        };
      }
      return { ok: false, sharingOff: true, error: BADGE_SHARING_OFF };
    }
    return { ok: true, lead: leadPublicFields(outcome.lead, eventSponsorId), created: true };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;

    // Offline replay: unique (capturedByTokenId, idempotencyKey) — return existing.
    const earlier = await findEarlierCapture(badge?.registration.id);
    if (!earlier) {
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
    // A badge replay must be the same badge capture (sharing is re-checked
    // for this holder below); a manual request may never replay a
    // badge-derived lead. Emails aren't unique per event, so the registration
    // id is the identity that counts, with the holder check for transfers.
    const replayed = leadPublicFields(earlier.existing, eventSponsorId);
    const sameOrigin = isBadgeScan
      ? isSameBadgeCapture(earlier)
      : earlier.origin === null;
    if (!sameOrigin) {
      return { ok: false, status: 400, error: BADGE_REPLAY_CONFLICT };
    }
    if (badge) {
      // The create transaction ended with the unique violation and released
      // its locks, so a withdrawal, transfer, or cancellation may have
      // committed since. Re-check both under the same locks before returning
      // any contact details.
      const replayState = await prisma.$transaction(
        (tx) => checkBadgeDisclosure(tx, badge as NonNullable<typeof badge>, badgeCode as string),
        { maxWait: 5_000, timeout: 10_000 }
      );
      if (replayState.kind === "changed") {
        return { ok: false, status: 409, error: BADGE_CAPTURE_RETRY };
      }
      // Sharing was just checked for the current holder's email. The stored
      // lead may hold someone else's details (a registration edited to another
      // person who shares the buyer's Clerk id, or an email changed since), so
      // return them only when they are the address whose sharing was checked.
      if (replayState.kind === "sharing-off" || !sameAddress(replayed.email, contact.email)) {
        return { ok: true, lead: withoutContact(replayed), created: false };
      }
    }
    return { ok: true, lead: replayed, created: false };
  }
}

