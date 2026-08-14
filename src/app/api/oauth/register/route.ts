/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { registerMcpOAuthClient } from "@/lib/mcp-oauth";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { isNextControlFlowError, parseBody } from "@/lib/api-validation";
import { errorResponseFromUnknown } from "@/lib/errors";

const registerBodySchema = z.preprocess(
  (value) =>
    value && typeof value === "object" && !Array.isArray(value) ? value : null,
  z
    .object({})
    .passthrough()
    .nullable()
    .refine((value) => value !== null, {
      message: "Request body must be a JSON object",
    })
);

/**
 * RFC 7591 Dynamic Client Registration for MCP OAuth (#1190).
 * Issues a public client_id (no secret); PKCE is required at authorize time.
 */
export async function POST(req: NextRequest) {
  try {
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

    const parsed = await parseBody(registerBodySchema, req);
    if (parsed instanceof Response) {
      // Keep RFC 7591 error tokens; parseBody already used for JSON/object checks.
      let message = "Request body must be JSON";
      try {
        const body = await parsed.clone().json();
        if (body && typeof body === "object" && "error" in body) {
          const errMsg = (body as { error?: unknown }).error;
          if (errMsg === "Invalid JSON body" || errMsg === "Invalid JSON in request body") {
            message = "Request body must be JSON";
          } else if (typeof errMsg === "string" && errMsg.length > 0) {
            message = errMsg;
          }
        }
      } catch {
        // fall through with default
      }
      return NextResponse.json(
        {
          error: "invalid_client_metadata",
          error_description: message,
        },
        { status: 400 }
      );
    }

    const result = await registerMcpOAuthClient(parsed);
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
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

export async function OPTIONS() {
  try {
    return new NextResponse(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      },
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
