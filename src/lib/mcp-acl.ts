/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * MCP capabilities increase from speaker_admin through event_admin to cos_admin, with missing roles
 * remaining read-only and ApiKey.eventId independently limiting the event scope. Human authorize()
 * permissions in src/lib/authz.ts complement this API-key policy and must not be treated as
 * interchangeable. Each tier is a strict superset: mint speaker_admin and event_admin keys with
 * eventId set, and reserve system-wide keys with eventId null for cos_admin. Keys without a role
 * remain read-only so existing public keys keep working.
 */

import { SITE_ADMIN_ROLE } from "./access-directory";

/**
 * Mark connector sign-in keys with this prefix so authentication applies per-call access checks and
 * the access page can list them. Manually choosing the prefix must only increase checking, never
 * grant authority.
 */
export const MCP_OAUTH_KEY_NAME_PREFIX = "MCP OAuth · ";

/** Whether a tool mutates event data. */
export type McpAccessMode = "read" | "write";

/**
 * Permission string required on the authenticating principal.
 * Today every MCP call needs the ApiKey scope `"mcp"`. Role tiers refine
 * which tools are listed and callable after that gate. Some tools also
 * require additional scopes (see `requiredScopes` / `MCP_SCOPE_EXPENSES_WRITE`).
 */
export type McpPermission = "mcp";

/**
 * Require expenses:write explicitly for budget mutations; schedule or event write access must not
 * confer financial authority. Do not include it in default role scopes.
 */
export const MCP_SCOPE_EXPENSES_WRITE = "expenses:write";

/**
 * Require legal:write separately from event or expense permissions. Ordinary role defaults omit it;
 * explicitly mint it or obtain the Clerk MCP administrator scopes.
 */
export const MCP_SCOPE_LEGAL_WRITE = "legal:write";

/**
 * Scopes stamped on a Clerk MCP admin and on the API key OAuth mints for
 * that human. Ordinary API keys do not receive these extra scopes via
 * DEFAULT_SCOPES_FOR_ROLE.
 *
 * Already-minted OAuth keys keep the scopes they were issued until the
 * client re-authorizes. Access tokens last 24h by default (mcp-oauth-ttl.ts). This list is not
 * written back onto existing ApiKey rows.
 */
export const CLERK_MCP_ADMIN_SCOPES = [
  "mcp",
  MCP_SCOPE_EXPENSES_WRITE,
  MCP_SCOPE_LEGAL_WRITE,
] as const;

/**
 * Require homepage:write with a system-wide principal at event tier or above for declared
 * site-content tools. Ordinary defaults omit it, and Clerk MCP administrators receive it only when
 * their site role is admin.
 */
export const MCP_SCOPE_HOMEPAGE_WRITE = "homepage:write";


/**
 * Use the same Clerk MCP scope calculation for session authentication and OAuth minting. Add
 * homepage:write only for the exact site-admin role.
 */
export function clerkMcpAdminScopes(siteRole: unknown): string[] {
  const scopes: string[] = [...CLERK_MCP_ADMIN_SCOPES];
  if (siteRole === SITE_ADMIN_ROLE) scopes.push(MCP_SCOPE_HOMEPAGE_WRITE);
  return scopes;
}

/**
 * Mintable MCP roles stored on ApiKey.mcpRole.
 * Null / missing role on a key means read-only (see roleRank).
 */
export type McpRole = "speaker_admin" | "event_admin" | "cos_admin";

/**
 * Documented minimum role for a tool (includes synthetic read_only for
 * keys with mcpRole = null). Used by the capability reference UI.
 */
export type McpMinRole = "read_only" | McpRole;

/** Capability tiers tools declare; roles must reach the tier to call. */
export type McpToolTier = "read" | "speaker" | "event" | "system";

export const MCP_ROLES: McpRole[] = ["speaker_admin", "event_admin", "cos_admin"];

/** Human-readable labels used in docs, key-minting UI, and error messages. */
export const MCP_ROLE_LABELS: Record<McpRole, string> = {
  speaker_admin: "Speaker Administrator",
  event_admin: "Event Administrator",
  cos_admin: "Conference OS Administrator",
};

