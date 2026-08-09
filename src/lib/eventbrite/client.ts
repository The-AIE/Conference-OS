/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * EventBrite API explorer (Phase 1 of #1142).
 *
 * Thin REST client for:
 * - organization events list
 * - event attendees list (paginated)
 * - order details
 *
 * Rate guidance (documented by EventBrite): ~40 req/sec per key, 20k/day.
 * This client paces sequential page fetches; no parallel fan-out.
 *
 * Built for operator use with a real token. Unit tests inject a `fetch`
 * implementation or load fixtures — never call the live API from CI.
 */

import type {
  EventbriteAttendee,
  EventbriteAttendeesPage,
  EventbriteEvent,
  EventbriteEventsPage,
  EventbriteOrder,
} from "./types";

export const EVENTBRITE_API_BASE = "https://www.eventbriteapi.com/v3";

export type FetchLike = (
  input: string,
  init?: { headers?: Record<string, string>; method?: string },
) => Promise<{
  ok: boolean;
  status: number;
  statusText: string;
  json(): Promise<unknown>;
  text(): Promise<string>;
  /** Real fetch() Response objects already have this — needed to read
   * `x-rate-limit` on a 429. Optional so pre-existing test mocks that
   * don't set it keep compiling; treated as "no header available." */
  headers?: { get(name: string): string | null };
}>;

export interface EventbriteClientOptions {
  token: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
  /** Delay between paginated requests (ms). Default 50 (~20 rps). */
  pageDelayMs?: number;
  /**
   * Max retry attempts on a 429 response before giving up (default 3).
   * Only covers short, transient bursts — EventBrite's real quota window
   * (`x-rate-limit: ... reset=<seconds>`) can run into the tens of minutes,
   * which no in-process backoff can bridge. See EventbriteRateLimitError.
   */
  maxRateLimitRetries?: number;
  /** Injectable sleep for tests. */
  sleepImpl?: (ms: number) => Promise<void>;
}

export class EventbriteApiError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, statusText: string, body: string) {
    super(`EventBrite API ${status} ${statusText}: ${body.slice(0, 200)}`);
    this.name = "EventbriteApiError";
    this.status = status;
    this.body = body;
  }
}

/**
 * Thrown after exhausting retries on a 429. Carries the parsed
 * `x-rate-limit` reset window (seconds) when EventBrite sends one, so the
 * caller gets an actionable "try again in N minutes" instead of a bare
 * stack trace — this quota can run into the tens of minutes (observed:
 * reset=1963s / ~33min against a fully-exhausted 2000-request budget on
 * 2026-08-08), which no in-process backoff can bridge.
 */
export class EventbriteRateLimitError extends EventbriteApiError {
  readonly resetSeconds: number | null;

