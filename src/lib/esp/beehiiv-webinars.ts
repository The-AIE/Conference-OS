/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Beehiiv Webinars API client (foundation for EPIC #77 / issue #467).
 *
 * Env-gated on `BEEHIIV_API_KEY` + `BEEHIIV_PUBLICATION_ID` (same contract as
 * the ESP provider and connection helpers). Never logs or returns the API key.
 * When credentials are absent every method returns a typed `not_configured`
 * result without throwing or calling the network.
 *
 * Official Beehiiv API v2 (developers.beehiiv.com OpenAPI, audited 2026-07-23)
 * does **not** expose webinar, registrant, attendance, or recording resources.
 * The product surface (Beehiiv Webinars / All Things AI Live plan) is real in
 * the product UI, but programmatic control is not in public API v2 yet. This
 * client therefore:
 *   1. Documents the intended REST surface (publication-scoped paths mirroring
 *      Beehiiv's existing resource style).
 *   2. Returns `not_supported` for every webinar operation under the default
 *      capability matrix (no speculative live HTTP against unknown routes).
 *   3. Keeps a real HTTP request path + typed DTOs so later issues (#468–#470)
 *      can flip capabilities and call the network the moment Beehiiv ships
 *      (or private) webinar endpoints — without re-implementing auth/result
 *      shapes.
 *
 * See also: `docs/runbooks/beehiiv-webinars-api.md`.
 */

import { type BeehiivConnectionStatus } from "@/lib/esp/beehiiv-connection";

// ---------------------------------------------------------------------------
// Config / status (reuses connection helpers; never surfaces the key)
// ---------------------------------------------------------------------------

type EnvSource = Readonly<Record<string, string | undefined>>;

const BEEHIIV_API_BASE = "https://api.beehiiv.com/v2";

interface BeehiivWebinarsConfig {
  apiKey: string;
  publicationId: string;
}

/**
 * Internal credential resolve. Never export — the API key must not leave this
 * module except as the Authorization header on outbound fetch.
 */
function resolveBeehiivWebinarsConfig(
  env: EnvSource = process.env,
): BeehiivWebinarsConfig | null {
  const apiKey = env.BEEHIIV_API_KEY?.trim() ?? "";
  const publicationId = env.BEEHIIV_PUBLICATION_ID?.trim() ?? "";
  if (!apiKey || !publicationId) return null;
  return { apiKey, publicationId };
}

export function isBeehiivWebinarsConfigured(
  env: EnvSource = process.env,
): boolean {
  return resolveBeehiivWebinarsConfig(env) !== null;
}

/**
 * Passive status for webinars automation. Same three values as ESP connection:
 * `connected | not_configured | error`. Passive path never returns `error`
 * (remote failures only appear from live method results). Never includes the key.
 */
export function getBeehiivWebinarsEnvStatus(
  env: EnvSource = process.env,
): BeehiivConnectionStatus {
  // Both key and publication id are required for webinar paths.
  // Status enum is shared with ESP (connected | not_configured | error);
  // passive path never returns error.
  if (!resolveBeehiivWebinarsConfig(env)) {
    return "not_configured";
  }
  return "connected";
}

// ---------------------------------------------------------------------------
// Capability matrix (source of truth for what we attempt over the network)
// ---------------------------------------------------------------------------

export type BeehiivWebinarOperation =
  | "list_webinars"
  | "get_webinar"
  | "create_webinar"
  | "update_webinar"
  | "add_registrant"
  | "list_registrants"
  | "get_attendance";

export interface BeehiivWebinarCapability {
  /** When false, methods return `not_supported` without calling the network. */
  supported: boolean;
  /** Intended HTTP method once Beehiiv exposes the resource. */
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /**
   * Path relative to `/v2`, with `{publicationId}` and `{webinarId}` placeholders.
   * Provisional: mirrors Beehiiv's publication-scoped REST style; not in OpenAPI.
   */
  pathTemplate: string;
  notes: string;
}

/**
 * Default support matrix as of 2026-07-23 audit of Beehiiv API v2 OpenAPI +
 * developers.beehiiv.com/llms.txt. All webinar operations are unsupported on
 * the public API. Paths are the intended shape for when Beehiiv ships them.
 */
export const BEEHIIV_WEBINARS_API_CAPABILITIES: Readonly<
  Record<BeehiivWebinarOperation, BeehiivWebinarCapability>
> = {
  list_webinars: {
    supported: false,
    method: "GET",
    pathTemplate: "/publications/{publicationId}/webinars",
    notes:
      "Not in Beehiiv API v2 OpenAPI (2026-07-23). Product webinars exist in UI only.",
  },
  get_webinar: {
    supported: false,
    method: "GET",
    pathTemplate: "/publications/{publicationId}/webinars/{webinarId}",
    notes: "Not in Beehiiv API v2 OpenAPI (2026-07-23).",
  },
  create_webinar: {
    supported: false,
    method: "POST",
    pathTemplate: "/publications/{publicationId}/webinars",
    notes: "Not in Beehiiv API v2 OpenAPI (2026-07-23).",
  },
  update_webinar: {
    supported: false,
    method: "PATCH",
    pathTemplate: "/publications/{publicationId}/webinars/{webinarId}",
    notes: "Not in Beehiiv API v2 OpenAPI (2026-07-23).",
  },
  add_registrant: {
    supported: false,
    method: "POST",
    pathTemplate:
      "/publications/{publicationId}/webinars/{webinarId}/registrants",
    notes: "Not in Beehiiv API v2 OpenAPI (2026-07-23).",
  },
  list_registrants: {
    supported: false,
    method: "GET",
    pathTemplate:
      "/publications/{publicationId}/webinars/{webinarId}/registrants",
    notes: "Not in Beehiiv API v2 OpenAPI (2026-07-23).",
  },
  get_attendance: {
    supported: false,
    method: "GET",
    pathTemplate:
      "/publications/{publicationId}/webinars/{webinarId}/attendance",
    notes:
      "Attendance, recording, and metrics are not exposed on public API v2. Recording URLs remain manual (VirtualSession.recordingUrl).",
  },
} as const;

export function isBeehiivWebinarOperationSupported(
  operation: BeehiivWebinarOperation,
  capabilities: Readonly<
    Record<BeehiivWebinarOperation, BeehiivWebinarCapability>
  > = BEEHIIV_WEBINARS_API_CAPABILITIES,
): boolean {
  return capabilities[operation]?.supported === true;
}

// ---------------------------------------------------------------------------
// DTOs (stable shapes for #468–#470 regardless of upstream payload churn)
// ---------------------------------------------------------------------------

export interface BeehiivWebinar {
  id: string;
  name: string;
  status?: string | null;
  /** ISO-8601 start time when present. */
  startsAt?: string | null;
  endsAt?: string | null;
  /** Public registration / webinar page URL. */
  registrationUrl?: string | null;
  /** Live join URL when distinct from registration. */
  joinUrl?: string | null;
  recordingUrl?: string | null;
  /** Raw upstream fields kept for forward compatibility (never includes secrets). */
  raw?: Record<string, unknown>;
}

export interface BeehiivWebinarRegistrant {
  id: string;
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  registeredAt?: string | null;
  status?: string | null;
  raw?: Record<string, unknown>;
}

export interface BeehiivWebinarAttendeeRow {
  registrantId?: string;
  email?: string;
  attended?: boolean;
  joinedAt?: string | null;
  leftAt?: string | null;
  /** Seconds watched when the API provides it. */
  watchTimeSeconds?: number | null;
}

export interface BeehiivWebinarAttendance {
  webinarId: string;
  registeredCount?: number | null;
  attendedCount?: number | null;
  /** Peak concurrent viewers when Beehiiv provides a rollup. */
  peakConcurrent?: number | null;
  /** Average watch time in seconds when Beehiiv provides a rollup. */
  avgWatchTimeSeconds?: number | null;
  /** Per-registrant rows when the API returns them. */
  attendees?: BeehiivWebinarAttendeeRow[];
  recordingUrl?: string | null;
  /** Webinar lifecycle hint when embedded in attendance payloads. */
  status?: string | null;
  raw?: Record<string, unknown>;
}

export interface CreateBeehiivWebinarInput {
  name: string;
  startsAt?: string;
  endsAt?: string;
  description?: string;
  /** Extra fields Beehiiv may accept later; never used for secrets. */
  extra?: Record<string, unknown>;
}

export interface UpdateBeehiivWebinarInput {
  name?: string;
  startsAt?: string;
  endsAt?: string;
  description?: string;
  extra?: Record<string, unknown>;
}

export interface AddBeehiivRegistrantInput {
  email: string;
  firstName?: string;
  lastName?: string;
  extra?: Record<string, unknown>;
}

export interface ListOptions {
  page?: number;
  limit?: number;
}

// ---------------------------------------------------------------------------
// Typed results (ok | not_configured | not_supported | error)
// ---------------------------------------------------------------------------

export type BeehiivWebinarsResultStatus =
  | "ok"
  | "not_configured"
  | "not_supported"
  | "error";

export type BeehiivWebinarsResult<T> =
  | { status: "ok"; data: T }
  | {
      status: "not_configured";
      message: string;
    }
  | {
      status: "not_supported";
      message: string;
      operation: BeehiivWebinarOperation;
    }
  | {
      status: "error";
      message: string;
      httpStatus?: number;
    };

const NOT_CONFIGURED_MESSAGE =
  "Beehiiv webinars are not configured. Set BEEHIIV_API_KEY and BEEHIIV_PUBLICATION_ID in the deployment environment.";

function notSupported(
  operation: BeehiivWebinarOperation,
  notes?: string,
): BeehiivWebinarsResult<never> {
  return {
    status: "not_supported",
    operation,
    message:
      notes?.trim() ||
      `Beehiiv Webinars API operation "${operation}" is not available on the public API v2 surface.`,
  };
}

function notConfigured(): BeehiivWebinarsResult<never> {
  return { status: "not_configured", message: NOT_CONFIGURED_MESSAGE };
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface BeehiivWebinarsClientOptions {
  env?: EnvSource;
  fetchImpl?: typeof fetch;
  /**
   * Override capability matrix (tests and future feature flags). Defaults to
   * `BEEHIIV_WEBINARS_API_CAPABILITIES` (all unsupported on public API v2).
   */
  capabilities?: Partial<
    Record<BeehiivWebinarOperation, Partial<BeehiivWebinarCapability>>
  >;
}

function mergeCapabilities(
  overrides?: BeehiivWebinarsClientOptions["capabilities"],
): Record<BeehiivWebinarOperation, BeehiivWebinarCapability> {
  const base = { ...BEEHIIV_WEBINARS_API_CAPABILITIES };
  if (!overrides) {
    return base as Record<BeehiivWebinarOperation, BeehiivWebinarCapability>;
  }
  for (const key of Object.keys(overrides) as BeehiivWebinarOperation[]) {
    const partial = overrides[key];
    if (partial) {
      base[key] = { ...base[key], ...partial };
    }
  }
  return base as Record<BeehiivWebinarOperation, BeehiivWebinarCapability>;
}

function expandPath(
  template: string,
  params: { publicationId: string; webinarId?: string },
): string {
  return template
    .replaceAll("{publicationId}", encodeURIComponent(params.publicationId))
    .replaceAll(
      "{webinarId}",
      encodeURIComponent(params.webinarId ?? ""),
    );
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
    if (typeof v === "string" && v.trim()) return v;
  }
  return null;
}

function mapWebinar(raw: unknown): BeehiivWebinar {
  const obj = asRecord(raw);
  const nested = asRecord(obj.data);
  const source = Object.keys(nested).length ? nested : obj;
  const id =
    pickString(source, ["id", "webinar_id", "uuid"]) ??
    (typeof source.id === "number" ? String(source.id) : "");
  const name =
    pickString(source, ["name", "title", "subject"]) ?? "Untitled webinar";
  return {
    id,
    name,
    status: pickString(source, ["status", "state"]),
    startsAt: pickString(source, [
      "starts_at",
      "start_at",
      "startsAt",
      "scheduled_at",
    ]),
    endsAt: pickString(source, ["ends_at", "end_at", "endsAt"]),
    registrationUrl: pickString(source, [
      "registration_url",
      "url",
      "web_url",
      "landing_page_url",
    ]),
    joinUrl: pickString(source, ["join_url", "live_url", "stream_url"]),
    recordingUrl: pickString(source, ["recording_url", "replay_url"]),
    raw: source,
  };
}

function mapRegistrant(raw: unknown): BeehiivWebinarRegistrant {
  const obj = asRecord(raw);
  const nested = asRecord(obj.data);
  const source = Object.keys(nested).length ? nested : obj;
  const id =
    pickString(source, ["id", "registrant_id", "subscription_id"]) ??
    (typeof source.id === "number" ? String(source.id) : "");
  const email = pickString(source, ["email"]) ?? "";
  return {
    id,
    email,
    firstName: pickString(source, ["first_name", "firstName"]),
    lastName: pickString(source, ["last_name", "lastName"]),
    registeredAt: pickString(source, [
      "registered_at",
      "created_at",
      "createdAt",
    ]),
    status: pickString(source, ["status", "state"]),
    raw: source,
  };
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

function mapAttendeeRow(raw: unknown): BeehiivWebinarAttendeeRow | null {
  const source = asRecord(raw);
  if (!Object.keys(source).length) return null;
  const email = pickString(source, ["email"]) ?? undefined;
  const registrantId =
    pickString(source, ["registrant_id", "registrantId", "id", "subscription_id"]) ??
    undefined;
  if (!email && !registrantId) return null;

  const joinedAt = pickString(source, [
    "joined_at",
    "joinedAt",
    "entered_at",
    "first_joined_at",
  ]);
  const leftAt = pickString(source, [
    "left_at",
    "leftAt",
    "exited_at",
    "last_left_at",
  ]);
  const watchTimeSeconds = pickNumber(source, [
    "watch_time_seconds",
    "watchTimeSeconds",
    "watch_time",
    "duration_seconds",
    "duration",
  ]);
  const attendedRaw = source.attended ?? source.did_attend ?? source.attended_webinar;
  const attended =
    typeof attendedRaw === "boolean"
      ? attendedRaw
      : joinedAt != null ||
          (watchTimeSeconds != null && watchTimeSeconds > 0) ||
          undefined;

  return {
    registrantId,
    email,
    attended,
    joinedAt,
    leftAt,
    watchTimeSeconds,
  };
}

function mapAttendance(
  webinarId: string,
  raw: unknown,
): BeehiivWebinarAttendance {
  const obj = asRecord(raw);
  const nested = asRecord(obj.data);
  const source = Object.keys(nested).length ? nested : obj;
  const registeredCount = pickNumber(source, [
    "registered_count",
    "registeredCount",
  ]);
  const attendedCount = pickNumber(source, [
    "attended_count",
    "attendedCount",
    "attendee_count",
    "attendeeCount",
  ]);
  const peakConcurrent = pickNumber(source, [
    "peak_concurrent",
    "peakConcurrent",
    "peak_viewers",
    "peakViewers",
  ]);
  const avgWatchTimeSeconds = pickNumber(source, [
    "avg_watch_time",
    "avgWatchTime",
    "avg_watch_time_seconds",
    "avgWatchTimeSeconds",
    "average_watch_time_seconds",
  ]);

  const attendeesRaw =
    source.attendees ??
    source.participants ??
    source.registrants ??
    asRecord(source.metrics).attendees;
  const attendees = Array.isArray(attendeesRaw)
    ? attendeesRaw
        .map(mapAttendeeRow)
        .filter((row): row is BeehiivWebinarAttendeeRow => row != null)
    : undefined;

  return {
    webinarId,
    registeredCount,
    attendedCount,
    peakConcurrent,
    avgWatchTimeSeconds,
    attendees,
    recordingUrl: pickString(source, [
      "recording_url",
      "replay_url",
      "recordingUrl",
    ]),
    status: pickString(source, ["status", "state"]),
    raw: source,
  };
}

export class BeehiivWebinarsClient {
  private readonly env: EnvSource;
  private readonly fetchImpl: typeof fetch;
  private readonly capabilities: Record<
    BeehiivWebinarOperation,
    BeehiivWebinarCapability
  >;

  constructor(options: BeehiivWebinarsClientOptions = {}) {
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.capabilities = mergeCapabilities(options.capabilities);
  }

  /** Safe status for callers/UI — never includes credentials. */
  getStatus(): BeehiivConnectionStatus {
    return getBeehiivWebinarsEnvStatus(this.env);
  }

  getCapabilities(): Readonly<
    Record<BeehiivWebinarOperation, BeehiivWebinarCapability>
  > {
    return this.capabilities;
  }

  async listWebinars(
    options: ListOptions = {},
  ): Promise<BeehiivWebinarsResult<BeehiivWebinar[]>> {
    return this.run("list_webinars", async (config) => {
      const qs = new URLSearchParams();
      if (options.page != null) qs.set("page", String(options.page));
      if (options.limit != null) qs.set("limit", String(options.limit));
      const path =
        expandPath(this.capabilities.list_webinars.pathTemplate, {
          publicationId: config.publicationId,
        }) + (qs.size ? `?${qs}` : "");
      const body = await this.requestJson(
        this.capabilities.list_webinars.method,
        path,
        config.apiKey,
      );
      if (body.status !== "ok") return body;
      const payload = asRecord(body.data);
      const list = Array.isArray(payload.data)
        ? payload.data
        : Array.isArray(body.data)
          ? body.data
          : [];
      return {
        status: "ok",
        data: list.map(mapWebinar).filter((w) => w.id),
      };
    });
  }

  async getWebinar(
    webinarId: string,
  ): Promise<BeehiivWebinarsResult<BeehiivWebinar>> {
    const id = webinarId?.trim();
    if (!id) {
      return {
        status: "error",
        message: "webinarId is required",
      };
    }
    return this.run("get_webinar", async (config) => {
      const path = expandPath(this.capabilities.get_webinar.pathTemplate, {
        publicationId: config.publicationId,
        webinarId: id,
      });
      const body = await this.requestJson(
        this.capabilities.get_webinar.method,
        path,
        config.apiKey,
      );
      if (body.status !== "ok") return body;
      const webinar = mapWebinar(body.data);
      if (!webinar.id) {
        return {
          status: "error",
          message: "Beehiiv webinar response was missing an id",
        };
      }
      return { status: "ok", data: webinar };
    });
  }

  async createWebinar(
    input: CreateBeehiivWebinarInput,
  ): Promise<BeehiivWebinarsResult<BeehiivWebinar>> {
    const name = input.name?.trim();
    if (!name) {
      return { status: "error", message: "name is required" };
    }
    return this.run("create_webinar", async (config) => {
      const path = expandPath(this.capabilities.create_webinar.pathTemplate, {
        publicationId: config.publicationId,
      });
      const payload = {
        name,
        starts_at: input.startsAt,
        ends_at: input.endsAt,
        description: input.description,
        ...(input.extra ?? {}),
      };
      const body = await this.requestJson(
        this.capabilities.create_webinar.method,
        path,
        config.apiKey,
        payload,
      );
      if (body.status !== "ok") return body;
      const webinar = mapWebinar(body.data);
      if (!webinar.id) {
        return {
          status: "error",
          message: "Beehiiv create webinar response was missing an id",
        };
      }
      return { status: "ok", data: webinar };
    });
  }

  async updateWebinar(
    webinarId: string,
    input: UpdateBeehiivWebinarInput,
  ): Promise<BeehiivWebinarsResult<BeehiivWebinar>> {
    const id = webinarId?.trim();
    if (!id) {
      return { status: "error", message: "webinarId is required" };
    }
    return this.run("update_webinar", async (config) => {
      const path = expandPath(this.capabilities.update_webinar.pathTemplate, {
        publicationId: config.publicationId,
        webinarId: id,
      });
      const payload: Record<string, unknown> = { ...(input.extra ?? {}) };
      if (input.name != null) payload.name = input.name;
      if (input.startsAt != null) payload.starts_at = input.startsAt;
      if (input.endsAt != null) payload.ends_at = input.endsAt;
      if (input.description != null) payload.description = input.description;
      const body = await this.requestJson(
        this.capabilities.update_webinar.method,
        path,
        config.apiKey,
        payload,
      );
      if (body.status !== "ok") return body;
      const webinar = mapWebinar(body.data);
      if (!webinar.id) webinar.id = id;
      return { status: "ok", data: webinar };
    });
  }

  async addRegistrant(
    webinarId: string,
    input: AddBeehiivRegistrantInput,
  ): Promise<BeehiivWebinarsResult<BeehiivWebinarRegistrant>> {
    const id = webinarId?.trim();
    const email = input.email?.trim();
    if (!id) {
      return { status: "error", message: "webinarId is required" };
    }
    if (!email) {
      return { status: "error", message: "email is required" };
    }
    return this.run("add_registrant", async (config) => {
      const path = expandPath(this.capabilities.add_registrant.pathTemplate, {
        publicationId: config.publicationId,
        webinarId: id,
      });
      const payload = {
        email,
        first_name: input.firstName,
        last_name: input.lastName,
        ...(input.extra ?? {}),
      };
      const body = await this.requestJson(
        this.capabilities.add_registrant.method,
        path,
        config.apiKey,
        payload,
      );
      if (body.status !== "ok") return body;
      const registrant = mapRegistrant(body.data);
      if (!registrant.email) registrant.email = email;
      return { status: "ok", data: registrant };
    });
  }

  async listRegistrants(
    webinarId: string,
    options: ListOptions = {},
  ): Promise<BeehiivWebinarsResult<BeehiivWebinarRegistrant[]>> {
    const id = webinarId?.trim();
    if (!id) {
      return { status: "error", message: "webinarId is required" };
    }
    return this.run("list_registrants", async (config) => {
      const qs = new URLSearchParams();
      if (options.page != null) qs.set("page", String(options.page));
      if (options.limit != null) qs.set("limit", String(options.limit));
      const path =
        expandPath(this.capabilities.list_registrants.pathTemplate, {
          publicationId: config.publicationId,
          webinarId: id,
        }) + (qs.size ? `?${qs}` : "");
      const body = await this.requestJson(
        this.capabilities.list_registrants.method,
        path,
        config.apiKey,
      );
      if (body.status !== "ok") return body;
      const payload = asRecord(body.data);
      const list = Array.isArray(payload.data)
        ? payload.data
        : Array.isArray(body.data)
          ? body.data
          : [];
      return {
        status: "ok",
        data: list.map(mapRegistrant).filter((r) => r.email || r.id),
      };
    });
  }

  async getAttendance(
    webinarId: string,
  ): Promise<BeehiivWebinarsResult<BeehiivWebinarAttendance>> {
    const id = webinarId?.trim();
    if (!id) {
      return { status: "error", message: "webinarId is required" };
    }
    return this.run("get_attendance", async (config) => {
      const path = expandPath(this.capabilities.get_attendance.pathTemplate, {
        publicationId: config.publicationId,
        webinarId: id,
      });
      const body = await this.requestJson(
        this.capabilities.get_attendance.method,
        path,
        config.apiKey,
      );
      if (body.status !== "ok") return body;
      return {
        status: "ok",
        data: mapAttendance(id, body.data),
      };
    });
  }

  // -----------------------------------------------------------------------
  // Internals
  // -----------------------------------------------------------------------

  private async run<T>(
    operation: BeehiivWebinarOperation,
    fn: (
      config: BeehiivWebinarsConfig,
    ) => Promise<BeehiivWebinarsResult<T>>,
  ): Promise<BeehiivWebinarsResult<T>> {
    const config = resolveBeehiivWebinarsConfig(this.env);
    if (!config) return notConfigured();

    const capability = this.capabilities[operation];
    if (!capability?.supported) {
      return notSupported(operation, capability?.notes);
    }

    try {
      return await fn(config);
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Unexpected Beehiiv webinars client error";
      // Never append env or headers into the message.
      return {
        status: "error",
        message: message.includes("Bearer")
          ? "Beehiiv webinars request failed"
          : message,
      };
    }
  }

  private async requestJson(
    method: string,
    path: string,
    apiKey: string,
    body?: unknown,
  ): Promise<BeehiivWebinarsResult<unknown>> {
    const url = path.startsWith("http")
      ? path
      : `${BEEHIIV_API_BASE}${path.startsWith("/") ? path : `/${path}`}`;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    };

    const init: RequestInit = { method, headers };
    if (body !== undefined && method !== "GET" && method !== "HEAD") {
      init.body = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, init);
    } catch {
      return {
        status: "error",
        message:
          "Could not reach Beehiiv. Check network connectivity and try again.",
      };
    }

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

    // Map HTTP failures without echoing response bodies that might include
    // sensitive diagnostics. Never include Authorization or the key.
    if (response.status === 401 || response.status === 403) {
      return {
        status: "error",
        httpStatus: response.status,
        message: "Beehiiv rejected the deployment API key (unauthorized).",
      };
    }

    if (response.status === 404 || response.status === 405) {
      return {
        status: "error",
        httpStatus: response.status,
        message: `Beehiiv webinars endpoint not found (HTTP ${response.status}).`,
      };
    }

    if (response.status === 501 || response.status === 422) {
      return {
        status: "error",
        httpStatus: response.status,
        message: `Beehiiv webinars request failed (HTTP ${response.status}).`,
      };
    }

    if (response.status >= 500) {
      return {
        status: "error",
        httpStatus: response.status,
        message: `Beehiiv server error (HTTP ${response.status}).`,
      };
    }

    return {
      status: "error",
      httpStatus: response.status,
      message: `Beehiiv webinars request failed (HTTP ${response.status}).`,
    };
  }
}

/** Convenience factory — same as `new BeehiivWebinarsClient(options)`. */
export function createBeehiivWebinarsClient(
  options: BeehiivWebinarsClientOptions = {},
): BeehiivWebinarsClient {
  return new BeehiivWebinarsClient(options);
}
