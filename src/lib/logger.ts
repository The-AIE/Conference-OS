/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Lightweight structured logging (#516).
 *
 * No Winston/Pino dependency — logs are JSON lines on console so they work
 * in Vercel, local Node, and (via the client shim) the browser. Every log
 * entry can carry an error code + free-form context for correlation with
 * docs/TROUBLESHOOTING.md and later external error reporting (F-46).
 */

import {
  type AppError,
  type ErrorCode,
  type ErrorContext,
  isAppError,
  toAppError,
} from "@/lib/errors";

export type LogLevel = "debug" | "info" | "warn" | "error";

export type LogFields = ErrorContext & {
  /** Registry error code when the event is an error/warning with one. */
  code?: ErrorCode | string;
  /** Logical scope, e.g. "twilio", "stripe-webhook", "morning-brief". */
  scope?: string;
  /** Correlation id from middleware (`x-request-id`). */
  requestId?: string;
};

export type LogEntry = {
  level: LogLevel;
  message: string;
  time: string;
  service: string;
  env: string;
  code?: string;
  scope?: string;
  requestId?: string;
  context?: ErrorContext;
  err?: {
    name: string;
    message: string;
    code?: string;
    stack?: string;
  };
};

/**
 * Mask an email so logs keep the first local character and the domain.
 * Empty / malformed input returns `[invalid]` and never throws.
 */
export function redactEmail(email: string): string {
  try {
    if (typeof email !== "string") return "[invalid]";
    const trimmed = email.trim();
    const at = trimmed.lastIndexOf("@");
    if (at <= 0 || at === trimmed.length - 1) return "[invalid]";
    const local = trimmed.slice(0, at);
    const domain = trimmed.slice(at + 1);
    if (!local || !domain || /\s/.test(domain) || /\s/.test(local)) {
      return "[invalid]";
    }
    return `${local.charAt(0)}***@${domain}`;
  } catch {
    return "[invalid]";
  }
}

/**
 * Mask a phone so logs keep only the last four digits (`***-***-1234`).
 * Empty / malformed input never throws.
 */
export function redactPhone(phone: string): string {
  try {
    if (typeof phone !== "string") return "[invalid]";
    const digits = phone.replace(/\D/g, "");
    if (!digits) return "[invalid]";
    return `***-***-${digits.slice(-4)}`;
  } catch {
    return "[invalid]";
  }
}

const SERVICE = "conference-os";

function resolveEnv(): string {
  return (
    process.env.NEXT_PUBLIC_APP_ENV ||
    process.env.VERCEL_ENV ||
    process.env.NODE_ENV ||
    "development"
  );
}

function shouldLog(level: LogLevel): boolean {
  // Drop debug in production unless explicitly enabled.
  if (level === "debug") {
    if (process.env.LOG_LEVEL === "debug") return true;
    const env = process.env.NODE_ENV;
    return env !== "production" && env !== "test";
  }
  return true;
}

function write(entry: LogEntry): void {
  if (!shouldLog(entry.level)) return;
  const line = JSON.stringify(entry);
  switch (entry.level) {
    case "debug":
      console.debug(line);
      break;
    case "info":
      console.info(line);
      break;
    case "warn":
      console.warn(line);
      break;
    case "error":
      console.error(line);
      break;
  }
}

function serializeNonError(value: unknown): string {
  if (typeof value === "string") return value;
  const seen = new WeakSet<object>();
  try {
    const json = JSON.stringify(value, (_key, nested) => {
      if (typeof nested === "object" && nested !== null) {
        if (seen.has(nested)) return "[Circular]";
        seen.add(nested);
      }
      return nested;
    });
    return json === undefined ? String(value) : json;
  } catch {
    try {
      return String(value);
    } catch {
      return "[unserializable]";
    }
  }
}

function splitFields(fields?: LogFields): {
  code?: string;
  scope?: string;
  requestId?: string;
  context?: ErrorContext;
} {
  if (!fields) return {};
  const { code, scope, requestId, ...rest } = fields;
  const context = Object.keys(rest).length > 0 ? rest : undefined;
  return {
    code: code !== undefined ? String(code) : undefined,
    scope,
    requestId,
    context,
  };
}

function baseEntry(
  level: LogLevel,
  message: string,
  fields?: LogFields
): LogEntry {
  const split = splitFields(fields);
  return {
    level,
    message,
    time: new Date().toISOString(),
    service: SERVICE,
    env: resolveEnv(),
    ...split,
  };
}

function logDebug(message: string, fields?: LogFields): void {
  write(baseEntry("debug", message, fields));
}

export function logInfo(message: string, fields?: LogFields): void {
  write(baseEntry("info", message, fields));
}

export function logWarn(message: string, fields?: LogFields): void {
  write(baseEntry("warn", message, fields));
}

/**
 * Structured error log. Always tags with a registry code when an AppError
 * (or mappable failure) is provided.
 */
export function logError(
  message: string,
  error?: unknown,
  fields?: LogFields
): void {
  const entry = baseEntry("error", message, fields);
  if (error !== undefined) {
    const app = isAppError(error) ? error : toAppError(error);
    entry.code = entry.code ?? app.code;
    entry.err = {
      name: isAppError(error)
        ? error.name
        : error instanceof Error
          ? error.name
          : "Error",
      message:
        error instanceof Error ? error.message : serializeNonError(error),
      code: isAppError(error) ? error.code : undefined,
      stack: error instanceof Error ? error.stack : undefined,
    };
    if (isAppError(error) && error.context) {
      entry.context = { ...error.context, ...entry.context };
    }
  }
  write(entry);
}

/** Log an AppError with its registry message as the log line. */
function logAppError(error: AppError, fields?: LogFields): void {
  logError(error.message, error, {
    code: error.code,
    ...fields,
    ...(error.context ?? {}),
  });
}

/**
 * Scoped logger for a module (twilio, stripe, inngest, …).
 * Prefer this over bare console.* in new call sites.
 */
export function createLogger(scope: string) {
  const withScope = (fields?: LogFields): LogFields => ({
    scope,
    ...fields,
  });
  return {
    scope,
    debug: (message: string, fields?: LogFields) =>
      logDebug(message, withScope(fields)),
    info: (message: string, fields?: LogFields) =>
      logInfo(message, withScope(fields)),
    warn: (message: string, fields?: LogFields) =>
      logWarn(message, withScope(fields)),
    error: (message: string, error?: unknown, fields?: LogFields) =>
      logError(message, error, withScope(fields)),
    appError: (error: AppError, fields?: LogFields) =>
      logAppError(error, withScope(fields)),
  };
}

export type Logger = ReturnType<typeof createLogger>;
