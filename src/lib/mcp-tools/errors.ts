/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { appError, isAppError, toAppError, type ErrorCode } from "../errors";
import { SessionSpeakerServiceError, sessionSpeakerActionError, type SessionSpeakerErrorCode } from "../session-speaker-service";
import { VenueValidationError } from "../services/venue-validation";
import { AuditWriteError } from "../services/audited-write";

const speakerErrors = {
  not_found: ["ERR_API_002", "not_found: Session speaker resource not found."],
  invalid_input: ["ERR_API_001", "invalid_input: Invalid session speaker input."],
  conflict: ["ERR_API_006", "conflict: The speaker change conflicts with the current session lineup."],
  internal_error: ["ERR_API_004", "internal_error: The speaker change could not be saved."],
} satisfies Record<SessionSpeakerErrorCode, [ErrorCode, string]>;

/** Adapt canonical public errors to the existing JSON-RPC envelope for audited writers and speaker service errors. */
export function mcpToolError(error: unknown, tool: string) {
  const fallback = appError("ERR_API_004", tool === "create_track" ? { message: "Failed to create track" } : {});
  try {
    const venue = ["create_venue", "update_venue", "create_room", "update_room"].includes(tool);
    let publicError = isAppError(error) ? toAppError(error) : fallback;
    let legacyCode: string | undefined;
    if (error instanceof SessionSpeakerServiceError && Object.hasOwn(speakerErrors, error.code)) {
      const [code, message] = speakerErrors[error.code];
      publicError = appError(code, { message: error.code === "conflict" && (tool === "update_speaker" || tool === "update_session")
        ? `conflict: ${sessionSpeakerActionError(error).error}` : message });
      legacyCode = error.code;
    } else if (venue && error instanceof VenueValidationError) {
      publicError = error.toPublicError();
    } else if (error instanceof AuditWriteError) {
      publicError = appError("ERR_API_004", { message: "Audit write failed" });
    }
    const body = publicError.toPublicJSON();
    // Venue errors and untyped/internal failures historically have no error.data.
    const data = legacyCode || (!venue && isAppError(error) && publicError.code !== "ERR_API_004")
      ? { code: legacyCode ?? body.code, status: publicError.httpStatus } : undefined;
    return { code: -32000, message: body.error, ...(data ? { data } : {}) };
  } catch { /* Even hostile error objects must use the canonical fixed fallback. */ }
  return { code: -32000, message: fallback.toPublicJSON().error };
}

/**
 * The one transport boundary for a rejected tool call (#764). Classification is by type, never by text.
 * Typed public errors keep their fixed code and message for every tool. Database failures fail closed
 * to the fixed internal error, with no Prisma text. Audited writers and every other tool fail closed
 * on every other thrown value: a plain Error, a non-Error throw, and a lookalike object all return
 * the canonical public internal error for that tool, and that response does not include thrown text.
 */
export function mcpTransportError(error: unknown, tool: string, _audited: boolean) {
  return mcpToolError(error, tool);
}
