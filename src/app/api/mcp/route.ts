/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveMcpAuth } from "@/lib/mcp-auth";
import { validateJsonRpc, handleMcpRequest, MCP_SERVER_VERSION } from "@/lib/mcp-server";
import type { McpAuthContext } from "@/lib/mcp-acl";
import {
  checkRateLimitPreset,
  RATE_LIMIT_PRESETS,
  rateLimitStatus,
} from "@/lib/rate-limit";
import { isNextControlFlowError, parseValue } from "@/lib/api-validation";
import { errorResponseFromUnknown } from "@/lib/errors";

/** Use the shared authenticated-machine preset so MCP limits follow the central policy. */
const MCP_RATE_PRESET = "authenticatedApi" as const;
const MCP_RATE_LIMIT = RATE_LIMIT_PRESETS[MCP_RATE_PRESET].limit;

export async function POST(req: NextRequest) {
  try {
    // Accept a cos_ API key or a Clerk session/JWT with the mcpAdmin grant.
    const authResult = await resolveMcpAuth(req);
    if (authResult instanceof NextResponse) {
      return authResult;
    }

    const ctx: McpAuthContext = authResult;

    // Share the durable per-principal limit across serverless instances. Fail open on store errors
    // because authentication has already established a revocable principal, avoiding a total MCP outage
    // when the limiter fails.
    const rl = await checkRateLimitPreset(
      "mcp:principal",
      ctx.keyId,
      MCP_RATE_PRESET
    );
    const headers = {
      "X-RateLimit-Limit": String(MCP_RATE_LIMIT),
      "X-RateLimit-Remaining": String(rl.remaining),
      "X-RateLimit-Reset": new Date(rl.resetAt).toISOString(),
    };

    if (!rl.allowed) {
      // Distinguish backend failure from client overuse so agents receive a server fault during an outage
      // instead of repeatedly backing off on misleading 429 responses.
      const limiterDown = rl.backendError === true;
      return NextResponse.json(
        {
          jsonrpc: "2.0",
          id: 0,
          error: limiterDown
            ? { code: -32001, message: "Rate limiter unavailable" }
            : { code: -32000, message: "Rate limit exceeded" },
        },
        {
          status: rateLimitStatus(rl),
          headers: { ...headers, "Retry-After": String(rl.retryAfterSec || 60) },
        }
      );
    }

    // JSON-RPC owns the payload shape. Keep the -32700 envelope (and rate-limit
    // headers) for invalid JSON — parseBody's ERR_API_003 would break clients.
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { jsonrpc: "2.0", id: 0, error: { code: -32700, message: "Parse error" } },
        { status: 400, headers }
      );
    }

    const parsed = parseValue(z.unknown(), body);
    if (parsed instanceof Response) return parsed;

    // Validate JSON-RPC
    const validated = validateJsonRpc(parsed);
    if ("error" in validated) {
      return NextResponse.json(validated.error, { status: 400, headers });
    }
    if ("notification" in validated) {
      // Notifications such as notifications/initialized take no response.
      return new NextResponse(null, { status: 202, headers });
    }

    const response = await handleMcpRequest(validated, ctx);
    return NextResponse.json(response, { headers });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

// GET returns basic info about the MCP endpoint. A client asking for a
// server-sent event stream gets 405: this server doesn't push messages, and
// the Streamable HTTP transport requires 405 rather than a non-stream body.
export async function GET(req?: NextRequest) {
  try {
    if (req?.headers.get("accept")?.includes("text/event-stream")) {
      return new NextResponse(null, { status: 405, headers: { Allow: "POST" } });
    }
    return NextResponse.json({
      name: "Conference OS MCP Server",
      version: MCP_SERVER_VERSION,
      description:
        "MCP endpoint for AI agent connectivity. JSON-RPC POST with dual auth: " +
        "API key Bearer (cos_…, scopes include mcp) or Clerk session/OAuth JWT " +
        "with publicMetadata.mcpAdmin=true (content-only event_admin tools). " +
        "Sensitive non-content tools are denylisted. " +
        "OAuth discovery (#1190): /.well-known/oauth-protected-resource and " +
        "/.well-known/oauth-authorization-server for one-click MCP connectors.",
      manifest: "/.well-known/mcp.json",
      auth: {
        apiKey: "Authorization: Bearer cos_<token> (ApiKey.mcpRole)",
        clerk:
          "Authorization: Bearer <clerk-jwt> or signed-in session; requires publicMetadata.mcpAdmin",
        oauthDiscovery: {
          protectedResource: "/.well-known/oauth-protected-resource",
          authorizationServer: "/.well-known/oauth-authorization-server",
        },
      },
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
