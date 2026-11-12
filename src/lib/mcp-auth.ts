/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Dual auth for POST /api/mcp (issue #59 / B17):
 *   1. API key Bearer (cos_…) — machine/automation; role from ApiKey.mcpRole
 *   2. Clerk session cookie or Clerk JWT Bearer — human; requires
 *      publicMetadata.mcpAdmin === true; role capped at event_admin
 *
 * Keep both paths. Humans get accountability in AuditLog; keys stay for CI.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { validateApiKey } from "./api-auth";
import { isClerkConfigured } from "./auth";
import {
  CLERK_MCP_ADMIN_ROLE,
  clerkMcpAdminScopes,
  MCP_OAUTH_KEY_NAME_PREFIX,
  MCP_SCOPE_HOMEPAGE_WRITE,
  type McpAuthContext,
} from "./mcp-acl";
import {
  asPublicMetadata,
  isMcpAdminEnabled,
} from "./mcp-admin-metadata";
import {
  buildMcpWwwAuthenticate,
  resolveMcpOAuthOrigin,
} from "./mcp-oauth-metadata";

const API_KEY_PREFIX = "cos_";

/** Why a connector sign-in was refused on a call (#24). */
const CONNECTOR_DENIED = {
  mcp_off:
    "MCP access for this account was turned off. Ask a site admin to turn it back on, then sign in again.",
  not_found: "The account behind this sign-in no longer exists. Sign in again.",
  lookup_failed: "Couldn't confirm MCP access right now. Try again in a minute.",
} as const;

function jsonRpcAuthError(
  status: number,
  message: string,
  requestUrl?: string
): NextResponse {
  const headers: Record<string, string> = {};
  // RFC 9728: point MCP clients at protected-resource metadata on 401.
  if (status === 401) {
    try {
      headers["WWW-Authenticate"] = buildMcpWwwAuthenticate(
        resolveMcpOAuthOrigin(requestUrl)
      );
    } catch {
      // Never fail auth error construction on metadata helpers.
    }
  }
  return NextResponse.json(
    {
      jsonrpc: "2.0",
      id: 0,
      error: { code: status === 401 ? -32001 : -32003, message },
    },
    { status, headers }
  );
}

function bearerToken(req: NextRequest): string | null {
  const authHeader = req.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

function looksLikeApiKey(token: string): boolean {
  return token.startsWith(API_KEY_PREFIX);
}

/**
 * Resolve MCP auth from API key or Clerk (session / OAuth JWT).
 * Returns McpAuthContext or a NextResponse error to return immediately.
 */
export async function resolveMcpAuth(
  req: NextRequest
): Promise<McpAuthContext | NextResponse> {
  const token = bearerToken(req);
  const requestUrl = req.url;

  // Prefer explicit ConferenceOS API keys (always cos_ prefix).
  if (token && looksLikeApiKey(token)) {
    const result = await validateApiKey(req, "mcp");
    if (result instanceof NextResponse) {
      // Normalize to JSON-RPC shape for MCP clients.
      const body = await result.json().catch(() => null);
      const message =
        (body && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error
          : null) || "Invalid API key";
      return jsonRpcAuthError(result.status, message, requestUrl);
    }

    // #24: a connector sign-in re-checks its person's current access on every
    // call (cached briefly), so losing MCP access or the site admin role takes
    // effect within a minute rather than at token expiry. Fails closed.
    let scopes = result.scopes;
    if (result.name?.startsWith(MCP_OAUTH_KEY_NAME_PREFIX)) {
      if (!result.createdBy) {
        return jsonRpcAuthError(403, CONNECTOR_DENIED.not_found, requestUrl);
      }
      const { checkMcpConnectorAccess } = await import("./mcp-connector-access");
      const access = await checkMcpConnectorAccess(result.createdBy);
      if (!access.ok) {
        return jsonRpcAuthError(
          access.reason === "lookup_failed" ? 503 : 403,
          CONNECTOR_DENIED[access.reason],
          requestUrl
        );
      }
      if (!access.siteAdmin) {
        scopes = scopes.filter((scope) => scope !== MCP_SCOPE_HOMEPAGE_WRITE);
      }
    }

    return {
      keyId: result.keyId,
      eventId: result.eventId,
      scopes,
      role: result.mcpRole,
      principalType: "API_KEY",
      clerkUserId: null,
    };
  }

  // Clerk path: Bearer JWT (OAuth / getToken) or session cookie.
  if (!isClerkConfigured) {
    if (token) {
      return jsonRpcAuthError(
        401,
        "Clerk is not configured; use an API key with the mcp scope.",
        requestUrl
      );
    }
    return jsonRpcAuthError(
      401,
      "Missing Authorization Bearer token (API key or Clerk JWT).",
      requestUrl
    );
  }

  const clerkCtx = await resolveClerkMcpPrincipal(req);
  if (clerkCtx instanceof NextResponse) return clerkCtx;
  if (clerkCtx) return clerkCtx;

  if (token) {
    // Non-cos_ Bearer that failed Clerk verification.
    return jsonRpcAuthError(
      401,
      "Invalid Bearer token. Use a ConferenceOS API key (cos_…) or a Clerk session/OAuth JWT with mcpAdmin enabled.",
      requestUrl
    );
  }

  return jsonRpcAuthError(
    401,
    "Unauthorized. Authenticate with Authorization: Bearer <api-key|clerk-jwt> or a signed-in Clerk session with publicMetadata.mcpAdmin=true.",
    requestUrl
  );
}

/**
 * Authenticate as a Clerk human for MCP. Requires publicMetadata.mcpAdmin.
 */
async function resolveClerkMcpPrincipal(
  req: NextRequest
): Promise<McpAuthContext | NextResponse | null> {
  try {
    const { createClerkClient } = await import("@clerk/backend");
    const secretKey = process.env.CLERK_SECRET_KEY!;
    const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY!;
    const clerk = createClerkClient({ secretKey });

    const requestState = await clerk.authenticateRequest(req, {
      secretKey,
      publishableKey,
    });

    if (!requestState.isSignedIn) {
      // Fall back to auth() for same-origin cookie sessions if authenticateRequest
      // did not accept the request (edge cases / older tokens).
      return resolveClerkViaAuthHelper();
    }

    const authObj = requestState.toAuth();
    const userId = authObj.userId;
    if (!userId) return null;

    return buildClerkMcpContext(clerk, userId);
  } catch {
    return resolveClerkViaAuthHelper();
  }
}

async function resolveClerkViaAuthHelper(): Promise<
  McpAuthContext | NextResponse | null
> {
  try {
    const { auth, currentUser } = await import("@clerk/nextjs/server");
    const { userId } = await auth();
    if (!userId) return null;
    const user = await currentUser();
    if (!user || user.id !== userId) return null;
    const meta = asPublicMetadata(user.publicMetadata);
    if (!isMcpAdminEnabled(meta)) {
      return jsonRpcAuthError(
        403,
        "MCP admin is disabled for this account. An organizer must set publicMetadata.mcpAdmin=true."
      );
    }
    return {
      keyId: userId,
      eventId: null,
      // Clerk MCP admins (publicMetadata.mcpAdmin=true) deliberately hold
      // event_admin plus expenses:write and legal:write, and homepage:write
      // when their site role is admin (#21). API keys still must mint those
      // scopes explicitly — not granted via DEFAULT_SCOPES_FOR_ROLE.
      scopes: clerkMcpAdminScopes(meta.role),
      role: CLERK_MCP_ADMIN_ROLE,
      principalType: "CLERK",
      clerkUserId: userId,
    };
  } catch {
    return null;
  }
}

async function buildClerkMcpContext(
  clerk: {
    users: {
      getUser: (id: string) => Promise<{ publicMetadata: unknown }>;
    };
  },
  userId: string
): Promise<McpAuthContext | NextResponse> {
  let meta: ReturnType<typeof asPublicMetadata> = {};
  try {
    const user = await clerk.users.getUser(userId);
    meta = asPublicMetadata(user.publicMetadata);
  } catch {
    return jsonRpcAuthError(401, "Could not load Clerk user for MCP auth.");
  }

  if (!isMcpAdminEnabled(meta)) {
    return jsonRpcAuthError(
      403,
      "MCP admin is disabled for this account. An organizer must set publicMetadata.mcpAdmin=true."
    );
  }

  return {
    keyId: userId,
    eventId: null,
    // Clerk MCP admins (publicMetadata.mcpAdmin=true) deliberately hold
    // event_admin plus expenses:write and legal:write, and homepage:write
    // when their site role is admin (#21). API keys still must mint those
    // scopes explicitly — not granted via DEFAULT_SCOPES_FOR_ROLE.
    scopes: clerkMcpAdminScopes(meta.role),
    role: CLERK_MCP_ADMIN_ROLE,
    principalType: "CLERK",
    clerkUserId: userId,
  };
}
