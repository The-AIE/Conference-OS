/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Read-only view of the MCP sign-ins this install has issued, for the MCP
 * access admin page. A sign-in is an ordinary ApiKey row that the OAuth token
 * endpoint minted (see mintMcpOAuthAccessToken); nothing new is stored.
 */

import { prisma } from "./db";
import { lookupAccessAccountsByIds } from "./mcp-admin-users";

/** Name prefix mintMcpOAuthAccessToken gives every OAuth-issued key. */
export const MCP_OAUTH_KEY_NAME_PREFIX = "MCP OAuth · ";

/** Most recent sign-ins shown; older rows are not interesting to an organizer. */
export const MCP_OAUTH_CONNECTION_LIMIT = 25;

export type McpOAuthConnectionStatus = "active" | "expired" | "revoked";

export type McpOAuthConnection = {
  id: string;
  clientId: string;
  person: string;
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  status: McpOAuthConnectionStatus;
  /** Milliseconds until expiry at read time; null when the key never expires. */
  timeLeftMs: number | null;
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

export async function listMcpOAuthConnections(
  now: number = Date.now()
): Promise<McpOAuthConnection[]> {
  const rows = await prisma.apiKey.findMany({
    where: { name: { startsWith: MCP_OAUTH_KEY_NAME_PREFIX } },
    orderBy: { createdAt: "desc" },
    take: MCP_OAUTH_CONNECTION_LIMIT,
    select: {
      id: true,
      name: true,
      createdBy: true,
      createdAt: true,
      expiresAt: true,
      lastUsedAt: true,
      isActive: true,
    },
  });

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
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
    lastUsedAt: r.lastUsedAt,
    status: connectionStatus(r, now),
    timeLeftMs: r.expiresAt ? r.expiresAt.getTime() - now : null,
  }));
}
