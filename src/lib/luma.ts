/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Server-only Luma API read client (#781 / MVP 1.0 A1).
 *
 * Paid registration for All Things AI runs on Luma; ConferenceOS never takes
 * payment. This module is the **read** foundation for reconciliation and
 * scheduled guest polls (A2). Writes (catalog/coupon push #514) and webhooks
 * (#513) stay out of scope.
 *
 * Contract (matches Twilio / Beehiiv patterns):
 * - No `luma` npm dependency — REST via `fetch`.
 * - Calendar API key from env only (`LUMA_API_KEY`); never client-exposed,
 *   never logged, never returned from status helpers.
 * - Rate limit: calendar key = **200 requests/minute** (OpenAPI + design doc).
 *   On HTTP 429, back off (Retry-After or exponential + jitter) and retry.
 * - When unconfigured, methods return typed `not_configured` without network.
 *
 * Auth: `x-luma-api-key` header. Base: `https://public-api.luma.com`.
 * Spec: https://public-api.luma.com/openapi.json
 * Design: docs/integrations/luma-checkout.md
 */

import "server-only";

import { createLogger } from "@/lib/logger";

const log = createLogger("luma");

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const LUMA_API_BASE = "https://public-api.luma.com";

/** Calendar API key budget documented by Luma OpenAPI (shared GET+POST). */
export const LUMA_CALENDAR_RATE_LIMIT_PER_MINUTE = 200;

/** Env var holding the calendar-scoped API key (deployment secret). */
export const LUMA_API_KEY_ENV = "LUMA_API_KEY";

/** Catalog / EventIntegration id for this integration. */
export const LUMA_INTEGRATION_ID = "luma";

type EnvSource = Readonly<Record<string, string | undefined>>;

// ---------------------------------------------------------------------------
// Config / status (never surfaces the key)
// ---------------------------------------------------------------------------

interface LumaConfig {
  apiKey: string;
}

function resolveLumaConfig(env: EnvSource = process.env): LumaConfig | null {
  const apiKey = env[LUMA_API_KEY_ENV]?.trim() ?? "";
  if (!apiKey) return null;
  // Reject obvious placeholders so "connected" means a real-looking key.
  if (/(?:placeholder|replace[-_ ]?me|change[-_ ]?me|xxx|your[-_ ])/i.test(apiKey)) {
    return null;
  }
  return { apiKey };
}

export function isLumaConfigured(env: EnvSource = process.env): boolean {
  return resolveLumaConfig(env) !== null;
}

export type LumaConnectionStatus = "connected" | "not_configured" | "error";

/**
 * Passive env status for the integrations catalog. Never includes the key.
 * Passive path never returns `error` (remote failures only appear on live calls).
 */
export function getLumaEnvStatus(env: EnvSource = process.env): LumaConnectionStatus {
  return resolveLumaConfig(env) ? "connected" : "not_configured";
}

// ---------------------------------------------------------------------------
// Per-event non-secret config (EventIntegration.config)
// ---------------------------------------------------------------------------

export interface LumaEventConfig {
  /** Luma event id, usually `evt-…`. */
  lumaEventId: string | null;
  /** Optional Luma calendar id when the key is calendar-scoped. */
  lumaCalendarId: string | null;
}

/**
 * Read non-secret Luma ids from EventIntegration.config (or any string map).
 * Does not touch secrets — API key stays in deployment env.
 */
export function parseLumaEventConfig(
  value: Record<string, string> | null | undefined,
): LumaEventConfig {
  if (!value || typeof value !== "object") {
    return { lumaEventId: null, lumaCalendarId: null };
  }
  const eventId = value.lumaEventId?.trim() || null;
  const calendarId = value.lumaCalendarId?.trim() || null;
  return { lumaEventId: eventId, lumaCalendarId: calendarId };
}

// ---------------------------------------------------------------------------
// DTOs (stable shapes for A2 poll / reconciliation; tolerate upstream churn)
// ---------------------------------------------------------------------------

export interface LumaUserSelf {
  id: string;
  name: string | null;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  avatarUrl: string | null;
}

export interface LumaCalendar {
  id: string;
  name: string | null;
  slug: string | null;
  url: string | null;
  description: string | null;
}

export interface LumaEventSummary {
  id: string;
  name: string | null;
  url: string | null;
  startAt: string | null;
  endAt: string | null;
  timezone: string | null;
  calendarId: string | null;
  visibility: string | null;
}

export interface LumaGuest {
  id: string;
  email: string | null;
  name: string | null;
  firstName: string | null;
  lastName: string | null;
  approvalStatus: string | null;
  registeredAt: string | null;
  /**
   * Earliest non-null check-in time from the guest row or `event_tickets[]`
   * (Luma stores check-in on tickets; guest-level field is often absent).
   */
  checkedInAt: string | null;
  /**
   * Luma door QR payload (`check_in_qr_code`). When present, import stores it
   * as `Registration.qrCode` so COS scanners accept Luma badges (#783).
   */
  checkInQrCode: string | null;
  /** Raw upstream row for forward-compatible consumers (never includes secrets). */
  raw?: Record<string, unknown>;
}

export interface LumaTicketType {
  id: string;
  name: string | null;
  /** Cents or major units depending on Luma; pass-through number. */
  price: number | null;
  currency: string | null;
  isHidden: boolean | null;
  raw?: Record<string, unknown>;
}

export interface LumaCoupon {
  id: string;
  code: string | null;
  raw?: Record<string, unknown>;
}

export interface LumaPage<T> {
  entries: T[];
  hasMore: boolean;
  nextCursor: string | null;
}

// ---------------------------------------------------------------------------
// Typed results
// ---------------------------------------------------------------------------

export type LumaResultStatus = "ok" | "not_configured" | "error";

export type LumaResult<T> =
  | { status: "ok"; data: T }
  | { status: "not_configured"; message: string }
  | {
      status: "error";
      message: string;
      httpStatus?: number;
      /** True when the client exhausted 429 retries. */
      rateLimited?: boolean;
    };

const NOT_CONFIGURED_MESSAGE =
  "Luma is not configured. Set LUMA_API_KEY (calendar API key from Luma Plus) in the deployment environment.";

function notConfigured(): LumaResult<never> {
  return { status: "not_configured", message: NOT_CONFIGURED_MESSAGE };
}

// ---------------------------------------------------------------------------
// Transport helpers (injectable for unit tests)
// ---------------------------------------------------------------------------

export type LumaFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export type LumaSleep = (ms: number) => Promise<void>;

export interface LumaClientOptions {
  env?: EnvSource;
  fetchImpl?: LumaFetch;
  /** Injectable delay for 429 backoff (tests use a no-op or spy). */
  sleepImpl?: LumaSleep;
  /** Max attempts per request including the first try. Default 5. */
  maxAttempts?: number;
  /**
   * Base delay (ms) for exponential backoff when Retry-After is absent.
   * Default 1000. Final delay uses jitter: base * 2^attempt * (0.5..1.5).
   */
  backoffBaseMs?: number;
  /** Cap on a single backoff sleep (ms). Default 60_000 (Luma block window). */
  backoffMaxMs?: number;
  /** Optional clock for tests. */
  nowImpl?: () => number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function pickString(
  obj: Record<string, unknown>,
  keys: string[],
): string | null {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function pickNumber(
  obj: Record<string, unknown>,
  keys: string[],
): number | null {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) {
      return Number(v);
    }
  }
  return null;
}

function pickBool(
  obj: Record<string, unknown>,
  keys: string[],
): boolean | null {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === "boolean") return v;
  }
  return null;
}

function mapUserSelf(raw: unknown): LumaUserSelf {
  const source = asRecord(raw);
  return {
    id: pickString(source, ["id"]) ?? "",
    name: pickString(source, ["name"]),
    email: pickString(source, ["email"]),
    firstName: pickString(source, ["first_name", "firstName"]),
    lastName: pickString(source, ["last_name", "lastName"]),
    avatarUrl: pickString(source, ["avatar_url", "avatarUrl"]),
  };
}

function mapCalendar(raw: unknown): LumaCalendar {
  const source = asRecord(raw);
  return {
    id: pickString(source, ["id"]) ?? "",
    name: pickString(source, ["name"]),
    slug: pickString(source, ["slug"]),
    url: pickString(source, ["url"]),
    description: pickString(source, ["description"]),
  };
}

function mapEventSummary(raw: unknown): LumaEventSummary {
  // List responses wrap each entry as { event: {...}, ... } or bare event.
  const outer = asRecord(raw);
  const nested = asRecord(outer.event);
  const source = Object.keys(nested).length ? nested : outer;
  return {
    id: pickString(source, ["id", "api_id"]) ?? "",
    name: pickString(source, ["name"]),
    url: pickString(source, ["url"]),
    startAt: pickString(source, ["start_at", "startAt"]),
    endAt: pickString(source, ["end_at", "endAt"]),
    timezone: pickString(source, ["timezone"]),
    calendarId: pickString(source, ["calendar_id", "calendarId"]),
    visibility: pickString(source, ["visibility"]),
  };
}

/**
 * Luma often puts check-in on `event_tickets[].checked_in_at` rather than the
 * guest root. Prefer the earliest non-null ticket stamp so A2/A3 pollers see
 * door status from either shape.
 */
export function deriveLumaGuestCheckedInAt(
  source: Record<string, unknown>,
): string | null {
  const direct = pickString(source, ["checked_in_at", "checkedInAt"]);
  if (direct) return direct;

  const ticketsRaw =
    source.event_tickets ?? source.eventTickets ?? source.tickets;
  if (!Array.isArray(ticketsRaw)) return null;

  let earliest: string | null = null;
  let earliestMs = Number.POSITIVE_INFINITY;
  for (const ticket of ticketsRaw) {
    const row = asRecord(ticket);
    const at = pickString(row, ["checked_in_at", "checkedInAt"]);
    if (!at) continue;
    const ms = Date.parse(at);
    if (!Number.isFinite(ms)) {
      // Keep unparseable values as a last resort if nothing else is found.
      if (!earliest) earliest = at;
      continue;
    }
    if (ms < earliestMs) {
      earliestMs = ms;
      earliest = at;
    }
  }
  return earliest;
}

function mapGuest(raw: unknown): LumaGuest {
  const outer = asRecord(raw);
  const nested = asRecord(outer.guest);
  const source = Object.keys(nested).length ? nested : outer;
  return {
    id: pickString(source, ["id", "api_id"]) ?? "",
    email: pickString(source, ["user_email", "email", "userEmail"]),
    name: pickString(source, ["user_name", "name", "userName"]),
    firstName: pickString(source, [
      "user_first_name",
      "first_name",
      "firstName",
    ]),
    lastName: pickString(source, [
      "user_last_name",
      "last_name",
      "lastName",
    ]),
    approvalStatus: pickString(source, [
      "approval_status",
      "approvalStatus",
      "status",
    ]),
    registeredAt: pickString(source, ["registered_at", "registeredAt"]),
    checkedInAt: deriveLumaGuestCheckedInAt(source),
    checkInQrCode: pickString(source, [
      "check_in_qr_code",
      "checkInQrCode",
      "check_in_qr",
    ]),
    raw: source,
  };
}

function mapTicketType(raw: unknown): LumaTicketType {
  const source = asRecord(raw);
  return {
    id: pickString(source, ["id", "api_id"]) ?? "",
    name: pickString(source, ["name"]),
    price: pickNumber(source, ["cents", "price", "amount"]),
    currency: pickString(source, ["currency"]),
    isHidden: pickBool(source, ["is_hidden", "hidden", "isHidden"]),
    raw: source,
  };
}

function mapCoupon(raw: unknown): LumaCoupon {
  const source = asRecord(raw);
  return {
    id: pickString(source, ["id", "api_id"]) ?? "",
    code: pickString(source, ["code", "coupon_code"]),
    raw: source,
  };
}

function mapPage<T>(
  raw: unknown,
  mapEntry: (entry: unknown) => T,
): LumaPage<T> {
  const source = asRecord(raw);
  const entriesRaw = source.entries;
  const entries = Array.isArray(entriesRaw)
    ? entriesRaw.map(mapEntry)
    : [];
  const hasMore = source.has_more === true || source.hasMore === true;
  const nextCursor =
    pickString(source, ["next_cursor", "nextCursor"]) ?? null;
  return { entries, hasMore, nextCursor };
}

/**
 * Parse Retry-After header (seconds or HTTP-date). Returns ms to wait, or null.
 */
export function parseRetryAfterMs(
  header: string | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!header?.trim()) return null;
  const trimmed = header.trim();
  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds >= 0) {
    return Math.round(asSeconds * 1000);
  }
  const asDate = Date.parse(trimmed);
  if (Number.isFinite(asDate)) {
    return Math.max(0, asDate - nowMs);
  }
  return null;
}

