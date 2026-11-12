/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The MCP sign-ins this install has issued, for the MCP access admin page. A
 * sign-in is an ordinary ApiKey row that the OAuth token endpoint minted (see
 * mintMcpOAuthAccessToken); nothing new is stored. Revoking one (#24) sets
 * isActive=false, which validateApiKey refuses on the very next call.
 */

import type { ActorType } from "@prisma/client";
import { prisma } from "./db";
import { lookupAccessAccountsByIds } from "./mcp-admin-users";

import { MCP_OAUTH_KEY_NAME_PREFIX } from "./mcp-acl";

/** Name prefix mintMcpOAuthAccessToken gives every OAuth-issued key. */
export { MCP_OAUTH_KEY_NAME_PREFIX };

/** Most recent sign-ins shown; older rows are not interesting to an organizer. */
export const MCP_OAUTH_CONNECTION_LIMIT = 25;

/**
 * Every still-valid sign-in is listed (up to this cap) so an admin can revoke
 * it, even when it is older than the recent window above. Sign-ins last up to
 * a year (#24), so this is the list that matters.
 */
export const MCP_OAUTH_ACTIVE_CONNECTION_LIMIT = 200;

/** A valid sign-in with no use for this long is flagged as unused (#24). */
export const MCP_OAUTH_UNUSED_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

export type McpOAuthConnectionStatus = "active" | "expired" | "revoked";

export type McpOAuthConnection = {
  id: string;
  clientId: string;
  person: string;
  /** Clerk user id of the person who signed in. */
  personId: string;
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  status: McpOAuthConnectionStatus;
  /** Milliseconds until expiry at read time; null when the key never expires. */
  timeLeftMs: number | null;
  /** Active, but not used (or created) within MCP_OAUTH_UNUSED_AFTER_MS. */
  unused: boolean;
};

type ConnectionRow = {
  isActive: boolean;
  expiresAt: Date | null;
};

export function connectionStatus(
  row: ConnectionRow,
  now: number
): McpOAuthConnectionStatus {
  if (!row.isActive) return "revoked";
  if (row.expiresAt && row.expiresAt.getTime() <= now) return "expired";
  return "active";
}

/** Whether an active sign-in has gone unused long enough to flag. */
export function isUnusedConnection(
  row: { lastUsedAt: Date | null; createdAt: Date },
  now: number
): boolean {
  const last = (row.lastUsedAt ?? row.createdAt).getTime();
  return now - last >= MCP_OAUTH_UNUSED_AFTER_MS;
}

const CONNECTION_SELECT = {
  id: true,
  name: true,
  createdBy: true,
  createdAt: true,
  expiresAt: true,
  lastUsedAt: true,
  isActive: true,
} as const;

export async function listMcpOAuthConnections(
  now: number = Date.now()
): Promise<McpOAuthConnection[]> {
  const prefix = { startsWith: MCP_OAUTH_KEY_NAME_PREFIX };
  const [active, recent] = await Promise.all([
    prisma.apiKey.findMany({
      where: {
        name: prefix,
        isActive: true,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date(now) } }],
      },
      orderBy: { createdAt: "desc" },
      take: MCP_OAUTH_ACTIVE_CONNECTION_LIMIT,
      select: CONNECTION_SELECT,
    }),
    prisma.apiKey.findMany({
      where: { name: prefix },
      orderBy: { createdAt: "desc" },
      take: MCP_OAUTH_CONNECTION_LIMIT,
      select: CONNECTION_SELECT,
    }),
  ]);

  const byId = new Map<string, (typeof active)[number]>();
  for (const r of [...active, ...recent]) byId.set(r.id, r);
  const rows = [...byId.values()].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime()
  );

  // Names are best-effort: the sign-in list must still render if Clerk is down.
  const people = new Map<string, string>();
  try {
    const accounts = await lookupAccessAccountsByIds(
      rows.map((r) => r.createdBy)
    );
    for (const a of accounts) {
      const name = [a.firstName, a.lastName].filter(Boolean).join(" ").trim();
      people.set(a.id, name || a.email || a.id);
    }
  } catch {
    // fall through to raw ids
  }

  return rows.map((r) => ({
    id: r.id,
    clientId: r.name.slice(MCP_OAUTH_KEY_NAME_PREFIX.length),
    person: people.get(r.createdBy) ?? r.createdBy,
    personId: r.createdBy,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    lastUsedAt: r.lastUsedAt,
    status: connectionStatus(r, now),
    timeLeftMs: r.expiresAt ? r.expiresAt.getTime() - now : null,
    unused:
      connectionStatus(r, now) === "active" && isUnusedConnection(r, now),
  }));
}

type RevokeTx = Pick<typeof prisma, "apiKey" | "auditLog">;

function auditRevoke(
  tx: RevokeTx,
  actorId: string,
  action: string,
  entityType: string,
  entityId: string,
  diff: Record<string, string | number>
) {
  return tx.auditLog.create({
    data: {
      actorType: "HUMAN" satisfies ActorType,
      actorId,
      action,
      entityType,
      entityId,
      diff: { ...diff, source: "mcp_oauth" },
    },
  });
}

/**
 * Revoke one connector sign-in. Only keys the OAuth endpoint minted match, so
 * this cannot be pointed at an ordinary machine API key. The revocation and
 * its audit row commit together. Returns whether a still-active sign-in was
 * revoked.
 */
export async function revokeMcpOAuthConnection(
  id: string,
  actorId: string
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.apiKey.updateMany({
      where: { id, isActive: true, name: { startsWith: MCP_OAUTH_KEY_NAME_PREFIX } },
      data: { isActive: false },
    });
    if (count > 0) await auditRevoke(tx, actorId, "REVOKE_API_KEY", "api_key", id, {});
    return count > 0;
  });
}

/**
 * Sign one person out of MCP everywhere: revoke every active connector
 * sign-in they hold. Machine API keys they created are left alone. The
 * revocation and its audit row commit together. Returns how many sign-ins
 * were revoked.
 */
export async function revokeMcpOAuthConnectionsForPerson(
  clerkUserId: string,
  actorId: string
): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.apiKey.updateMany({
      where: {
        createdBy: clerkUserId,
        isActive: true,
        name: { startsWith: MCP_OAUTH_KEY_NAME_PREFIX },
      },
      data: { isActive: false },
    });
    if (count > 0) {
      await auditRevoke(tx, actorId, "MCP_SIGN_OUT_EVERYWHERE", "clerk_user", clerkUserId, {
        revoked: count,
      });
    }
    return count;
  });
}
