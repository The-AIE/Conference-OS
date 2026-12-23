/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomBytes } from "crypto";
import bcrypt from "bcryptjs";
import type { ActorType } from "@prisma/client";
import { prisma } from "./db";
import { API_SCOPES } from "./api-auth";
import { isMcpRole, DEFAULT_SCOPES_FOR_ROLE, MCP_OAUTH_KEY_NAME_PREFIX } from "./mcp-acl";

/**
 * Single source of truth for API-key lifecycle (mint / list / revoke). Shared
 * by the REST admin route (if present), organizer UI server actions, and the
 * MCP `create_api_key` tool so all surfaces behave identically.
 */

export interface MintApiKeyInput {
  name: string;
  mcpRole: string;
  eventId?: string | null;
  scopes?: string[];
  expiresInDays?: number | null;
  /** Audit trail: who created it (Clerk user id, or the minting key's id). */
  createdBy: string;
  actorType?: ActorType;
}

export type MintApiKeyResult =
  | {
      ok: true;
      key: {
        id: string;
        name: string;
        keyPrefix: string;
        mcpRole: string | null;
        eventId: string | null;
        scopes: string[];
        expiresAt: Date | null;
        createdAt: Date;
      };
      /** Plaintext token — shown exactly once, never stored. */
      token: string;
    }
  | { ok: false; error: string };

export async function mintApiKey(input: MintApiKeyInput): Promise<MintApiKeyResult> {
  const name = (input.name ?? "").trim();
  if (!name) return { ok: false, error: "name is required" };
  // Reserve the connector sign-in name prefix because it triggers per-call access checks and
  // revocation controls on the MCP access page.
  if (name.startsWith(MCP_OAUTH_KEY_NAME_PREFIX.trim())) {
    return { ok: false, error: `name must not start with "${MCP_OAUTH_KEY_NAME_PREFIX.trim()}"` };
  }
  if (!isMcpRole(input.mcpRole)) {
    return { ok: false, error: "mcpRole must be one of: speaker_admin, event_admin, cos_admin" };
  }
  const role = input.mcpRole;
  const eventId = input.eventId || null;

  // Speaker/event keys are event-scoped; cos_admin keys must be system-wide.
  if (role === "cos_admin" && eventId) {
    return { ok: false, error: "cos_admin keys must be system-wide (no eventId)" };
  }
  if (role !== "cos_admin" && !eventId) {
    return { ok: false, error: `${role} keys must be scoped to an event` };
  }
  if (eventId) {
    const ev = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true } });
    if (!ev) return { ok: false, error: "Selected event does not exist" };
  }

  const scopes = input.scopes && input.scopes.length ? input.scopes : DEFAULT_SCOPES_FOR_ROLE[role];
  if (scopes.some(scope => !(API_SCOPES as readonly string[]).includes(scope))) {
    return { ok: false, error: "scopes must contain only supported API scopes" };
  }
  const expiresAt = input.expiresInDays
    ? new Date(Date.now() + input.expiresInDays * 86_400_000)
    : null;

  const token = `cos_${randomBytes(24).toString("hex")}`;
  const keyHash = await bcrypt.hash(token, 10);
  const keyPrefix = token.slice(0, 12);

  const key = await prisma.apiKey.create({
    data: {
      name,
      keyHash,
      keyPrefix,
      scopes,
      mcpRole: role,
      eventId,
      expiresAt,
      createdBy: input.createdBy,
    },
    select: {
      id: true,
      name: true,
      keyPrefix: true,
      mcpRole: true,
      eventId: true,
      scopes: true,
      expiresAt: true,
      createdAt: true,
    },
  });

  await prisma.auditLog.create({
    data: {
      actorType: input.actorType ?? "HUMAN",
      actorId: input.createdBy,
      action: "CREATE_API_KEY",
      entityType: "api_key",
      entityId: key.id,
      diff: { name, role, eventId },
    },
  });

  return { ok: true, key, token };
}

export interface ApiKeySummary {
  id: string;
  name: string;
  keyPrefix: string;
  mcpRole: string | null;
  eventId: string | null;
  scopes: string[];
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  isActive: boolean;
  createdAt: Date;
}

export async function listApiKeys(): Promise<ApiKeySummary[]> {
  return prisma.apiKey.findMany({
    select: {
      id: true,
      name: true,
      keyPrefix: true,
      mcpRole: true,
      eventId: true,
      scopes: true,
      lastUsedAt: true,
      expiresAt: true,
      isActive: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });
}

/** Soft-revoke: flips isActive off so the key can never authenticate again. */
export async function revokeApiKey(
  id: string,
  actor: { actorType?: ActorType; actorId: string }
): Promise<{ ok: boolean; error?: string }> {
  const existing = await prisma.apiKey.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return { ok: false, error: "API key not found" };

  await prisma.apiKey.update({ where: { id }, data: { isActive: false } });
  await prisma.auditLog.create({
    data: {
      actorType: actor.actorType ?? "HUMAN",
      actorId: actor.actorId,
      action: "REVOKE_API_KEY",
      entityType: "api_key",
      entityId: id,
      diff: { revoked: true },
    },
  });
  return { ok: true };
}
