/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { ERROR_CODES, type ErrorCode } from "../errors";
import type { SessionSpeakerErrorCode } from "../session-speaker-service";
import { TRACK_ICON_TOKENS } from "../../components/homepage/track-icon-tokens";

const speakerErrors = {
  not_found: { message: "not_found: Session speaker resource not found.", status: 404 },
  invalid_input: { message: "invalid_input: Invalid session speaker input.", status: 422 },
  conflict: { message: "conflict: The speaker change conflicts with the current session lineup.", status: 409 },
  internal_error: { message: "internal_error: The speaker change could not be saved.", status: 500 },
} satisfies Record<SessionSpeakerErrorCode, { message: string; status: number }>;

// Legacy untyped business errors are exposed only by exact, fixed vocabulary.
const publicMessages = new Set([
  "Event not found", "Event not found.", "Track not found", "Venue not found.", "Room not found.",
  "Track name already exists in this event", "Audit write failed", "Failed to read venues.",
  "Failed to save venue.", "Failed to save room.", "eventId is required",
  "eventId does not match this API key's event scope", "No updatable track fields provided",
  "Track is outside this API key's event scope",
  "name must be a trimmed string of 1 to 120 Unicode code points", "description must be a string or null",
  "marketingDescription must be a string or null", "marketingDescription must be at most 600 characters",
  "orderIndex must be an integer from 0 to 999", "listed must be a boolean",
  `icon must be null or one of: ${TRACK_ICON_TOKENS.join(", ")}`,
  "Missing required parameter: eventId", "Missing required parameter: projectId",
  "Project data unavailable", "Project not found", "Invalid limit: expected an integer from 1 to 200",
  "Segment is outside this API key's event scope",
  "VALIDATION: Invalid or unknown selector fields.", "VALIDATION: Supply eventId or venueId, not both.",
  "VALIDATION: list_venues accepts eventId only.", "VALIDATION: eventId is required.",
  "VALIDATION: dryRun and confirm must be booleans and cannot both be true.",
  "No built-in policy fields provided", "Unknown parameter: refund_policy", "Unknown parameter: organizationId",
  "Multiple custom policies share this exact title; pass id. No write.",
  "Concurrent custom-policy change for this title; refused with no write.", "Custom policy not found for this event.",
  "Creating a custom policy requires title, body, and isPublished", "isPublished must be a boolean", "displayOrder must be an integer",
  "docType: Unknown document type.", "title: A title is required.", "title: Title must be 200 characters or fewer.",
  "body: Body markdown is required.", "effectiveDate: That date is not valid.",
  "body: Unresolved legal placeholders cannot be published: [ORGANISATION NAME].",
  "body: Refusing to publish an unmodified legal fallback template. A published row suppresses the template notice and is snapshotted into TermsAcceptance.",
]);
const venueFields = new Set(["id", "eventId", "venueId", "name", "address", "city", "state", "zip", "country", "website", "mapUrl", "parkingInfo", "accessibilityInfo", "emergencyContact", "floorPlanUrl", "wifiNetwork", "wifiPassword", "capacity", "softCapacity", "roomType", "floor", "building", "avEquipment", "accessibleEntrance", "notes", "isActive"]);
const venueReasons = new Set(["Invalid field", "Invalid URL", "Capacity must be a positive whole number when set", "Soft capacity cannot exceed capacity"]);

/** One fail-closed transport classification; never retain error context, causes or provider text. */
export function mcpToolError(error: unknown, tool: string) {
  const fallback = tool === "create_track" ? "Failed to create track" : ERROR_CODES.ERR_API_004.message;
  try {
    if (error !== null && typeof error === "object") {
      const code = Object.getOwnPropertyDescriptor(error, "code")?.value;
      if (typeof code === "string" && Object.hasOwn(ERROR_CODES, code)) {
        const definition = ERROR_CODES[code as ErrorCode];
        return { code: -32000, message: definition.message, data: { code: definition.code, status: definition.httpStatus } };
      }
      if ((tool === "create_speaker" || tool === "unlink_speaker_from_session") && typeof code === "string" && Object.hasOwn(speakerErrors, code)) {
        const definition = speakerErrors[code as SessionSpeakerErrorCode];
        return { code: -32000, message: definition.message, data: { code, status: definition.status } };
      }
      const message = Object.getOwnPropertyDescriptor(error, "message")?.value;
      if (typeof message === "string" && publicMessages.has(message)) return { code: -32000, message };
      if (typeof message === "string" && /^(budgetedCents|actualCents) (must be|exceeds)/.test(message)) {
        return { code: -32000, message: "Cents must be finite non-negative integer numbers; currency strings are not accepted" };
      }
      if (typeof message === "string" && message.startsWith("body: Unsubstituted template tokens")) {
        return { code: -32000, message: message.includes("{{REFUND_DEADLINE}}")
          ? "body: Unsubstituted template tokens: {{REFUND_DEADLINE}} requires a featured event refund deadline."
          : "body: Unsubstituted template tokens cannot be published." };
      }
      if (typeof message === "string" && message.startsWith("VALIDATION: ")) {
        const [, fields, reason] = message.split(": ");
        const safe = venueReasons.has(reason) && fields.split(", ").every(field => venueFields.has(field));
        return { code: -32000, message: safe ? `VALIDATION: ${fields}: ${reason}` : "VALIDATION: Invalid field" };
      }
    }
  } catch { /* Even hostile error objects must use the fixed fallback. */ }
  return { code: -32000, message: fallback };
}
