/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest} from "next/server";
import { NextResponse } from "next/server";
import {
  buildProtectedResourceMetadata,
  resolveMcpOAuthOrigin,
} from "@/lib/mcp-oauth";

/**
 * Path-inserted Protected Resource Metadata for `/api/mcp` (#1190).
 * MCP clients probe `/.well-known/oauth-protected-resource/api/mcp` first
 * when the resource is not at the origin root (RFC 9728 path insertion).
 */
export async function GET(req: NextRequest) {
  const origin = resolveMcpOAuthOrigin(req.url);
  const body = buildProtectedResourceMetadata(origin);
  return NextResponse.json(body, {
    headers: {
      "Cache-Control": "public, max-age=60",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}
