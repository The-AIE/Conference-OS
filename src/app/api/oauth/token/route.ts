/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { exchangeAuthorizationCode } from "@/lib/mcp-oauth";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import {
  isNextControlFlowError,
  parseBody,
  parseValue,
} from "@/lib/api-validation";
import { errorResponseFromUnknown } from "@/lib/errors";

const tokenBodySchema = z.preprocess(
  (value) =>
    value && typeof value === "object" && !Array.isArray(value) ? value : {},
  z.object({}).passthrough()
);

/**
 * OAuth 2.1 token endpoint (#1190).
 * Exchanges an authorization code + PKCE verifier for a short-lived cos_
 * API key that `/api/mcp` already accepts.
 */
export async function POST(req: NextRequest) {
  try {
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
        const raw: Record<string, unknown> = {};
        for (const [k, v] of form.entries()) {
          if (typeof v === "string") raw[k] = v;
        }
        const parsedForm = parseValue(tokenBodySchema, raw);
        if (parsedForm instanceof Response) return parsedForm;
        body = parsedForm;
      } else {
        const parsed = await parseBody(tokenBodySchema, req);
        if (parsed instanceof Response) {
          return NextResponse.json(
            {
              error: "invalid_request",
              error_description: "Could not parse token request body",
            },
            { status: 400 }
          );
        }
        body = parsed;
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
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
      },
    });
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}
