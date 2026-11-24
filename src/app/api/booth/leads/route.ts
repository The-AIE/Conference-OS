/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * POST /api/booth/leads — token-authenticated booth lead capture (#1249 F-39).
 *
 * Auth: Bearer raw token (or X-Booth-Staff-Token) + X-Device-Fingerprint.
 * Rate limit: per token id (not IP — conference NAT), 30/min.
 * Never logs the raw token.
 *
 * Two capture modes:
 * - Badge scan: send `badgeCode`, the opaque value read from the attendee's
 *   badge QR. The QR is only a pointer; the server resolves it within the
 *   sponsor's event and returns contact details unless the attendee turned
 *   badge-scan sharing off (a scan is consent to share with the scanning
 *   sponsor). If they did, or the code matches no scannable badge, nothing is
 *   stored and the response carries `sharingOff: true` and no attendee data.
 * - Manual entry: send the contact fields the booth staff typed in.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { isNextControlFlowError, parseBody } from "@/lib/api-validation";
import {
  BADGE_SHARING_OFF,
  BOOTH_AUTH_FAILURE,
  captureBoothLead,
  isBadgeCodeShape,
} from "@/lib/booth-lead-capture";
import { isUntrustedCiphertextInput } from "@/lib/lead-contact-encryption";
import { errorResponse, errorResponseFromUnknown } from "@/lib/errors";
import {
  BOOTH_LEAD_CAPTURE_ANOMALY_THRESHOLD,
  BOOTH_LEAD_CAPTURE_RATE_LIMIT,
  BOOTH_LEAD_CAPTURE_RATE_WINDOW_MS,
  hashBoothStaffToken,
  isBoothStaffTokenShape,
} from "@/lib/booth-staff-tokens";
import { createLogger } from "@/lib/logger";
import {
  checkRateLimit,
  rateLimitResponse,
} from "@/lib/rate-limit";

const log = createLogger("booth-lead-capture-api");

const CONTACT_FIELDS = ["firstName", "lastName", "email", "companyName", "jobTitle"] as const;

const boothLeadBodySchema = z
  .object({
    deviceFingerprint: z.unknown().optional(),
    idempotencyKey: z.unknown().optional(),
    capturedAt: z.unknown().optional(),
    /**
     * Opaque code from the attendee's badge QR (no personal data in it).
     * Omit it or send null for manual entry; a string must have a badge
     * code's shape (see isBadgeCodeShape).
     */
    badgeCode: z
      .string()
      .trim()
      .min(1, "badgeCode must be a nonempty string, or null for manual entry.")
      .max(128, "badgeCode is too long.")
      .refine(isBadgeCodeShape, "badgeCode isn't a badge code: use 8 to 128 letters, digits, '_', ':' or '-' (or an imported 'eb:' code).")
      .nullish(),
    firstName: z.unknown().optional(),
    lastName: z.unknown().optional(),
    email: z.unknown().optional(),
    companyName: z.unknown().optional(),
    jobTitle: z.unknown().optional(),
  })
  .passthrough()
  // A badge scan carries no contact fields. Checked here, before the route
  // turns a non-string field into null, so `{ badgeCode, email: {...} }` is
  // refused rather than saved as a badge-only scan. Blank strings (an empty
  // form) don't count as supplied.
  .superRefine((body, ctx) => {
    if (typeof body.badgeCode !== "string") return;
    const supplied = CONTACT_FIELDS.filter((field) => {
      const value = body[field];
      return value !== undefined && value !== null && !(typeof value === "string" && value.trim() === "");
    });
    if (supplied.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["badgeCode"],
        message: `Send either a badge code or contact fields, not both (got ${supplied.join(", ")}).`,
      });
    }
  });

function extractRawToken(request: NextRequest): string | null {
  const headerToken = request.headers.get("x-booth-staff-token")?.trim();
  if (headerToken) return headerToken;
  const auth = request.headers.get("authorization")?.trim();
  if (!auth) return null;
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  return m?.[1]?.trim() || null;
}

/**
 * Which error a request gets when several things are wrong, in order. None of
 * the first three reads the database.
 * 1. 401: no booth token, or one that isn't token-shaped.
 * 2. 429: this token is over its scan rate. Every request counts, malformed
 *    ones included, so a stuck device is throttled like any other.
 * 3. 400 for unparseable JSON, 422 when a field fails validation (the
 *    message names the field), including a badge code without a badge
 *    code's shape.
 * 4. 401: a well-formed token that is unknown, expired, or revoked
 *    (captureBoothLead decides this).
 */
