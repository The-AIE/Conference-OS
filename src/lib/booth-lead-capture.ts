/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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

export function normalizeLeadContact(input: LeadContactInput): {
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

export type CaptureLeadInput = {
  rawToken: string;
  deviceFingerprint: string;
  idempotencyKey: string;
  contact: LeadContactInput;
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
  | { ok: false; status: 400 | 401; error: string };

function leadPublicFields(lead: Lead) {
  return {
    id: lead.id,
    eventSponsorId: lead.eventSponsorId,
    source: lead.source,
    capturedAt: lead.capturedAt,
    firstName: lead.firstName,
    lastName: lead.lastName,
    email: lead.email,
    companyName: lead.companyName,
    jobTitle: lead.jobTitle,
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

  const contact = normalizeLeadContact(input.contact);
  const capturedAt =
    input.capturedAt instanceof Date && !Number.isNaN(input.capturedAt.getTime())
      ? input.capturedAt
      : now;

  const data: Prisma.LeadCreateInput = {
    eventSponsor: { connect: { id: token.eventSponsorId } },
    source: "BOOTH_SCAN",
    capturedByToken: { connect: { id: token.id } },
    idempotencyKey: input.idempotencyKey,
    firstName: contact.firstName,
    lastName: contact.lastName,
    email: contact.email,
    companyName: contact.companyName,
    jobTitle: contact.jobTitle,
    capturedAt,
  };

  try {
    const lead = await prisma.lead.create({ data });
    return { ok: true, lead: leadPublicFields(lead), created: true };
  } catch (error) {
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
    return { ok: true, lead: leadPublicFields(existing), created: false };
  }
}