/** Capability tiers, low → high. A role can call any tool whose tier is <= its own. */
const CAP_RANK: Record<McpToolTier, number> = {
  read: 0,
  speaker: 1,
  event: 2,
  system: 3,
};

/** The highest capability tier each role is allowed to reach. */
const ROLE_RANK: Record<McpRole, number> = {
  speaker_admin: CAP_RANK.speaker,
  event_admin: CAP_RANK.event,
  cos_admin: CAP_RANK.system,
};

export function isMcpRole(value: unknown): value is McpRole {
  return typeof value === "string" && (MCP_ROLES as string[]).includes(value);
}

/** No role → read-only (rank 0). Otherwise the role's max tier. */
function roleRank(role: McpRole | null): number {
  return role ? ROLE_RANK[role] : CAP_RANK.read;
}

export function roleCanReach(role: McpRole | null, tier: McpToolTier): boolean {
  return roleRank(role) >= CAP_RANK[tier];
}

/** Map a tool tier to the documented minimum mintable/synthetic role. */
function minRoleForTier(tier: McpToolTier): McpMinRole {
  if (tier === "system") return "cos_admin";
  if (tier === "event") return "event_admin";
  if (tier === "speaker") return "speaker_admin";
  return "read_only";
}

/** Who authenticated this MCP call. */
export type McpPrincipalType = "API_KEY" | "CLERK";

/**
 * Grant Clerk MCP administrators content-level event writes across explicitly targeted events,
 * without cos_admin system tools. Site administrators may additionally use declared homepage tools
 * with homepage:write.
 */
export const CLERK_MCP_ADMIN_ROLE: McpRole = "event_admin";

export interface McpAuthContext {
  /**
   * Stable principal id for rate limiting and audit.
   * API keys: ApiKey.id. Clerk humans: clerk user id.
   */
  keyId: string;
  /** The key's event scope. null = system-wide (cos_admin or Clerk human). */
  eventId: string | null;
  scopes: string[];
  role: McpRole | null;
  /**
   * Auth path. Defaults to API_KEY for older call sites / tests.
   * CLERK = OAuth/session human; never gets system-tier tools even if role
   * were elevated — see isContentOnlyPrincipal.
   */
  principalType?: McpPrincipalType;
  /** Set when principalType is CLERK. */
  clerkUserId?: string | null;
}

/** Keep human OAuth principals restricted to content operations. */
export function isContentOnlyPrincipal(ctx: McpAuthContext): boolean {
  return (ctx.principalType ?? "API_KEY") === "CLERK";
}

/** Actor fields for AuditLog rows. */
export function mcpAuditActor(ctx: McpAuthContext): {
  actorType: "API_KEY" | "HUMAN";
  actorId: string;
} {
  if ((ctx.principalType ?? "API_KEY") === "CLERK") {
    return {
      actorType: "HUMAN",
      actorId: ctx.clerkUserId || ctx.keyId,
    };
  }
  return { actorType: "API_KEY", actorId: ctx.keyId };
}

export type AuthorizeResult =
  | { ok: true; eventId: string | null }
  | { ok: false; code: number; message: string };

/**
 * Decide whether a tool call is permitted and resolve the effective event
 * id the handler should operate on.
 *
 * @param tier          the tier the tool requires
 * @param ctx           the caller (from the validated API key)
 * @param targetEventId the eventId the caller passed in the tool args (or null)
 */
export interface AuthorizeToolCallOptions {
  /**
   * Allow event-tier tools with no event target only for system-wide principals, returning null as
   * the authorized target even if a client supplies an event. Reject event-scoped principals before
   * handlers run and retain ordinary target checks when this option is unset.
   */
  noEventTarget?: boolean;
}