export async function POST(request: NextRequest) {
  try {
    const rawToken = extractRawToken(request);
    if (!rawToken || !isBoothStaffTokenShape(rawToken)) {
      return errorResponse("ERR_AUTH_001", { message: BOOTH_AUTH_FAILURE.error });
    }

    /**
     * Per-token ceiling: 30 requests / 60s (see BOOTH_LEAD_CAPTURE_RATE_LIMIT),
     * keyed by a 64-bit prefix of the token's hash, so no database read is
     * needed to count a request, the full hash (the lookup key for the token)
     * is never stored, and legitimate booth devices behind shared conference
     * wifi NAT are not blocked by unrelated peers on the same public IP. An
     * unknown token is still counted, and still gets 401 from captureBoothLead.
     */
    const tokenHash = hashBoothStaffToken(rawToken);
    const tokenRef = tokenHash.slice(0, 12);
    const rl = await checkRateLimit({
      bucket: "booth:lead-capture",
      key: `token:${tokenHash.slice(0, 16)}`,
      limit: BOOTH_LEAD_CAPTURE_RATE_LIMIT,
      windowMs: BOOTH_LEAD_CAPTURE_RATE_WINDOW_MS,
      failOpenOnBackendError: false,
    });
    if (!rl.allowed) {
      // No database read before a 429, so the token id isn't known here.
      // tokenRef is the first 12 hex characters of BoothStaffToken.tokenHash:
      // find the token with a prefix match on that column.
      log.warn("booth_lead_capture_rate_anomaly", {
        code: "BOOTH_CAPTURE_RATE_LIMIT",
        tokenRef,
        limit: rl.limit,
        remaining: rl.remaining,
      });
      return rateLimitResponse(rl, "Too many scans for this booth token. Try again shortly.");
    }
    // Threshold anomaly signal (still allowed): sustained high scan rate.
    // captureBoothLead logs it with the token id once the token resolves.
    const hitsUsed = rl.limit - rl.remaining;
    const rateAnomaly =
      hitsUsed >= BOOTH_LEAD_CAPTURE_ANOMALY_THRESHOLD
        ? { hitsUsed, threshold: BOOTH_LEAD_CAPTURE_ANOMALY_THRESHOLD, limit: rl.limit }
        : undefined;

    // Validate the body before any database read, so a malformed badge code
    // (a vCard, an email address) never reaches one. No message override: a
    // schema failure names its field (badgeCode is the only field validated
    // here); unparseable JSON has its own response.
    const parsed = await parseBody(boothLeadBodySchema, request);
    if (parsed instanceof Response) return parsed;
    const record = parsed;

    // Finding 1: reject ciphertext-shaped contact fields at the HTTP
    // boundary so they never reach seal/open (defense in depth).
    if (
      isUntrustedCiphertextInput(record.firstName) ||
      isUntrustedCiphertextInput(record.lastName) ||
      isUntrustedCiphertextInput(record.email) ||
      isUntrustedCiphertextInput(record.companyName) ||
      isUntrustedCiphertextInput(record.jobTitle)
    ) {
      return errorResponse("ERR_API_001", { message: "Invalid contact field." });
    }

    const deviceFingerprint =
      (typeof record.deviceFingerprint === "string" ? record.deviceFingerprint : null) ||
      request.headers.get("x-device-fingerprint")?.trim() ||
      "";
    const idempotencyKey = typeof record.idempotencyKey === "string" ? record.idempotencyKey : "";

    let capturedAt: Date | null = null;
    if (typeof record.capturedAt === "string" && record.capturedAt.trim()) {
      const d = new Date(record.capturedAt);
      if (!Number.isNaN(d.getTime())) capturedAt = d;
    }

    const result = await captureBoothLead({
      rawToken,
      deviceFingerprint,
      idempotencyKey,
      capturedAt,
      rateAnomaly,
      badgeCode: record.badgeCode ?? null,
      contact: {
        firstName: typeof record.firstName === "string" ? record.firstName : null,
        lastName: typeof record.lastName === "string" ? record.lastName : null,
        email: typeof record.email === "string" ? record.email : null,
        companyName: typeof record.companyName === "string" ? record.companyName : null,
        jobTitle: typeof record.jobTitle === "string" ? record.jobTitle : null,
      },
    });

    if (!result.ok && result.sharingOff) {
      // Badge scan with sharing off (or no scannable badge): nothing stored, nothing
      // about the attendee returned. 200 so an offline queue treats it as
      // handled and doesn't retry; success: false so no client mistakes it for
      // a save (only badge requests, which are new, can get this response).
      return NextResponse.json(
        {
          success: false,
          created: false,
          lead: null,
          sharingOff: true,
          message: BADGE_SHARING_OFF,
        },
        { status: 200 }
      );
    }

    if (!result.ok) {
      // 409: the badge changed mid-save (e.g. a ticket transfer); the device
      // should rescan, not drop the capture as invalid input.
      return errorResponse(
        result.status === 401
          ? "ERR_AUTH_001"
          : result.status === 409
            ? "ERR_API_006"
            : "ERR_API_001",
        { message: result.error }
      );
    }

    return NextResponse.json(
      {
        success: true,
        created: result.created,
        lead: {
          id: result.lead.id,
          eventSponsorId: result.lead.eventSponsorId,
          source: result.lead.source,
          capturedAt: result.lead.capturedAt.toISOString(),
          firstName: result.lead.firstName,
          lastName: result.lead.lastName,
          email: result.lead.email,
          companyName: result.lead.companyName,
          jobTitle: result.lead.jobTitle,
        },
      },
      { status: result.created ? 201 : 200 }
    );
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
