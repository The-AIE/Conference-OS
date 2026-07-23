/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveMcpAuth } from "@/lib/mcp-auth";
import { validateJsonRpc, handleMcpRequest } from "@/lib/mcp-server";
import type { McpAuthContext } from "@/lib/mcp-acl";

// In-memory rate limit tracking (per principal: API key id or Clerk user id)
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT = 60; // requests per minute
const RATE_WINDOW = 60_000; // 1 minute in ms

function checkRateLimit(keyId: string): { allowed: boolean; remaining: number; resetAt: number } {
  const now = Date.now();
  const entry = rateLimitMap.get(keyId);

  if (!entry || now > entry.resetAt) {
    const resetAt = now + RATE_WINDOW;
    rateLimitMap.set(keyId, { count: 1, resetAt });
    return { allowed: true, remaining: RATE_LIMIT - 1, resetAt };
  }

  entry.count++;
  if (entry.count > RATE_LIMIT) {
    return { allowed: false, remaining: 0, resetAt: entry.resetAt };
  }

  return { allowed: true, remaining: RATE_LIMIT - entry.count, resetAt: entry.resetAt };
}

export async function POST(req: NextRequest) {
  // Dual auth: API key (cos_…) or Clerk session/JWT with mcpAdmin (#59).
  const authResult = await resolveMcpAuth(req);
  if (authResult instanceof NextResponse) {
    return authResult;
  }

  const ctx: McpAuthContext = authResult;

  // Rate limit per principal
  const rl = checkRateLimit(ctx.keyId);
  const headers = {
    "X-RateLimit-Limit": String(RATE_LIMIT),
    "X-RateLimit-Remaining": String(rl.remaining),
    "X-RateLimit-Reset": new Date(rl.resetAt).toISOString(),
  };

  if (!rl.allowed) {
    return NextResponse.json(
      { jsonrpc: "2.0", id: 0, error: { code: -32000, message: "Rate limit exceeded" } },
      { status: 429, headers }
    );
  }

  // Parse body
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { jsonrpc: "2.0", id: 0, error: { code: -32700, message: "Parse error" } },
      { status: 400, headers }
    );
  }

  // Validate JSON-RPC
  const validated = validateJsonRpc(body);
  if ("error" in validated) {
    return NextResponse.json(validated.error, { status: 400, headers });
  }

  const response = await handleMcpRequest(validated, ctx);
  return NextResponse.json(response, { headers });
}

// GET returns basic info about the MCP endpoint
export async function GET() {
  return NextResponse.json({
    name: "Conference OS MCP Server",
    version: "2.1.0",
    description:
      "MCP endpoint for AI agent connectivity. JSON-RPC POST with dual auth: " +
      "API key Bearer (cos_…, scopes include mcp) or Clerk session/OAuth JWT " +
      "with publicMetadata.mcpAdmin=true (content-only event_admin tools). " +
      "Sensitive non-content tools are denylisted.",
    manifest: "/.well-known/mcp.json",
    auth: {
      apiKey: "Authorization: Bearer cos_<token> (ApiKey.mcpRole)",
      clerk:
        "Authorization: Bearer <clerk-jwt> or signed-in session; requires publicMetadata.mcpAdmin",
    },
  });
}
