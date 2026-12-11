/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Use registry error codes so API responses, logs, and docs/TROUBLESHOOTING.md share a stable
 * vocabulary. Keep AppError creation independent of external error-tracking services.
 */

import { VOLUNTEER_RECORDS_BLOCK_DELETE } from "./event-lifecycle-policy";
import { NextResponse } from "next/server";

/** Major product areas covered by the registry. */
export type ErrorArea =
  | "auth"
  | "registration"
  | "payment"
  | "sms"
  | "email"
  | "integration"
  | "job"
  | "api"
  | "database"
  | "client";

export type ErrorCodeDefinition = {
  /** Stable machine-readable code, e.g. ERR_AUTH_001 */
  code: string;
  /** Default human-readable message safe to show end users */
  message: string;
  /** Suggested HTTP status when this surfaces via an API route */
  httpStatus: number;
  area: ErrorArea;
  /** Short operator-facing summary for TROUBLESHOOTING.md */
  summary: string;
};

/**
 * Canonical registry. Add new codes here; never renumber existing ones.
 * Naming: ERR_<AREA>_<NNN> where AREA is AUTH | REG | PAY | SMS | EMAIL |
 * INT | JOB | API | DB | CLI.
 */
export const ERROR_CODES = {
  // ── Auth (Clerk) ────────────────────────────────────────────────────
  ERR_AUTH_001: {
    code: "ERR_AUTH_001",
    message: "Authentication required",
    httpStatus: 401,
    area: "auth",
    summary: "Caller is not signed in",
  },
  ERR_AUTH_002: {
    code: "ERR_AUTH_002",
    message: "You do not have permission to perform this action",
    httpStatus: 403,
    area: "auth",
    summary: "Authenticated but wrong role or insufficient scope",
  },
  ERR_AUTH_003: {
    code: "ERR_AUTH_003",
    message: "Setup required",
    httpStatus: 503,
    area: "auth",
    summary: "Clerk is unconfigured or using placeholder keys",
  },
  ERR_AUTH_004: {
    code: "ERR_AUTH_004",
    message: "Session is invalid or expired",
    httpStatus: 401,
    area: "auth",
    summary: "Clerk session token rejected",
  },

  // ── Registration ────────────────────────────────────────────────────
  ERR_REG_001: {
    code: "ERR_REG_001",
    message: "Registration not found",
    httpStatus: 404,
    area: "registration",
    summary: "Registration id missing or does not match event",
  },
  ERR_REG_002: {
    code: "ERR_REG_002",
    message: "This registration can no longer be completed",
    httpStatus: 409,
    area: "registration",
    summary: "Registration status blocks payment or confirmation",
  },
  ERR_REG_003: {
    code: "ERR_REG_003",
    message: "Your reserved spot expired. Please register again.",
    httpStatus: 409,
    area: "registration",
    summary: "Inventory hold / reservation expired",
  },
  ERR_REG_004: {
    code: "ERR_REG_004",
    message: "Missing required registration parameters",
    httpStatus: 400,
    area: "registration",
    summary: "Checkout or register call missing registrationId/eventSlug",
  },
  ERR_REG_005: {
    code: "ERR_REG_005",
    message: "This confirmation link is invalid or has expired.",
    httpStatus: 401,
    area: "registration",
    summary: "Confirmation capability token missing, malformed, expired, wrong event, or registration mismatch",
  },

  // ── Payments (Stripe) ───────────────────────────────────────────────
  ERR_PAY_001: {
    code: "ERR_PAY_001",
    message:
      "Online payment is not configured yet. Please contact the event organizers.",
    httpStatus: 503,
    area: "payment",
    summary: "STRIPE_SECRET_KEY missing or placeholder",
  },
  ERR_PAY_002: {
    code: "ERR_PAY_002",
    message: "Payment not completed",
    httpStatus: 400,
    area: "payment",
    summary: "Checkout Session payment_status is not paid",
  },
  ERR_PAY_003: {
    code: "ERR_PAY_003",
    message: "Invalid webhook signature",
    httpStatus: 401,
    area: "payment",
    summary: "Stripe webhook signature verification failed",
  },
  ERR_PAY_004: {
    code: "ERR_PAY_004",
    message: "Webhook secret not configured",
    httpStatus: 500,
    area: "payment",
    summary: "STRIPE_WEBHOOK_SECRET missing",
  },
  ERR_PAY_005: {
    code: "ERR_PAY_005",
    message: "Missing payment metadata",
    httpStatus: 400,
    area: "payment",
    summary: "Checkout Session lacks registrationId/eventId metadata",
  },
  ERR_PAY_006: {
    code: "ERR_PAY_006",
    message: "Missing stripe-signature header",
    httpStatus: 401,
    area: "payment",
    summary: "Stripe webhook request missing signature header",
  },
  ERR_PAY_007: {
    code: "ERR_PAY_007",
    message: "Payment processing failed",
    httpStatus: 502,
    area: "payment",
    summary: "Stripe API or confirmation step failed",
  },

  // ── SMS (Twilio) ────────────────────────────────────────────────────
  ERR_SMS_001: {
    code: "ERR_SMS_001",
    message: "SMS is not configured",
    httpStatus: 503,
    area: "sms",
    summary: "Twilio credentials missing — send skipped",
  },
  ERR_SMS_002: {
    code: "ERR_SMS_002",
    message: "Invalid phone number",
    httpStatus: 400,
    area: "sms",
    summary: "Phone could not be normalized to E.164",
  },
  ERR_SMS_003: {
    code: "ERR_SMS_003",
    message: "SMS delivery failed",
    httpStatus: 502,
    area: "sms",
    summary: "Twilio rejected the message or network error",
  },
  ERR_SMS_004: {
    code: "ERR_SMS_004",
    message: "SMS body must be 1 to 1600 characters",
    httpStatus: 400,
    area: "sms",
    summary: "SMS body empty or over Twilio limit",
  },

  // ── Email (Resend) ──────────────────────────────────────────────────
  ERR_EMAIL_001: {
    code: "ERR_EMAIL_001",
    message: "Email is not configured",
    httpStatus: 503,
    area: "email",
    summary: "RESEND_API_KEY missing — send skipped",
  },
  ERR_EMAIL_002: {
    code: "ERR_EMAIL_002",
    message: "Email delivery failed",
    httpStatus: 502,
    area: "email",
    summary: "Resend rejected the message or network error",
  },
  ERR_EMAIL_003: {
    code: "ERR_EMAIL_003",
    message: "Missing svix signature headers",
    httpStatus: 401,
    area: "email",
    summary: "Resend/Svix webhook request missing svix-id/timestamp/signature",
  },
  ERR_EMAIL_004: {
    code: "ERR_EMAIL_004",
    message: "Invalid webhook signature",
    httpStatus: 401,
    area: "email",
    summary: "Resend/Svix webhook signature verification failed",
  },

  // ── Third-party integrations ────────────────────────────────────────
  ERR_INT_001: {
    code: "ERR_INT_001",
    message: "Integration is not configured",
    httpStatus: 503,
    area: "integration",
    summary: "Required integration env vars missing",
  },
  ERR_INT_002: {
    code: "ERR_INT_002",
    message: "Integration request failed",
    httpStatus: 502,
    area: "integration",
    summary: "Upstream integration returned an error",
  },
  ERR_INT_003: {
    code: "ERR_INT_003",
    message: "Failed to initialize integration provider",
    httpStatus: 500,
    area: "integration",
    summary: "ESP/CRM/ads provider factory threw",
  },

  // ── Inngest / background jobs ───────────────────────────────────────
  ERR_JOB_001: {
    code: "ERR_JOB_001",
    message: "Background job failed",
    httpStatus: 500,
    area: "job",
    summary: "Inngest function step threw or returned failure",
  },
  ERR_JOB_002: {
    code: "ERR_JOB_002",
    message: "Job dependency unavailable",
    httpStatus: 503,
    area: "job",
    summary: "Job skipped or failed because an optional service is unconfigured",
  },
  ERR_JOB_003: {
    code: "ERR_JOB_003",
    message: "Job delivery failed",
    httpStatus: 502,
    area: "job",
    summary: "Job could not deliver email/SMS to a recipient",
  },
  ERR_JOB_004: {
    code: "ERR_JOB_004",
    message: "Data-subject request stuck in PROCESSING",
    httpStatus: 500,
    area: "job",
    summary:
      "Watchdog found a DataSubjectRequest still PROCESSING past the stale threshold; marked FAILED for admin re-trigger",
  },

  // ── Generic API ─────────────────────────────────────────────────────
  ERR_API_001: {
    code: "ERR_API_001",
    message: "Bad request",
    httpStatus: 422,
    area: "api",
    summary: "Request validation failed",
  },
  ERR_API_002: {
    code: "ERR_API_002",
    message: "Not found",
    httpStatus: 404,
    area: "api",
    summary: "Resource does not exist or is not visible",
  },
  ERR_API_003: {
    code: "ERR_API_003",
    message: "Invalid JSON body",
    httpStatus: 400,
    area: "api",
    summary: "Request body is not valid JSON",
  },
  ERR_API_004: {
    code: "ERR_API_004",
    message: "Internal server error",
    httpStatus: 500,
    area: "api",
    summary: "Unhandled server exception",
  },
  ERR_API_005: {
    code: "ERR_API_005",
    message: "Method not allowed",
    httpStatus: 405,
    area: "api",
    summary: "HTTP method not supported for this route",
  },
  ERR_API_006: {
    code: "ERR_API_006",
    message: "Request conflicts with current resource state",
    httpStatus: 409,
    area: "api",
    summary: "Valid request rejected because of current state (duplicate, already-open, already-processed)",
  },

  // Action refusals share this registry; clients render local copy by code across rolling releases.
  ERR_API_007: { code: "ERR_API_007", message: "Changes were not saved. Check your access and try again.", httpStatus: 422, area: "api", summary: "Save refused before writing" },
  ERR_API_008: { code: "ERR_API_008", message: "Event logo URL must be a site-relative path or a valid public HTTPS web address.", httpStatus: 422, area: "api", summary: "Invalid branding URL" },
  ERR_API_009: { code: "ERR_API_009", message: "Travel settings were not saved. Give every hotel a name or remove its row.", httpStatus: 422, area: "api", summary: "Invalid travel content" },
  ERR_API_010: { code: "ERR_API_010", message: "External ticket URL must be a valid HTTPS web address.", httpStatus: 422, area: "api", summary: "Invalid ticket URL" },
  ERR_API_011: { code: "ERR_API_011", message: "Agent avatar URL must be a valid web address.", httpStatus: 422, area: "api", summary: "Invalid avatar URL" },
  ERR_API_012: { code: "ERR_API_012", message: "ROI values must be realistic (100,000 or less).", httpStatus: 422, area: "api", summary: "Invalid justification ROI" },
  ERR_API_013: { code: "ERR_API_013", message: VOLUNTEER_RECORDS_BLOCK_DELETE, httpStatus: 409, area: "api", summary: "Preserved volunteer records prevent event deletion" },
  ERR_API_014: { code: "ERR_API_014", message: "Event was not deleted. Invoice cancellation could not be completed.", httpStatus: 409, area: "api", summary: "Event deletion stopped before its transaction" },
  ERR_INT_004: { code: "ERR_INT_004", message: "The webhook provider rejected the test message. Check that the webhook still exists and allows messages.", httpStatus: 422, area: "integration", summary: "Webhook test refused" },

  // ── Database ────────────────────────────────────────────────────────
  ERR_DB_001: {
    code: "ERR_DB_001",
    message: "Database connection failed",
    httpStatus: 503,
    area: "database",
    summary: "Cannot reach Postgres / Neon (e.g. Prisma P1001)",
  },
  ERR_DB_002: {
    code: "ERR_DB_002",
    message: "Database query failed",
    httpStatus: 500,
    area: "database",
    summary: "Prisma/query error that is not a simple not-found",
  },
  ERR_DB_003: {
    code: "ERR_DB_003",
    message: "Record not found",
    httpStatus: 404,
    area: "database",
    summary: "Expected row missing",
  },

  // ── Client (browser) ────────────────────────────────────────────────
  ERR_CLI_001: {
    code: "ERR_CLI_001",
    message: "Something went wrong in the browser",
    httpStatus: 500,
    area: "client",
    summary: "Uncaught React render error (error boundary)",
  },
  ERR_CLI_002: {
    code: "ERR_CLI_002",
    message: "A client request failed",
    httpStatus: 502,
    area: "client",
    summary: "Browser fetch/API call failed",
  },
} as const satisfies Record<string, ErrorCodeDefinition>;

