/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Browser-side error capture helpers (#516).
 *
 * Safe for client bundles — does not import server-only modules. Tags
 * console errors with registry codes so support can match
 * docs/TROUBLESHOOTING.md. When Sentry is env-gated (#589), also forward
 * via dynamic import so unconfigured deploys stay console-only.
 */

import {
  type ErrorCode,
  type PublicErrorBody,
  ERROR_CODES,
  formatErrorForUser,
  isErrorCode,
} from "@/lib/errors";
import { captureException } from "@/lib/sentry/capture";

export type ClientErrorPayload = {
  code: ErrorCode | string;
  message: string;
  context?: Record<string, unknown>;
  source?: string;
};

/**
 * Capture a client-side failure for operators (console structured log).
 * Never throws. Safe to call from event handlers and error boundaries.
 */
export function captureClientError(payload: ClientErrorPayload): void {
  const code = payload.code;
  const entry = {
    level: "error" as const,
    time: new Date().toISOString(),
    service: "conference-os",
    scope: "client",
    source: payload.source ?? "client",
    code,
    message: payload.message,
    context: payload.context,
  };
  // eslint-disable-next-line no-console
  console.error(JSON.stringify(entry));

  // Best-effort Sentry forward (no-op without DSN). Never await — boundaries
  // and event handlers must stay sync/non-blocking.
  void captureException(new Error(payload.message || String(code)), {
    code,
    source: payload.source ?? "client",
    ...payload.context,
  });
}

/** Parse a standard API error body (`{ error, code }`). */
export function parseApiErrorBody(data: unknown): PublicErrorBody | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (typeof record.error !== "string") return null;
  const code =
    typeof record.code === "string" && record.code
      ? record.code
      : "ERR_API_004";
  const body: PublicErrorBody = { error: record.error, code };
  if (typeof record.requestId === "string") body.requestId = record.requestId;
  return body;
}

/**
 * Human + code string for toasts. Falls back to a generic client code.
 */
export function toastMessageFromUnknown(
  value: unknown,
  fallbackCode: ErrorCode = "ERR_CLI_002"
): string {
  if (value && typeof value === "object") {
    const parsed = parseApiErrorBody(value);
    if (parsed) {
      const code = isErrorCode(parsed.code) ? parsed.code : fallbackCode;
      return formatErrorForUser(code, parsed.error);
    }
    if ("message" in value && typeof (value as Error).message === "string") {
      return formatErrorForUser(fallbackCode, (value as Error).message);
    }
  }
  if (typeof value === "string" && value.trim()) {
    return formatErrorForUser(fallbackCode, value);
  }
  return formatErrorForUser(fallbackCode, ERROR_CODES[fallbackCode].message);
}
