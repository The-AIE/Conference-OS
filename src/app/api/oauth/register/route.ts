/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest, NextResponse } from "next/server";
import { registerMcpOAuthClient } from "@/lib/mcp-oauth";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";

/**
 * RFC 7591 Dynamic Client Registration for MCP OAuth (#1190).
 * Issues a public client_id (no secret); PKCE is required at authorize time.
 */
export async function POST(req: NextRequest) {
  const ip = clientIpFromRequest(req);
  const rl = await checkRateLimit({
    bucket: "mcp-oauth:register",
    key: ip,
    limit: 20,
    windowMs: 60_000,
    failOpenOnBackendError: false,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      {
        error: "temporarily_unavailable",
        error_description: "Rate limit exceeded",
      },
      { status: 429 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      {
        error: "invalid_client_metadata",
        error_description: "Request body must be JSON",
      },
      { status: 400 }
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json(
      {
        error: "invalid_client_metadata",
        error_description: "Request body must be a JSON object",
      },
      { status: 400 }
    );
  }

  const result = await registerMcpOAuthClient(
    body as Record<string, unknown>
  );
  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.error,
        error_description: result.error_description,
      },
      { status: result.status }
    );
  }

  return NextResponse.json(
    {
      client_id: result.client_id,
      client_name: result.client_name,
      redirect_uris: result.redirect_uris,
      grant_types: result.grant_types,
      response_types: result.response_types,
      token_endpoint_auth_method: result.token_endpoint_auth_method,
      client_id_issued_at: result.client_id_issued_at,
    },
    {
      status: 201,
      headers: {
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
      },
    }
  );
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}
