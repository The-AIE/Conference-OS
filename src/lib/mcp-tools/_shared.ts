/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "../db";
import type { Prisma } from "@prisma/client";
import { aclForTool, mcpAuditActor, type McpAuthContext, type McpToolAcl, type McpToolTier } from "../mcp-acl";

export const CFP_STATUSES = [
  "SUBMITTED",
  "UNDER_REVIEW",
  "ACCEPTED",
  "DECLINED",
  "WAITLISTED",
  "WITHDRAWN",
  "CONFIRMED",
  "NO_SHOW",
] as const;

export const EVENT_STATUSES = ["DRAFT", "COMING_SOON", "PUBLISHED", "CANCELLED", "COMPLETED"] as const;

export const SESSION_TYPES = [
  "TALK",
  "KEYNOTE",
  "WORKSHOP",
  "PANEL",
  "BREAK",
  "LUNCH",
  "NETWORKING",
  "LIGHTNING",
] as const;

// ─── Tool descriptor (protocol + ACL + handler) ──────────

export interface McpInputSchema {
  type: "object";
  /**
   * Allow JSON Schema type arrays such as ["string", "null"] so validating clients accept the
   * documented null-to-clear inputs.
   */
  properties: Record<
    string,
    { type: string | string[]; description?: string; enum?: string[]; minimum?: number; maximum?: number; items?: { type: string } }
  >;
  required?: string[];
}

/**
 * Full registry entry: protocol fields (name, description, inputSchema) plus
 * docs/ACL metadata used by listMcpCapabilities. tools/list strips extras.
 */

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: McpInputSchema;
  /** What the tool returns / how it behaves — for humans and agents. */
  behaviorSummary: string;
  /** Access control attached at the registry (not a parallel list). */
  acl: McpToolAcl;
}

type ToolHandler = (
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  /** Effective eventId resolved by the ACL for eventId-addressed tools. */
  eventId: string | null
) => Promise<unknown>;

export interface ToolDescriptor {
  def: McpToolDefinition;
  /** Minimum capability tier required to call this tool. */
  tier: McpToolTier;
  /** Whether the tool mutates state (affects audit-log action naming). */
  write: boolean;
  /** Present on the seven audited writers. The transport boundary does not use this flag to return thrown text. */
  auditedErrors?: true;
  /**
   * Extra ApiKey scopes required beyond role tier (e.g. expenses:write).
   * Enforced at tools/call via principalHasScopes — fail closed.
   */
  requiredScopes?: readonly string[];
  /**
   * Allow event-tier tools without an event target only for system-wide principals. authorizeToolCall
   * rejects non-null ctx.eventId before the handler; leave this unset for ordinary tools.
   */
  noEventTarget?: boolean;
  /**
   * Allow a system-wide event-tier principal holding this scope to call a site-content tool
   * organization-wide, while retaining the tool tier for API keys. Consult canUseSiteContentTool in
   * mcp-acl.ts for the authorization rule.
   */
  siteContentScope?: string;
  handler: ToolHandler;
}

// ─── Small helpers ───────────────────────────────────────

export function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

export function reqStr(params: Record<string, unknown>, key: string): string {
  const v = params[key];
  if (typeof v !== "string" || !v) throw new Error(`Missing required parameter: ${key}`);
  return v;
}

export function optDate(v: unknown): Date | undefined {
  if (typeof v !== "string") return undefined;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error("Invalid date value");
  return d;
}

/** Build a Prisma update payload from an allowlist. */

export function buildPatch(
  params: Record<string, unknown>,
  fields: Record<string, (v: unknown) => unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, coerce] of Object.entries(fields)) {
    if (key in params && params[key] !== undefined && params[key] !== null) {
      const val = coerce(params[key]);
      if (val !== undefined) out[key] = val;
    }
  }
  return out;
}

/**
 * AuditLog row shape shared by the root-client `audit()` helper and by
 * writers that insert the row on their own transaction client. One shape:
 * a hand-built twin drifts, and a drift is how an audit failure stops
 * rolling the entity write back. `actorType` comes from `mcpAuditActor`.
 */
export function auditLogCreateData(
  ctx: McpAuthContext,
  action: string,
  entityType: string,
  entityId: string,
  diff: Record<string, unknown>
): Prisma.AuditLogCreateInput {
  const actor = mcpAuditActor(ctx);
  return {
    actorType: actor.actorType,
    actorId: actor.actorId,
    action,
    entityType,
    entityId,
    diff: {
      ...diff,
      principalType: ctx.principalType ?? "API_KEY",
    } as Prisma.InputJsonValue,
  };
}

export async function audit(
  ctx: McpAuthContext,
  action: string,
  entityType: string,
  entityId: string,
  diff: Record<string, unknown>
) {
  const actor = mcpAuditActor(ctx);
  await prisma.auditLog.create({
    data: {
      ...auditLogCreateData(ctx, action, entityType, entityId, diff),
      // Same value the helper set. The auth-matrix forwarding scan reads
      // this call for `actorType: actor.actorType` and does not follow helpers.
      actorType: actor.actorType,
    },
  });
}

export function makeDef(
  name: string,
  description: string,
  inputSchema: McpInputSchema,
  behaviorSummary: string,
  tier: McpToolTier,
  write: boolean,
  requiredScopes?: readonly string[]
): McpToolDefinition {
  return {
    name,
    description,
    inputSchema,
    behaviorSummary,
    acl: aclForTool(tier, write, requiredScopes),
  };
}

/** Max registration rows returned in evaluate_saved_segment sample (PII bound). */

export const MAX_SEGMENT_SAMPLE = 50;

/** Clamp requested sample size to [0, MAX_SEGMENT_SAMPLE]; default = max. */

export function clampSegmentSampleSize(requested: unknown): number {
  if (requested === undefined || requested === null) return MAX_SEGMENT_SAMPLE;
  const n =
    typeof requested === "number"
      ? requested
      : typeof requested === "string"
        ? Number(requested)
        : NaN;
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(MAX_SEGMENT_SAMPLE, Math.floor(n));
}

// ═════════════════════════════════════════════════════════
//  READ TOOLS  (tier: read — available to every key)
// ═════════════════════════════════════════════════════════
