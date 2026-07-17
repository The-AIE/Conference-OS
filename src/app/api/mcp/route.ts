import { NextRequest, NextResponse } from "next/server";
import { validateApiKey } from "@/lib/api-auth";
import { validateJsonRpc, handleMcpRequest } from "@/lib/mcp-server";

// In-memory rate limit tracking (per API key prefix)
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
  // Authenticate
  const authResult = await validateApiKey(req, "mcp");
  if ("error" in authResult) {
    return NextResponse.json(
      { jsonrpc: "2.0", id: 0, error: { code: -32000, message: authResult.error } },
      { status: authResult.status }
    );
  }

  // Rate limit
  const rl = checkRateLimit(authResult.key.id);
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

  // Handle the request
  const response = await handleMcpRequest(validated, authResult.eventId);
  return NextResponse.json(response, { headers });
}

// GET returns basic info about the MCP endpoint
export async function GET() {
  return NextResponse.json({
    name: "Conference OS MCP Server",
    version: "1.0.0",
    description: "MCP endpoint for AI agent connectivity. Send JSON-RPC POST requests with a Bearer token.",
    manifest: "/.well-known/mcp.json",
  });
}
