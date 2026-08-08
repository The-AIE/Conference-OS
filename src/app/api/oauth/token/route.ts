/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { NextRequest, NextResponse } from "next/server";
import { exchangeAuthorizationCode } from "@/lib/mcp-oauth";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";

/**
 * OAuth 2.1 token endpoint (#1190).
 * Exchanges an authorization code + PKCE verifier for a short-lived cos_
 * API key that `/api/mcp` already accepts.
 */
export async function POST(req: NextRequest) {
  const ip = clientIpFromRequest(req);
  const rl = await checkRateLimit({
    bucket: "mcp-oauth:token",
    key: ip,
    limit: 30,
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

  const contentType = req.headers.get("content-type") ?? "";
  let body: Record<string, unknown> = {};

  try {
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const form = await req.formData();
      for (const [k, v] of form.entries()) {
        if (typeof v === "string") body[k] = v;
      }
    } else {
      const json = await req.json();
      if (json && typeof json === "object" && !Array.isArray(json)) {
        body = json as Record<string, unknown>;
      }
    }
  } catch {
    return NextResponse.json(
      {
        error: "invalid_request",
        error_description: "Could not parse token request body",
      },
      { status: 400 }
    );
  }

  const result = await exchangeAuthorizationCode(body);
  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.error,
        error_description: result.error_description,
      },
      {
        status: result.status,
        headers: {
          "Cache-Control": "no-store",
          Pragma: "no-cache",
        },
      }
    );
  }

  return NextResponse.json(
    {
      access_token: result.access_token,
      token_type: result.token_type,
      expires_in: result.expires_in,
      scope: result.scope,
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        Pragma: "no-cache",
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
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    },
  });
}