  constructor(body: string, resetSeconds: number | null) {
    const hint =
      resetSeconds != null
        ? ` EventBrite's rate-limit window resets in ~${Math.ceil(resetSeconds / 60)} min (${resetSeconds}s) — wait for that before retrying.`
        : " EventBrite did not report a reset window in the response headers.";
    super(429, "TOO MANY REQUESTS", body);
    this.message = `EventBrite API 429 TOO MANY REQUESTS: rate limit exhausted after retries.${hint}`;
    this.name = "EventbriteRateLimitError";
    this.resetSeconds = resetSeconds;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Parse the `reset=<seconds>` token out of EventBrite's `x-rate-limit`
 * header, e.g. `token:ABC 2000/2000 reset=1963s, key:XYZ 2000/2000
 * reset=1963s`. Returns null if the header is absent or unparseable —
 * never throws on a malformed/missing header.
 */
export function parseRateLimitResetSeconds(
  headerValue: string | null | undefined,
): number | null {
  if (!headerValue) return null;
  const match = headerValue.match(/reset=(\d+)s?/);
  if (!match) return null;
  const seconds = Number.parseInt(match[1], 10);
  return Number.isFinite(seconds) ? seconds : null;
}

export class EventbriteClient {
  private readonly token: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly pageDelayMs: number;
  private readonly maxRateLimitRetries: number;
  private readonly sleepImpl: (ms: number) => Promise<void>;

  constructor(options: EventbriteClientOptions) {
    if (!options.token?.trim()) {
      throw new Error(
        "EventBrite API token is required (EVENTBRITE_API_TOKEN). " +
          "Do not hard-code tokens; pass via env for operator runs only.",
      );
    }
    this.token = options.token.trim();
    this.baseUrl = (options.baseUrl ?? EVENTBRITE_API_BASE).replace(/\/$/, "");
    this.fetchImpl =
      options.fetchImpl ??
      (globalThis.fetch as unknown as FetchLike | undefined) ??
      (() => {
        throw new Error("No fetch implementation available");
      });
    this.pageDelayMs = options.pageDelayMs ?? 50;
    this.maxRateLimitRetries = options.maxRateLimitRetries ?? 3;
    this.sleepImpl = options.sleepImpl ?? sleep;
  }

  /**
   * On a 429, retries with exponential backoff (2s, 4s, 8s, ...) up to
   * `maxRateLimitRetries` times — this only helps a short, transient burst.
   * If EventBrite's quota is genuinely exhausted (observed: a reset window
   * of ~33 minutes against a 2000-request budget), retrying within a
   * single run cannot bridge it; after retries are exhausted this throws
   * EventbriteRateLimitError with the parsed reset window so the caller
   * can report something actionable instead of a bare stack trace.
   * Non-429 errors (401, 404, 400, ...) throw immediately — retrying those
   * would never succeed and previously-correct fail-fast behavior for
   * genuine errors (e.g. #1142's page_size 400) must not change.
   */
  private async request<T>(path: string, query?: Record<string, string>): Promise<T> {
    const url = new URL(`${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value != null && value !== "") url.searchParams.set(key, value);
      }
    }

    let attempt = 0;
    for (;;) {
      const response = await this.fetchImpl(url.toString(), {
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: "application/json",
        },
      });
      if (response.ok) {
        return (await response.json()) as T;
      }

      const body = await response.text().catch(() => "");
      if (response.status !== 429 || attempt >= this.maxRateLimitRetries) {
        if (response.status === 429) {
          const resetSeconds = parseRateLimitResetSeconds(
            response.headers?.get("x-rate-limit") ?? null,
          );
          throw new EventbriteRateLimitError(body, resetSeconds);
        }
        throw new EventbriteApiError(response.status, response.statusText, body);
      }

      attempt += 1;
      await this.sleepImpl(2 ** attempt * 1000);
    }
  }

  /** List events for an organization (single page). */
  async listOrganizationEventsPage(
    organizationId: string,
    page = 1,
  ): Promise<EventbriteEventsPage> {
    return this.request<EventbriteEventsPage>(
      `/organizations/${encodeURIComponent(organizationId)}/events/`,
      { page: String(page), page_size: "50" },
    );
  }

  /** List all organization events (follows pagination). */
  async listOrganizationEvents(organizationId: string): Promise<EventbriteEvent[]> {
    const events: EventbriteEvent[] = [];
    let page = 1;
    for (;;) {
      const result = await this.listOrganizationEventsPage(organizationId, page);
      events.push(...(result.events ?? []));
      if (!result.pagination?.has_more_items) break;
      page += 1;
      if (this.pageDelayMs > 0) await sleep(this.pageDelayMs);
    }
    return events;
  }

  /** List attendees for an event (single page). */
  async listEventAttendeesPage(
    eventId: string,
    page = 1,
  ): Promise<EventbriteAttendeesPage> {
    return this.request<EventbriteAttendeesPage>(
      `/events/${encodeURIComponent(eventId)}/attendees/`,
      {
        page: String(page),
        // `page_size` is not a valid parameter on this endpoint — EventBrite
        // returns 400 ARGUMENTS_ERROR ("Unknown parameter") if it's sent.
        // The API paginates at a fixed 50/page regardless; confirmed live
        // against a real event on 2026-08-08 while running #1142's import
        // for the first time (fixture-only tests never caught this).
        // Expand profile + answers when the token permits.
        expand: "answers",
      },
    );
  }

  /** List all attendees for an event (follows pagination). */
  async listEventAttendees(eventId: string): Promise<EventbriteAttendee[]> {
    const attendees: EventbriteAttendee[] = [];
    let page = 1;
    for (;;) {
      const result = await this.listEventAttendeesPage(eventId, page);
      attendees.push(...(result.attendees ?? []));
      if (!result.pagination?.has_more_items) break;
      page += 1;
      if (this.pageDelayMs > 0) await sleep(this.pageDelayMs);
    }
    return attendees;
  }

  /** Fetch a single order by id. */
  async getOrder(orderId: string): Promise<EventbriteOrder> {
    return this.request<EventbriteOrder>(
      `/orders/${encodeURIComponent(orderId)}/`,
    );
  }
}

/**
 * Resolve the operator token from environment. Never logs the value.
 * Returns null when unset (fixture/dry-run paths can proceed without it).
 */
export function resolveEventbriteToken(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): string | null {
  const raw =
    env.EVENTBRITE_API_TOKEN ??
    env.EVENTBRITE_OAUTH_TOKEN ??
    env.EVENTBRITE_PRIVATE_TOKEN ??
    null;
  if (raw == null || !String(raw).trim()) return null;
  return String(raw).trim();
}