export type ErrorCode = keyof typeof ERROR_CODES;

export type ErrorContext = Record<string, unknown>;

export type AppErrorOptions = {
  /** Override the default registry message (still human-readable). */
  message?: string;
  /** Override default HTTP status for this instance. */
  httpStatus?: number;
  /** Structured context for logs (never put secrets here). */
  context?: ErrorContext;
  /** Underlying cause for log chaining. */
  cause?: unknown;
  /**
   * When false, the public API body still includes `code` but operators
   * should treat `message` as already sanitized. Default true.
   */
  exposeMessage?: boolean;
};

/**
 * Typed application error. Prefer `appError(code)` over `throw new Error()`.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly area: ErrorArea;
  readonly context: ErrorContext | undefined;
  readonly exposeMessage: boolean;
  override readonly cause: unknown;

  constructor(code: ErrorCode, options: AppErrorOptions = {}) {
    const def = ERROR_CODES[code];
    const message = options.message ?? def.message;
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AppError";
    this.code = code;
    this.httpStatus = options.httpStatus ?? def.httpStatus;
    this.area = def.area;
    this.context = options.context;
    this.exposeMessage = options.exposeMessage ?? true;
    this.cause = options.cause;
    // Maintain prototype chain under older transpile targets.
    Object.setPrototypeOf(this, new.target.prototype);
  }

  /** Stable public payload for API JSON / toasts. */
  toPublicJSON(requestId?: string): PublicErrorBody {
    const body: PublicErrorBody = {
      error: this.exposeMessage ? this.message : ERROR_CODES[this.code].message,
      code: this.code,
    };
    if (requestId) body.requestId = requestId;
    return body;
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      httpStatus: this.httpStatus,
      area: this.area,
      context: this.context,
    };
  }
}