export function authorizeToolCall(
  tier: McpToolTier,
  ctx: McpAuthContext,
  targetEventId: string | null,
  options?: AuthorizeToolCallOptions
): AuthorizeResult {
  // 1) Role must reach the tool's tier.
  if (!roleCanReach(ctx.role, tier)) {
    const need =
      tier === "system"
        ? MCP_ROLE_LABELS.cos_admin
        : tier === "event"
          ? MCP_ROLE_LABELS.event_admin
          : MCP_ROLE_LABELS.speaker_admin;
    return {
      ok: false,
      code: -32003, // application-defined: forbidden
      message: `This tool requires the ${need} role or higher.`,
    };
  }

  // Org-wide tools (noEventTarget): event-tier role, but there is no event
  // to target. Step 4 below is unchanged for every other tool — a system-wide
  // key still must pass eventId for an ordinary event-tier call.
  // Refusal uses ctx.eventId (the principal), not the client argument, so a
  // system-wide caller who also passes a dummy eventId is still allowed and
  // the authorized event id stays null.
  if (options?.noEventTarget === true) {
    if (ctx.eventId !== null) {
      return {
        ok: false,
        code: -32003,
        message:
          "This tool is organization-wide and refuses event-scoped principals. Use a system-wide key (eventId null).",
      };
    }
    return { ok: true, eventId: null };
  }

  // 2) Cross-event system tools require a system-wide principal.
  if (tier === "read" && ctx.eventId === null) {
    // system-wide read key: honor whatever event the caller named.
    return { ok: true, eventId: targetEventId };
  }
  if (tier === "system") {
    if (ctx.eventId !== null) {
      return { ok: false, code: -32003, message: "System-tier tools require a system-wide key (no eventId)." };
    }
    return { ok: true, eventId: targetEventId };
  }

  // 3) Event-scoped key: it may only ever act on its own event.
  if (ctx.eventId) {
    if (targetEventId && targetEventId !== ctx.eventId) {
      return {
        ok: false,
        code: -32602,
        message: "eventId does not match this API key's event scope.",
      };
    }
    // Inherit the key's event when the caller omits it.
    return { ok: true, eventId: ctx.eventId };
  }

  // 4) System-wide key acting at speaker/event tier (e.g. a cos_admin key):
  //    an explicit target event is required so we know what to touch.
  if (!targetEventId) {
    return {
      ok: false,
      code: -32602,
      message: "eventId is required for this tool when using a system-wide key.",
    };
  }
  return { ok: true, eventId: targetEventId };
}

/**
 * Allow declared site-content tools to use organization-wide event-tier authorization only for a
 * system-wide principal holding the required scope. Event-scoped principals never qualify, and
 * other system tools keep their normal tier requirements.
 */
export function canUseSiteContentTool(
  ctx: McpAuthContext,
  scope: string | undefined
): boolean {
  if (!scope) return false;
  if (ctx.eventId !== null) return false;
  if (!roleCanReach(ctx.role, "event")) return false;
  return principalHasScopes(ctx, [scope]);
}

/**
 * For entity-addressed writes (update_speaker by sessionId, set_cfp_status by
 * submissionId, …) the router can't know the event up front. After the handler
 * loads the entity, it calls this to confirm the entity's event is inside the
 * key's scope. A system-wide key (eventId null) passes for any event.
 */
export function eventInScope(ctx: McpAuthContext, entityEventId: string | null): boolean {
  if (ctx.eventId === null) return true;
  return ctx.eventId === entityEventId;
}

/**
 * Default REST scope bundle stamped onto a key when it is minted for a role.
 * The MCP endpoint itself only requires the "mcp" scope (capability is driven
 * by mcpRole); these bundles decide what the same key can do against the
 * granular /api/v1 REST surface.
 */
export const DEFAULT_SCOPES_FOR_ROLE: Record<McpRole, string[]> = {
  speaker_admin: ["mcp", "sessions:read", "sessions:write", "cfp:read", "cfp:write"],
  event_admin: [
    "mcp",
    "events:read",
    "events:write",
    "sessions:read",
    "sessions:write",
    "cfp:read",
    "cfp:write",
    "rooms:read",
    "rooms:write",
    "sponsors:read",
    "sponsors:write",
    "comms:read",
    "comms:write",
    "reports:read",
    "faq:read",
    "faq:write",
    "registrations:read",
    "scholarships:read",
    "scholarships:write",
    "checkin:write",
  ],
  cos_admin: [
    "mcp",
    "events:read",
    "events:write",
    "registrations:read",
    "registrations:write",
    "scholarships:read",
    "scholarships:write",
    "cfp:read",
    "cfp:write",
    "sessions:read",
    "sessions:write",
    "rooms:read",
    "rooms:write",
    "sponsors:read",
    "sponsors:write",
    "comms:read",
    "comms:write",
    "reports:read",
    "faq:read",
    "faq:write",
    "checkin:write",
  ],
};

