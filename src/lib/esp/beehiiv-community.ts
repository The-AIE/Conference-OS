/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Beehiiv Community API client (#21).
 *
 * Env-gated on `BEEHIIV_API_KEY`. Publication id comes from per-event
 * EventIntegration config or `BEEHIIV_PUBLICATION_ID`. When the API key is
 * unset every method returns typed `not_configured` without network calls.
 *
 * Official Beehiiv API v2 OpenAPI (audited 2026-07-23 via developers.beehiiv.com
 * /llms.txt) does **not** list community invite / channel / post resources —
 * Community is product + MCP-native (create_community_invite, save_community_post,
 * list_community_posts). This client:
 *   1. Documents provisional REST paths in Beehiiv's publication-scoped style.
 *   2. Defaults the capability matrix to `supported: false` (no speculative HTTP).
 *   3. Keeps real HTTP + DTO mapping so we can flip capabilities when Beehiiv
 *      ships public community endpoints (or private beta paths).
 *
 * Secrets never leave this module except as the Authorization header.
 */

import { type BeehiivConnectionStatus } from "@/lib/esp/beehiiv-connection";
import { resolveCommunityPublicationId } from "@/lib/esp/beehiiv-community-config";

// ---------------------------------------------------------------------------
// Config / status
// ---------------------------------------------------------------------------

type EnvSource = Readonly<Record<string, string | undefined>>;

const BEEHIIV_API_BASE = "https://api.beehiiv.com/v2";

interface BeehiivCommunityCredentials {
  apiKey: string;
  publicationId: string;
}

export function isBeehiivCommunityConfigured(
  env: EnvSource = process.env,
  publicationId?: string | null,
): boolean {
  const apiKey = env.BEEHIIV_API_KEY?.trim() ?? "";
  const pub =
    publicationId?.trim() ||
    env.BEEHIIV_PUBLICATION_ID?.trim() ||
    "";
  return Boolean(apiKey && pub);
}

export function getBeehiivCommunityEnvStatus(
  env: EnvSource = process.env,
  publicationId?: string | null,
): BeehiivConnectionStatus {
  return isBeehiivCommunityConfigured(env, publicationId)
    ? "connected"
    : "not_configured";
}

function resolveCredentials(
  env: EnvSource,
  publicationIdOverride?: string | null,
): BeehiivCommunityCredentials | null {
  const apiKey = env.BEEHIIV_API_KEY?.trim() ?? "";
  const publicationId =
    publicationIdOverride?.trim() ||
    env.BEEHIIV_PUBLICATION_ID?.trim() ||
    "";
  if (!apiKey || !publicationId) return null;
  return { apiKey, publicationId };
}

// ---------------------------------------------------------------------------
// Capability matrix
// ---------------------------------------------------------------------------

export type BeehiivCommunityOperation =
  | "create_community_invite"
  | "list_community_posts"
  | "save_community_post"
  | "list_community_channels"
  | "update_community_member_roles";

export interface BeehiivCommunityCapability {
  supported: boolean;
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  pathTemplate: string;
  notes: string;
}

/**
 * Default support matrix. Community ops are MCP-native today; public REST
 * paths below are provisional (publication-scoped style) and disabled.
 */
export const BEEHIIV_COMMUNITY_API_CAPABILITIES: Readonly<
  Record<BeehiivCommunityOperation, BeehiivCommunityCapability>
> = {
  create_community_invite: {
    supported: false,
    method: "POST",
    pathTemplate: "/publications/{publicationId}/community/invites",
    notes:
      "MCP create_community_invite (source=segment, reminders). Not in public API v2 OpenAPI (2026-07-23).",
  },
  list_community_posts: {
    supported: false,
    method: "GET",
    pathTemplate: "/publications/{publicationId}/community/posts",
    notes: "MCP list_community_posts. Not in public API v2 OpenAPI (2026-07-23).",
  },
  save_community_post: {
    supported: false,
    method: "POST",
    pathTemplate: "/publications/{publicationId}/community/posts",
    notes: "MCP save_community_post. Not in public API v2 OpenAPI (2026-07-23).",
  },
  list_community_channels: {
    supported: false,
    method: "GET",
    pathTemplate: "/publications/{publicationId}/community/channels",
    notes:
      "MCP list_community_channels. Not in public API v2 OpenAPI (2026-07-23).",
  },
  update_community_member_roles: {
    supported: false,
    method: "PATCH",
    pathTemplate:
      "/publications/{publicationId}/community/members/{memberId}/roles",
    notes:
      "MCP update_community_member_roles. Not in public API v2 OpenAPI (2026-07-23).",
  },
} as const;

export function isBeehiivCommunityOperationSupported(
  operation: BeehiivCommunityOperation,
  capabilities: Readonly<
    Record<BeehiivCommunityOperation, BeehiivCommunityCapability>
  > = BEEHIIV_COMMUNITY_API_CAPABILITIES,
): boolean {
  return capabilities[operation]?.supported === true;
}

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export interface BeehiivCommunityPost {
  id: string;
  title?: string | null;
  body?: string | null;
  channelId?: string | null;
  authorName?: string | null;
  createdAt?: string | null;
  url?: string | null;
  raw?: Record<string, unknown>;
}

export interface BeehiivCommunityChannel {
  id: string;
  name: string;
  slug?: string | null;
  raw?: Record<string, unknown>;
}

export interface BeehiivCommunityInviteResult {
  inviteId?: string | null;
  email: string;
  status?: string | null;
  raw?: Record<string, unknown>;
}

export interface CreateCommunityInviteInput {
  /** Single email invite. Preferred for per-registration pipeline. */
  email: string;
  firstName?: string | null;
  lastName?: string | null;
  /** Beehiiv segment id when source is segment (batch path). */
  segmentId?: string | null;
  /** When true, Beehiiv sends the 3-day reminder (product default). */
  sendReminder?: boolean;
  /** Optional welcome message body. */
  message?: string | null;
  /** Idempotency / source tag for our side (never sent as secret). */
  sourceKey?: string | null;
}

export interface SaveCommunityPostInput {
  body: string;
  title?: string | null;
  channelId?: string | null;
  /** When true, pin the post in the channel if the API supports it. */
  pinned?: boolean;
}

export interface ListCommunityPostsOptions {
  channelId?: string | null;
  page?: number;
  limit?: number;
}

// ---------------------------------------------------------------------------
// Typed results
// ---------------------------------------------------------------------------

export type BeehiivCommunityResultStatus =
  | "ok"
  | "not_configured"
  | "not_supported"
  | "error";

export type BeehiivCommunityResult<T> =
  | { status: "ok"; data: T }
  | { status: "not_configured"; message: string }
  | {
      status: "not_supported";
      message: string;
      operation: BeehiivCommunityOperation;
    }
  | { status: "error"; message: string; httpStatus?: number };

const NOT_CONFIGURED_MESSAGE =
  "Beehiiv Community is not configured. Set BEEHIIV_API_KEY (and a publication id via env or event community config).";

function notSupported(
  operation: BeehiivCommunityOperation,
  notes?: string,
): BeehiivCommunityResult<never> {
  return {
    status: "not_supported",
    operation,
    message:
      notes?.trim() ||
      `Beehiiv Community API operation "${operation}" is not available on the public API v2 surface.`,
  };
}

function notConfigured(): BeehiivCommunityResult<never> {
  return { status: "not_configured", message: NOT_CONFIGURED_MESSAGE };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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

function expandPath(
  template: string,
  params: { publicationId: string; memberId?: string },
): string {
  return template
    .replaceAll("{publicationId}", encodeURIComponent(params.publicationId))
    .replaceAll("{memberId}", encodeURIComponent(params.memberId ?? ""));
}

function mapPost(raw: unknown): BeehiivCommunityPost {
  const obj = asRecord(raw);
  const nested = asRecord(obj.data);
  const source = Object.keys(nested).length ? nested : obj;
  const id =
    pickString(source, ["id", "post_id", "uuid"]) ??
    (typeof source.id === "number" ? String(source.id) : "");
  return {
    id,
    title: pickString(source, ["title", "subject", "name"]),
    body: pickString(source, ["body", "content", "text", "html"]),
    channelId: pickString(source, ["channel_id", "channelId"]),
    authorName: pickString(source, [
      "author_name",
      "authorName",
      "author",
      "display_name",
    ]),
    createdAt: pickString(source, [
      "created_at",
      "createdAt",
      "published_at",
      "publishedAt",
    ]),
    url: pickString(source, ["url", "web_url", "permalink"]),
    raw: source,
  };
}

function mapChannel(raw: unknown): BeehiivCommunityChannel {
  const obj = asRecord(raw);
  const nested = asRecord(obj.data);
  const source = Object.keys(nested).length ? nested : obj;
  const id =
    pickString(source, ["id", "channel_id"]) ??
    (typeof source.id === "number" ? String(source.id) : "");
  const name = pickString(source, ["name", "title", "slug"]) ?? "Channel";
  return {
    id,
    name,
    slug: pickString(source, ["slug"]),
    raw: source,
  };
}

function mapInvite(
  email: string,
  raw: unknown,
): BeehiivCommunityInviteResult {
  const obj = asRecord(raw);
  const nested = asRecord(obj.data);
  const source = Object.keys(nested).length ? nested : obj;
  return {
    inviteId: pickString(source, ["id", "invite_id", "inviteId"]),
    email:
      pickString(source, ["email"]) ??
      email,
    status: pickString(source, ["status", "state"]),
    raw: source,
  };
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface BeehiivCommunityClientOptions {
  env?: EnvSource;
  fetchImpl?: typeof fetch;
  /** Override publication id (from EventIntegration community config). */
  publicationId?: string | null;
  capabilities?: Partial<
    Record<BeehiivCommunityOperation, Partial<BeehiivCommunityCapability>>
  >;
}

function mergeCapabilities(
  overrides?: BeehiivCommunityClientOptions["capabilities"],
): Record<BeehiivCommunityOperation, BeehiivCommunityCapability> {
  const base = { ...BEEHIIV_COMMUNITY_API_CAPABILITIES };
  if (!overrides) {
    return base as Record<
      BeehiivCommunityOperation,
      BeehiivCommunityCapability
    >;
  }
  for (const key of Object.keys(overrides) as BeehiivCommunityOperation[]) {
    const partial = overrides[key];
    if (partial) {
      base[key] = { ...base[key], ...partial };
    }
  }
  return base as Record<
    BeehiivCommunityOperation,
    BeehiivCommunityCapability
  >;
}

export class BeehiivCommunityClient {
  private readonly env: EnvSource;
  private readonly fetchImpl: typeof fetch;
  private readonly publicationIdOverride: string | null;
  private readonly capabilities: Record<
    BeehiivCommunityOperation,
    BeehiivCommunityCapability
  >;

  constructor(options: BeehiivCommunityClientOptions = {}) {
    this.env = options.env ?? process.env;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.publicationIdOverride = options.publicationId?.trim() || null;
    this.capabilities = mergeCapabilities(options.capabilities);
  }

  getStatus(): BeehiivConnectionStatus {
    return getBeehiivCommunityEnvStatus(this.env, this.publicationIdOverride);
  }

  getCapabilities(): Readonly<
    Record<BeehiivCommunityOperation, BeehiivCommunityCapability>
  > {
    return this.capabilities;
  }

  private credentials(): BeehiivCommunityCredentials | null {
    return resolveCredentials(this.env, this.publicationIdOverride);
  }

  private async run<T>(
    operation: BeehiivCommunityOperation,
    fn: (
      config: BeehiivCommunityCredentials,
    ) => Promise<BeehiivCommunityResult<T>>,
  ): Promise<BeehiivCommunityResult<T>> {
    const config = this.credentials();
    if (!config) return notConfigured();

    const cap = this.capabilities[operation];
    if (!cap?.supported) {
      return notSupported(operation, cap?.notes);
    }

    try {
      return await fn(config);
    } catch (err) {
      return {
        status: "error",
        message:
          err instanceof Error
            ? err.message
            : "Beehiiv Community request failed",
      };
    }
  }

  private async requestJson(
    method: string,
    path: string,
    apiKey: string,
    body?: unknown,
  ): Promise<BeehiivCommunityResult<unknown>> {
    const url = path.startsWith("http")
      ? path
      : `${BEEHIIV_API_BASE}${path.startsWith("/") ? path : `/${path}`}`;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    };

    const init: RequestInit = { method, headers };
    if (body !== undefined && method !== "GET" && method !== "DELETE") {
      init.body = JSON.stringify(body);
    }

    const response = await this.fetchImpl(url, init);

    if (response.status === 204) {
      return { status: "ok", data: {} };
    }

    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      const obj = asRecord(parsed);
      const message =
        pickString(obj, ["message", "error", "detail"]) ||
        `Beehiiv Community API error (HTTP ${response.status})`;
      return {
        status: "error",
        message,
        httpStatus: response.status,
      };
    }

    return { status: "ok", data: parsed };
  }

  async createCommunityInvite(
    input: CreateCommunityInviteInput,
  ): Promise<BeehiivCommunityResult<BeehiivCommunityInviteResult>> {
    const email = input.email?.trim().toLowerCase();
    if (!email) {
      return { status: "error", message: "email is required" };
    }

    return this.run("create_community_invite", async (config) => {
      const path = expandPath(
        this.capabilities.create_community_invite.pathTemplate,
        { publicationId: config.publicationId },
      );
      const payload: Record<string, unknown> = {
        email,
        first_name: input.firstName?.trim() || undefined,
        last_name: input.lastName?.trim() || undefined,
        source: input.segmentId?.trim() ? "segment" : "email",
        segment_id: input.segmentId?.trim() || undefined,
        send_reminder: input.sendReminder !== false,
        message: input.message?.trim() || undefined,
      };
      const body = await this.requestJson(
        this.capabilities.create_community_invite.method,
        path,
        config.apiKey,
        payload,
      );
      if (body.status !== "ok") return body;
      return { status: "ok", data: mapInvite(email, body.data) };
    });
  }

  async listCommunityPosts(
    options: ListCommunityPostsOptions = {},
  ): Promise<BeehiivCommunityResult<BeehiivCommunityPost[]>> {
    return this.run("list_community_posts", async (config) => {
      const qs = new URLSearchParams();
      if (options.channelId?.trim()) {
        qs.set("channel_id", options.channelId.trim());
      }
      if (options.page != null) qs.set("page", String(options.page));
      if (options.limit != null) qs.set("limit", String(options.limit));
      const path =
        expandPath(this.capabilities.list_community_posts.pathTemplate, {
          publicationId: config.publicationId,
        }) + (qs.size ? `?${qs}` : "");
      const body = await this.requestJson(
        this.capabilities.list_community_posts.method,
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
        data: list.map(mapPost).filter((p) => p.id),
      };
    });
  }

  async saveCommunityPost(
    input: SaveCommunityPostInput,
  ): Promise<BeehiivCommunityResult<BeehiivCommunityPost>> {
    const bodyText = input.body?.trim();
    if (!bodyText) {
      return { status: "error", message: "body is required" };
    }

    return this.run("save_community_post", async (config) => {
      const path = expandPath(
        this.capabilities.save_community_post.pathTemplate,
        { publicationId: config.publicationId },
      );
      const payload: Record<string, unknown> = {
        body: bodyText,
        title: input.title?.trim() || undefined,
        channel_id: input.channelId?.trim() || undefined,
        pinned: input.pinned === true ? true : undefined,
      };
      const body = await this.requestJson(
        this.capabilities.save_community_post.method,
        path,
        config.apiKey,
        payload,
      );
      if (body.status !== "ok") return body;
      const post = mapPost(body.data);
      if (!post.id) {
        // Some create responses may omit id until list — still treat as ok with
        // a synthetic placeholder so callers can log success without crashing.
        return {
          status: "ok",
          data: { ...post, id: post.id || "created" },
        };
      }
      return { status: "ok", data: post };
    });
  }

  async listCommunityChannels(): Promise<
    BeehiivCommunityResult<BeehiivCommunityChannel[]>
  > {
    return this.run("list_community_channels", async (config) => {
      const path = expandPath(
        this.capabilities.list_community_channels.pathTemplate,
        { publicationId: config.publicationId },
      );
      const body = await this.requestJson(
        this.capabilities.list_community_channels.method,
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
        data: list.map(mapChannel).filter((c) => c.id),
      };
    });
  }

  async updateCommunityMemberRoles(input: {
    memberId: string;
    roles: string[];
  }): Promise<BeehiivCommunityResult<{ memberId: string; roles: string[] }>> {
    const memberId = input.memberId?.trim();
    if (!memberId) {
      return { status: "error", message: "memberId is required" };
    }
    const roles = (input.roles ?? [])
      .map((r) => r.trim())
      .filter(Boolean);
    if (roles.length === 0) {
      return { status: "error", message: "roles is required" };
    }

    return this.run("update_community_member_roles", async (config) => {
      const path = expandPath(
        this.capabilities.update_community_member_roles.pathTemplate,
        { publicationId: config.publicationId, memberId },
      );
      const body = await this.requestJson(
        this.capabilities.update_community_member_roles.method,
        path,
        config.apiKey,
        { roles },
      );
      if (body.status !== "ok") return body;
      return { status: "ok", data: { memberId, roles } };
    });
  }
}

export function createBeehiivCommunityClient(
  options: BeehiivCommunityClientOptions = {},
): BeehiivCommunityClient {
  return new BeehiivCommunityClient(options);
}

/**
 * Convenience: resolve publication id from community config + env.
 * Re-exported shape for callers that already hold a parsed config.
 */
export function publicationIdForCommunity(
  configPublicationId: string | null | undefined,
  env: EnvSource = process.env,
): string | null {
  return resolveCommunityPublicationId(
    { publicationId: configPublicationId ?? null },
    env,
  );
}
