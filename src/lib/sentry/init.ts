/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Env-gated Sentry init helper (#589 / #96).
 *
 * Only DATABASE_URL is required to run the app. When SENTRY_DSN (or the
 * public client mirror NEXT_PUBLIC_SENTRY_DSN) is unset, init is a no-op and
 * the SDK must not be activated. DSN values are public by design; never put
 * a Sentry auth token in client code.
 *
 * PII posture: opt out of automatic user identity + request/response bodies;
 * keep Sentry's default sensitive-key scrubbing; strip emails from any
 * user object before send.
 */

/** Minimal surface used by unit tests (mock the real SDK). */
export type SentryLike = {
  // Accept any options shape so @sentry/nextjs Client options type-check.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  init: (options: any) => unknown;
};

/** Subset of Sentry Event used for PII scrubbing (decoupled from SDK types). */
export type SentryEventLike = {
  user?: {
    email?: string | null;
    ip_address?: string | null;
    username?: string | null;
    id?: string | number | null;
    [key: string]: unknown;
  } | null;
  request?: {
    data?: unknown;
    cookies?: unknown;
    headers?: unknown;
    query_string?: unknown;
    url?: unknown;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
};

/** Options we always pass when initializing (documentational + testable). */
export type SentryInitOptions = {
  dsn: string;
  environment: string;
  tracesSampleRate: number;
  sendDefaultPii: false;
  dataCollection: {
    userInfo: false;
    httpBodies: [];
    genAI: { inputs: false; outputs: false };
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  beforeSend: (event: any) => any;
};

function trimEnv(name: string): string {
  return process.env[name]?.trim() ?? "";
}

/**
 * Next inlines `process.env.NEXT_PUBLIC_*` into client bundles only when the
 * reference is a literal property access; `process.env[name]` stays a lookup
 * on an empty object in the browser (#2300). Public values are therefore
 * read literally; server-only values may use trimEnv.
 */
function trimValue(value: string | undefined): string {
  return value?.trim() ?? "";
}

/**
 * Resolve the DSN from env. Server/edge prefer SENTRY_DSN; client bundles
 * see NEXT_PUBLIC_SENTRY_DSN, which next.config forwards at build time.
 */
export function getSentryDsn(): string | undefined {
  const dsn =
    trimValue(process.env.SENTRY_DSN) || trimValue(process.env.NEXT_PUBLIC_SENTRY_DSN);
  return dsn || undefined;
}

export function isSentryConfigured(): boolean {
  return Boolean(getSentryDsn());
}

function resolveSentryEnvironment(): string {
  return (
    trimValue(process.env.NEXT_PUBLIC_APP_ENV) ||
    trimEnv("VERCEL_ENV") ||
    trimValue(process.env.NEXT_PUBLIC_VERCEL_ENV) ||
    trimValue(process.env.NODE_ENV) ||
    "development"
  );
}

/**
 * Conservative sample rate for performance traces. Errors still capture at
 * the default sampleRate (1.0) when the SDK is initialized.
 */
function resolveTracesSampleRate(): number {
  const raw = trimEnv("SENTRY_TRACES_SAMPLE_RATE");
  if (raw) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0 && n <= 1) return n;
  }
  // Off by default — error capture does not need traces.
  return 0;
}

/** Strip emails / request bodies before the event leaves the process. */
export function scrubSentryEvent(event: SentryEventLike): SentryEventLike {
  if (event.user) {
    const user = { ...event.user };
    delete user.email;
    delete user.ip_address;
    // Keep opaque id if present; drop username which may be an email.
    if (typeof user.username === "string" && user.username.includes("@")) {
      delete user.username;
    }
    event.user = user;
  }

  if (event.request) {
    const request = { ...event.request };
    delete request.data;
    delete request.cookies;
    // Headers may contain cookies / auth; drop wholesale rather than partial.
    delete request.headers;
    event.request = request;
  }

  return event;
}

/**
 * Build Sentry.init options, or null when unconfigured (caller must no-op).
 */
export function buildSentryInitOptions(): SentryInitOptions | null {
  const dsn = getSentryDsn();
  if (!dsn) return null;

  return {
    dsn,
    environment: resolveSentryEnvironment(),
    tracesSampleRate: resolveTracesSampleRate(),
    // Deprecated but explicit: never send default PII.
    sendDefaultPii: false,
    // dataCollection (SDK ≥10.57) — opt out of user identity + HTTP bodies.
    dataCollection: {
      userInfo: false,
      httpBodies: [],
      genAI: { inputs: false, outputs: false },
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    beforeSend: (event: any) => scrubSentryEvent(event as SentryEventLike),
  };
}

/**
 * Initialize Sentry when a DSN is present. Returns true if init ran.
 * Pass a mock `{ init }` in unit tests — never hardcode keys.
 */
export function initSentry(Sentry: SentryLike): boolean {
  const options = buildSentryInitOptions();
  if (!options) return false;
  Sentry.init(options);
  return true;
}
