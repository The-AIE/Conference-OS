/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest} from "next/server";
import { NextResponse } from "next/server";
import {
  buildAuthorizationServerMetadata,
  resolveMcpOAuthOrigin,
} from "@/lib/mcp-oauth";

/**
 * RFC 8414 Authorization Server Metadata (#1190).
 * Advertises authorize / token / register endpoints and PKCE support.
 */
export async function GET(req: NextRequest) {
  const origin = resolveMcpOAuthOrigin(req.url);
  const body = buildAuthorizationServerMetadata(origin);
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