/**
 * Compute backoff delay with full jitter for attempt index (0-based after first fail).
 */
export function computeBackoffMs(
  attemptIndex: number,
  {
    baseMs = 1000,
    maxMs = 60_000,
    jitter = Math.random(),
  }: { baseMs?: number; maxMs?: number; jitter?: number } = {},
): number {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attemptIndex));
  const j = Math.min(1, Math.max(0, jitter));
  // Full jitter in [0.5, 1.5) of the exponential slot, clamped to maxMs.
  const withJitter = exp * (0.5 + j);
  return Math.min(maxMs, Math.max(0, Math.round(withJitter)));
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class LumaClient {
  private readonly env: EnvSource;
  private readonly fetchImpl: LumaFetch;
  private readonly sleepImpl: LumaSleep;
  private readonly maxAttempts: number;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;
  private readonly nowImpl: () => number;

  constructor(options: LumaClientOptions = {}) {
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleepImpl = options.sleepImpl ?? defaultSleep;
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 5);
    this.backoffBaseMs = options.backoffBaseMs ?? 1000;
    this.backoffMaxMs = options.backoffMaxMs ?? 60_000;
    this.nowImpl = options.nowImpl ?? Date.now;
  }

  /** Whether LUMA_API_KEY is present and non-placeholder. */
  isConfigured(): boolean {
    return isLumaConfigured(this.env);
  }

  getEnvStatus(): LumaConnectionStatus {
    return getLumaEnvStatus(this.env);
  }

  /** GET /v1/users/get-self — verify the calendar key. */
  async getSelf(): Promise<LumaResult<LumaUserSelf>> {
    return this.withConfig(async (config) => {
      const result = await this.requestJson("GET", "/v1/users/get-self", config);
      if (result.status !== "ok") return result;
      return { status: "ok", data: mapUserSelf(result.data) };
    });
  }

  /** GET /v1/calendars/get — calendar bound to this API key. */
  async getCalendar(): Promise<LumaResult<LumaCalendar>> {
    return this.withConfig(async (config) => {
      const result = await this.requestJson("GET", "/v1/calendars/get", config);
      if (result.status !== "ok") return result;
      return { status: "ok", data: mapCalendar(result.data) };
    });
  }

  /** GET /v1/events/get?event_id= */
  async getEvent(eventId: string): Promise<LumaResult<LumaEventSummary>> {
    const id = eventId?.trim();
    if (!id) {
      return {
        status: "error",
        message: "event_id is required (usually starts with evt-).",
      };
    }
    return this.withConfig(async (config) => {
      const result = await this.requestJson(
        "GET",
        `/v1/events/get?event_id=${encodeURIComponent(id)}`,
        config,
      );
      if (result.status !== "ok") return result;
      return { status: "ok", data: mapEventSummary(result.data) };
    });
  }

  /**
   * GET /v1/calendars/events/list — one page of calendar events.
   * Pass `pagination_cursor` from a previous page's `nextCursor`.
   */
  async listEvents(options: {
    paginationCursor?: string | null;
    paginationLimit?: number;
    after?: string;
    before?: string;
  } = {}): Promise<LumaResult<LumaPage<LumaEventSummary>>> {
    return this.withConfig(async (config) => {
      const params = new URLSearchParams();
      if (options.paginationCursor?.trim()) {
        params.set("pagination_cursor", options.paginationCursor.trim());
      }
      if (
        typeof options.paginationLimit === "number" &&
        Number.isFinite(options.paginationLimit)
      ) {
        params.set("pagination_limit", String(options.paginationLimit));
      }
      if (options.after?.trim()) params.set("after", options.after.trim());
      if (options.before?.trim()) params.set("before", options.before.trim());
      const qs = params.toString();
      const path = `/v1/calendars/events/list${qs ? `?${qs}` : ""}`;
      const result = await this.requestJson("GET", path, config);
      if (result.status !== "ok") return result;
      return {
        status: "ok",
        data: mapPage(result.data, mapEventSummary),
      };
    });
  }

  /**
   * Walk calendar event list pages until exhausted (or maxPages).
   * Respects 429 backoff via the shared request path.
   */
  async listAllEvents(options: {
    paginationLimit?: number;
    maxPages?: number;
    after?: string;
    before?: string;
  } = {}): Promise<LumaResult<LumaEventSummary[]>> {
    const maxPages = Math.max(1, options.maxPages ?? 100);
    const all: LumaEventSummary[] = [];
    let cursor: string | null = null;

    for (let page = 0; page < maxPages; page++) {
      const result = await this.listEvents({
        paginationCursor: cursor,
        paginationLimit: options.paginationLimit,
        after: options.after,
        before: options.before,
      });
      if (result.status !== "ok") return result;
      all.push(...result.data.entries);
      if (!result.data.hasMore || !result.data.nextCursor) {
        return { status: "ok", data: all };
      }
      cursor = result.data.nextCursor;
    }

    return { status: "ok", data: all };
  }

  /** GET /v1/events/guests/list — one page. */
  async listGuests(
    eventId: string,
    options: {
      paginationCursor?: string | null;
      paginationLimit?: number;
      approvalStatus?: string;
    } = {},
  ): Promise<LumaResult<LumaPage<LumaGuest>>> {
    const id = eventId?.trim();
    if (!id) {
      return {
        status: "error",
        message: "event_id is required (usually starts with evt-).",
      };
    }
    return this.withConfig(async (config) => {
      const params = new URLSearchParams();
      params.set("event_id", id);
      if (options.paginationCursor?.trim()) {
        params.set("pagination_cursor", options.paginationCursor.trim());
      }
      if (
        typeof options.paginationLimit === "number" &&
        Number.isFinite(options.paginationLimit)
      ) {
        params.set("pagination_limit", String(options.paginationLimit));
      }
      if (options.approvalStatus?.trim()) {
        params.set("approval_status", options.approvalStatus.trim());
      }
      const path = `/v1/events/guests/list?${params.toString()}`;
      const result = await this.requestJson("GET", path, config);
      if (result.status !== "ok") return result;
      return { status: "ok", data: mapPage(result.data, mapGuest) };
    });
  }

  /** Paginate all guests for an event (A2 poll foundation). */
  async listAllGuests(
    eventId: string,
    options: {
      paginationLimit?: number;
      maxPages?: number;
      approvalStatus?: string;
    } = {},
  ): Promise<LumaResult<LumaGuest[]>> {
    const maxPages = Math.max(1, options.maxPages ?? 200);
    const all: LumaGuest[] = [];
    let cursor: string | null = null;

    for (let page = 0; page < maxPages; page++) {
      const result = await this.listGuests(eventId, {
        paginationCursor: cursor,
        paginationLimit: options.paginationLimit,
        approvalStatus: options.approvalStatus,
      });
      if (result.status !== "ok") return result;
      all.push(...result.data.entries);
      if (!result.data.hasMore || !result.data.nextCursor) {
        return { status: "ok", data: all };
      }
      cursor = result.data.nextCursor;
    }

    return { status: "ok", data: all };
  }

  /** GET /v1/events/ticket-types/list */
  async listTicketTypes(
    eventId: string,
    options: { includeHidden?: boolean } = {},
  ): Promise<LumaResult<LumaTicketType[]>> {
    const id = eventId?.trim();
    if (!id) {
      return {
        status: "error",
        message: "event_id is required (usually starts with evt-).",
      };
    }
    return this.withConfig(async (config) => {
      const params = new URLSearchParams();
      params.set("event_id", id);
      if (options.includeHidden) params.set("include_hidden", "true");
      const result = await this.requestJson(
        "GET",
        `/v1/events/ticket-types/list?${params.toString()}`,
        config,
      );
      if (result.status !== "ok") return result;
      const source = asRecord(result.data);
      const entries = Array.isArray(source.entries) ? source.entries : [];
      return { status: "ok", data: entries.map(mapTicketType) };
    });
  }

  /** GET /v1/events/coupons/list — one page. */
  async listEventCoupons(
    eventId: string,
    options: {
      paginationCursor?: string | null;
      paginationLimit?: number;
    } = {},
  ): Promise<LumaResult<LumaPage<LumaCoupon>>> {
    const id = eventId?.trim();
    if (!id) {
      return {
        status: "error",
        message: "event_id is required (usually starts with evt-).",
      };
    }
    return this.withConfig(async (config) => {
      const params = new URLSearchParams();
      params.set("event_id", id);
      if (options.paginationCursor?.trim()) {
        params.set("pagination_cursor", options.paginationCursor.trim());
      }
      if (
        typeof options.paginationLimit === "number" &&
        Number.isFinite(options.paginationLimit)
      ) {
        params.set("pagination_limit", String(options.paginationLimit));
      }
      const result = await this.requestJson(
        "GET",
        `/v1/events/coupons/list?${params.toString()}`,
        config,
      );
      if (result.status !== "ok") return result;
      return { status: "ok", data: mapPage(result.data, mapCoupon) };
    });
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async withConfig<T>(
    fn: (config: LumaConfig) => Promise<LumaResult<T>>,
  ): Promise<LumaResult<T>> {
    const config = resolveLumaConfig(this.env);
    if (!config) return notConfigured();
    try {
      return await fn(config);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Unexpected Luma client error";
      // Never echo credentials if a stack/message somehow included them.
      const safe =
        /api[_-]?key|x-luma-api-key/i.test(message)
          ? "Luma request failed"
          : message;
      return { status: "error", message: safe };
    }
  }

  private async requestJson(
    method: string,
    path: string,
    config: LumaConfig,
  ): Promise<LumaResult<unknown>> {
    const url = path.startsWith("http")
      ? path
      : `${LUMA_API_BASE}${path.startsWith("/") ? path : `/${path}`}`;

    const headers: Record<string, string> = {
      "x-luma-api-key": config.apiKey,
      Accept: "application/json",
    };
    if (method !== "GET" && method !== "HEAD") {
      headers["Content-Type"] = "application/json";
    }

    let lastStatus: number | undefined;

    for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
      let response: Response;
      try {
        response = await this.fetchImpl(url, { method, headers });
      } catch {
        return {
          status: "error",
          message:
            "Could not reach Luma. Check network connectivity and try again.",
        };
      }

      lastStatus = response.status;

      if (response.ok) {
        if (response.status === 204) {
          return { status: "ok", data: {} };
        }
        try {
          const json: unknown = await response.json();
          return { status: "ok", data: json };
        } catch {
          return { status: "ok", data: {} };
        }
      }

      if (response.status === 429) {
        const retryAfterHeader =
          typeof response.headers?.get === "function"
            ? response.headers.get("retry-after")
            : null;
        const fromHeader = parseRetryAfterMs(
          retryAfterHeader,
          this.nowImpl(),
        );
        const delayMs =
          fromHeader ??
          computeBackoffMs(attempt, {
            baseMs: this.backoffBaseMs,
            maxMs: this.backoffMaxMs,
          });

        log.warn("luma_rate_limited", {
          scope: "luma",
          attempt: attempt + 1,
          maxAttempts: this.maxAttempts,
          delayMs,
          // Never log the key or full URL query if it had secrets (it doesn't).
          path,
        });

        if (attempt + 1 >= this.maxAttempts) {
          return {
            status: "error",
            httpStatus: 429,
            rateLimited: true,
            message:
              "Luma rate limit exceeded (calendar key budget is 200 req/min). Backed off and exhausted retries.",
          };
        }

        await this.sleepImpl(delayMs);
        continue;
      }

      // Non-retryable HTTP errors — map without echoing bodies/secrets.
      if (response.status === 401 || response.status === 403) {
        return {
          status: "error",
          httpStatus: response.status,
          message: "Luma rejected the deployment API key (unauthorized).",
        };
      }

      if (response.status === 404) {
        return {
          status: "error",
          httpStatus: 404,
          message: "Luma resource not found.",
        };
      }

      if (response.status >= 500) {
        // Transient server errors: one short backoff then retry.
        if (attempt + 1 < this.maxAttempts) {
          await this.sleepImpl(
            computeBackoffMs(attempt, {
              baseMs: this.backoffBaseMs,
              maxMs: Math.min(10_000, this.backoffMaxMs),
            }),
          );
          continue;
        }
        return {
          status: "error",
          httpStatus: response.status,
          message: `Luma server error (HTTP ${response.status}).`,
        };
      }

      return {
        status: "error",
        httpStatus: response.status,
        message: `Luma request failed (HTTP ${response.status}).`,
      };
    }

    return {
      status: "error",
      httpStatus: lastStatus,
      rateLimited: lastStatus === 429,
      message: "Luma request failed after retries.",
    };
  }
}

/** Convenience factory — same as `new LumaClient(options)`. */
export function createLumaClient(options: LumaClientOptions = {}): LumaClient {
  return new LumaClient(options);
}
