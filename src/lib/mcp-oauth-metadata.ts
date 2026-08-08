/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure MCP OAuth discovery metadata builders (#1190).
 *
 * Kept free of Prisma / server-only so resource-server auth (mcp-auth)
 * can attach WWW-Authenticate challenges without loading the DB client.
 */

import { resolvePublicAppOrigin } from "./public-app-url";

export const MCP_OAUTH_PATHS = {
  authorize: "/api/oauth/authorize",
  token: "/api/oauth/token",
  register: "/api/oauth/register",
  mcp: "/api/mcp",
  protectedResource: "/.well-known/oauth-protected-resource",
  authorizationServer: "/.well-known/oauth-authorization-server",
} as const;

export type McpOAuthPaths = typeof MCP_OAUTH_PATHS;

export function mcpOAuthPaths(): McpOAuthPaths {
  return MCP_OAUTH_PATHS;
}

/** Resolve the install origin for discovery documents (request host preferred). */
export function resolveMcpOAuthOrigin(
  requestUrl?: string | URL | null
): string {
  if (requestUrl) {
    try {
      const u =
        typeof requestUrl === "string"
          ? new URL(requestUrl)
          : new URL(requestUrl.toString());
      if (u.protocol === "http:" || u.protocol === "https:") {
        return u.origin;
      }
    } catch {
      // fall through
    }
  }
  return resolvePublicAppOrigin();
}

export function buildProtectedResourceMetadata(origin: string) {
  const resource = `${origin}${MCP_OAUTH_PATHS.mcp}`;
  return {
    resource,
    authorization_servers: [origin],
    scopes_supported: ["mcp"],
    bearer_methods_supported: ["header"],
    resource_documentation: `${origin}/organizer/admin/mcp-access`,
  };
}

export function buildAuthorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}${MCP_OAUTH_PATHS.authorize}`,
    token_endpoint: `${origin}${MCP_OAUTH_PATHS.token}`,
    registration_endpoint: `${origin}${MCP_OAUTH_PATHS.register}`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["mcp"],
    service_documentation: `${origin}/organizer/admin/mcp-access`,
  };
}

/** WWW-Authenticate challenge pointing clients at protected-resource metadata. */
export function buildMcpWwwAuthenticate(origin: string): string {
  const metadataUrl = `${origin}${MCP_OAUTH_PATHS.protectedResource}`;
  return `Bearer FAKESECRET_g3h4i5j6k7l8m9n0o1p2="${metadataUrl}", scope="mcp"`;
}