/** Public API / toast shape — always includes code + human message. */
export type PublicErrorBody = {
  error: string;
  code: ErrorCode | string;
  requestId?: string;
};

export function isErrorCode(value: string): value is ErrorCode {
  return Object.prototype.hasOwnProperty.call(ERROR_CODES, value);
}

export function getErrorDefinition(code: ErrorCode): ErrorCodeDefinition {
  return ERROR_CODES[code];
}

/** List all registry entries (docs generation / tests). */
export function listErrorCodes(): ErrorCodeDefinition[] {
  return Object.values(ERROR_CODES);
}

export function appError(code: ErrorCode, options?: AppErrorOptions): AppError {
  return new AppError(code, options);
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}

/**
 * Coerce any thrown value into an AppError. Unknowns become ERR_API_004.
 */
export function toAppError(
  value: unknown,
  fallback: ErrorCode = "ERR_API_004"
): AppError {
  if (isAppError(value)) return value;
  if (value instanceof Error) {
    return appError(fallback, {
      message: value.message || ERROR_CODES[fallback].message,
      cause: value,
    });
  }
  return appError(fallback, {
    message:
      typeof value === "string" && value.trim()
        ? value
        : ERROR_CODES[fallback].message,
    cause: value,
  });
}

/**
 * Map common Prisma / driver failures onto registry codes.
 * Safe to call from catch blocks; returns null when no mapping fits.
 */
