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
}>;

export interface EventbriteClientOptions {
  token: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
  /** Delay between paginated requests (ms). Default 50 (~20 rps). */
  pageDelayMs?: number;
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class EventbriteClient {
  private readonly token: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly pageDelayMs: number;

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
  }

  private async request<T>(path: string, query?: Record<string, string>): Promise<T> {
    const url = new URL(`${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value != null && value !== "") url.searchParams.set(key, value);
      }
    }
    const response = await this.fetchImpl(url.toString(), {
      method: "GET",
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/json",
      },
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new EventbriteApiError(response.status, response.statusText, body);
    }
    return (await response.json()) as T;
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