// ─── Capability-reference helpers (docs / organizer UI) ───────────────────

export interface McpToolAcl {
  /** Read vs write (and future dry-run annotations live here). */
  access: McpAccessMode;
  /** ApiKey scope (or future membership capability) required to call the tool. */
  requiredPermission: McpPermission;
  /**
   * Minimum role when role-filtered tools/list is active.
   * Enforced at tools/call via authorizeToolCall + roleCanReach.
   */
  minRole: McpMinRole;
  /**
   * Require additional scopes, such as expenses:write, beyond MCP access and role tier. Enforce them
   * at tools/call through principalHasScopes and fail closed.
   */
  requiredScopes?: readonly string[];
}

/** Default ACL for production read-only MCP tools. */
export const MCP_READ_ONLY_ACL: McpToolAcl = {
  access: "read",
  requiredPermission: "mcp",
  minRole: "read_only",
};

/** Build ACL metadata for a tool from its tier, write flag, and optional extra scopes. */
export function aclForTool(
  tier: McpToolTier,
  write: boolean,
  requiredScopes?: readonly string[]
): McpToolAcl {
  return {
    access: write ? "write" : "read",
    requiredPermission: "mcp",
    minRole: minRoleForTier(tier),
    ...(requiredScopes && requiredScopes.length > 0
      ? { requiredScopes: [...requiredScopes] }
      : {}),
  };
}

/**
 * True when the principal holds every required extra scope.
 * Empty/undefined required list → allowed (role/tier already checked).
 * Fail closed: missing scopes array on ctx is treated as no scopes.
 */
export function principalHasScopes(
  ctx: McpAuthContext,
  required: readonly string[] | undefined
): boolean {
  if (!required || required.length === 0) return true;
  const have = new Set(ctx.scopes ?? []);
  return required.every((scope) => have.has(scope));
}

export function isWriteAccess(access: McpAccessMode): boolean {
  return access === "write";
}

export function isReadAccess(access: McpAccessMode): boolean {
  return access === "read";
}

/** Human- and agent-readable ACL line for docs and the capability manifest. */
export function describeMcpAcl(acl: McpToolAcl): string {
  const mode = acl.access === "write" ? "write" : "read-only";
  let summary = `API key scope \`${acl.requiredPermission}\` (${mode}; min role ${acl.minRole})`;
  if (acl.requiredScopes && acl.requiredScopes.length > 0) {
    summary += `; also requires ${acl.requiredScopes.map((s) => `\`${s}\``).join(", ")}`;
  }
  return summary;
}

/**
 * Never expose shell, file, infrastructure, secret, schema, billing, role, or configuration
 * handlers merely because they are registered. The narrow promote_install exception advances only a
 * customer's release pin under cos_admin API-key authority, requiring a strict-forward blessed
 * ancestor, no migration delta, an unfrozen window, and an audit; it must never expand to canonical
 * main/release or live-schema writes.
 */
export const MCP_TOOL_DENYLIST = [
  "run_shell",
  "exec_command",
  "write_file",
  "read_file",
  "delete_file",
  "deploy",
  "trigger_deploy",
  "migrate_schema",
  "run_migration",
  "prisma_migrate",
  "manage_secrets",
  "set_env",
  "get_secrets",
  "manage_api_keys",
  "revoke_api_keys",
  "change_user_roles",
  "set_user_role",
  "manage_billing",
  "update_billing",
  "manage_webhooks_signing_secret",
] as const;

export type McpDeniedTool = (typeof MCP_TOOL_DENYLIST)[number];

export function isDeniedMcpTool(name: string): boolean {
  return (MCP_TOOL_DENYLIST as readonly string[]).includes(name);
}