export function mapDatabaseError(error: unknown): AppError | null {
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code?: unknown }).code ?? "")
      : "";

  // Prisma connection / reachability
  if (
    code === "P1001" ||
    code === "P1002" ||
    /can't reach database server/i.test(message) ||
    /connection.*(refused|timed out|reset)/i.test(message)
  ) {
    return appError("ERR_DB_001", { cause: error, context: { prismaCode: code || undefined } });
  }

  // Record not found
  if (code === "P2025" || /record to (update|delete) does not exist/i.test(message)) {
    return appError("ERR_DB_003", { cause: error, context: { prismaCode: code || undefined } });
  }

  if (code.startsWith("P") || /prisma/i.test(message)) {
    return appError("ERR_DB_002", {
      cause: error,
      // Do not leak raw SQL / connection strings to clients.
      message: ERROR_CODES.ERR_DB_002.message,
      context: { prismaCode: code || undefined },
    });
  }

  return null;
}

export type ErrorResponseInit = {
  /** Override message in the JSON body. */
  message?: string;
  /** Extra fields merged into the JSON body (e.g. field errors). */
  extra?: Record<string, unknown>;
  /** Correlation id from middleware (`x-request-id`). */
  requestId?: string;
  headers?: HeadersInit;
};

/**
 * Build a NextResponse JSON error with code + human message.
 * Prefer this over ad-hoc `NextResponse.json({ error: '...' })`.
 */
