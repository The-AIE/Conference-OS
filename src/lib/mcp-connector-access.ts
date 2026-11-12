/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #24: per-call access check for MCP connector sign-ins.
 *
 * A connector (Claude or ChatGPT app) signs in once and gets an access token
 * that can last up to a year. The token's scopes are fixed when it is minted,
 * so on every call we re-read the person's current Clerk access: MCP access
 * still on, and whether they are still a site admin (which decides
 * homepage:write, #21). Losing either takes effect on the next call after the
 * cache below expires, not at token expiry.
 *
 * The cache is per server instance and short on purpose: about a minute
 * keeps "immediate" honest while sparing Clerk a lookup on every call from a
 * busy agent. A failed lookup is never cached and always denies (fail closed).
 */

import { SITE_ADMIN_ROLE } from "./access-directory";
import { getAccessAccount } from "./mcp-admin-users";

/** How long one person's access result is reused on this instance. */
export const MCP_CONNECTOR_ACCESS_CACHE_MS = 60_000;

/** Bound memory on a long-lived instance; clearing only costs a lookup. */
const MAX_CACHED_PEOPLE = 1000;

export type McpConnectorAccess =
  | { ok: true; siteAdmin: boolean }
  | { ok: false; reason: "mcp_off" | "not_found" | "lookup_failed" };

const cache = new Map<string, { checkedAt: number; access: McpConnectorAccess }>();

export async function checkMcpConnectorAccess(
  clerkUserId: string,
  now: number = Date.now()
): Promise<McpConnectorAccess> {
  const hit = cache.get(clerkUserId);
  if (hit && now - hit.checkedAt < MCP_CONNECTOR_ACCESS_CACHE_MS) return hit.access;

  let access: McpConnectorAccess;
  try {
    const account = await getAccessAccount(clerkUserId);
    if (!account) access = { ok: false, reason: "not_found" };
    else if (!account.mcpAdmin) access = { ok: false, reason: "mcp_off" };
    else access = { ok: true, siteAdmin: account.role === SITE_ADMIN_ROLE };
  } catch {
    // Fail closed, and do not cache: the next call retries the lookup.
    return { ok: false, reason: "lookup_failed" };
  }

  if (cache.size >= MAX_CACHED_PEOPLE) cache.clear();
  cache.set(clerkUserId, { checkedAt: now, access });
  return access;
}

/**
 * Drop cached results so a change made on this instance (Users & roles)
 * applies on the next call. Other instances catch up within the cache window.
 */
export function forgetMcpConnectorAccess(clerkUserId?: string): void {
  if (clerkUserId) cache.delete(clerkUserId);
  else cache.clear();
}