export function errorResponse(
  code: ErrorCode,
  init: ErrorResponseInit = {}
): NextResponse {
  const def = ERROR_CODES[code];
  const err = appError(code, { message: init.message });
  const body: PublicErrorBody & Record<string, unknown> = {
    ...err.toPublicJSON(init.requestId),
    ...(init.extra ?? {}),
  };
  return NextResponse.json(body, {
    status: def.httpStatus,
    headers: init.headers,
  });
}

/** Convert any thrown value into a standardized NextResponse. */
export function errorResponseFromUnknown(
  value: unknown,
  fallback: ErrorCode = "ERR_API_004",
  init: ErrorResponseInit = {}
): NextResponse {
  const mapped = mapDatabaseError(value) ?? toAppError(value, fallback);
  const body: PublicErrorBody & Record<string, unknown> = {
    ...mapped.toPublicJSON(init.requestId),
    ...(init.extra ?? {}),
  };
  // Unknown errors: prefer registry message so we don't leak internals.
  if (!isAppError(value) && !mapDatabaseError(value)) {
    body.error = init.message ?? ERROR_CODES[fallback].message;
    body.code = fallback;
  }
  return NextResponse.json(body, {
    status: mapped.httpStatus,
    headers: init.headers,
  });
}

/**
 * Format a stable toast / UI string: "message (ERR_XXX)".
 * Useful when the UI should surface the code for support tickets.
 */
export function formatErrorForUser(
  code: ErrorCode,
  message?: string
): string {
  const def = ERROR_CODES[code];
  return `${message ?? def.message} (${code})`;
}

/** Minimal server-action envelope. Refusals carry registry codes; server prose is not trusted by clients. */
export type ActionResult<T> = { ok: true; data: T } | { ok: false; code?: ErrorCode; error: string };
export function actionFailure(code: ErrorCode): ActionResult<never> & { ok: false } {
  return { ok: false, code, error: getErrorDefinition(code).message };
}
