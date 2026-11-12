/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "./db";
import bcrypt from "bcryptjs";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { isMcpRole, type McpRole } from "./mcp-acl";
import {
  checkRateLimitPreset,
  clientIpFromRequest,
  rateLimitResponse,
} from "./rate-limit";

const API_KEY_PATTERN = /^cos_[0-9a-f]{48}$/;
const API_KEY_PREFIX_LENGTH = 12;

export type ApiScope =
  | "events:read" | "events:write"
  | "registrations:read" | "registrations:write"
  | "scholarships:read" | "scholarships:write"
  | "cfp:read" | "cfp:write"
  | "sessions:read" | "sessions:write"
  | "rooms:read" | "rooms:write"
  | "sponsors:read" | "sponsors:write"
  | "comms:read" | "comms:write"
  | "reports:read"
  | "faq:read" | "faq:write"
  | "checkin:write"
  | "mcp";

export interface ApiAuthResult {
  keyId: string;
  eventId: string | null;
  scopes: string[];
  /** MCP role carried by this key (null = read-only). */
  mcpRole: McpRole | null;
  /** Key name; connector sign-ins share MCP_OAUTH_KEY_NAME_PREFIX (#24). */
  name?: string;
  /** Who minted the key; the signed-in person for connector sign-ins. */
  createdBy?: string;
}

/**
 * #688: throttle failed API-key attempts per client IP (credential stuffing).
 * Fail closed on limiter backend errors. Does not consume budget on success.
 */
async function assertApiKeyFailureBudget(
  request: NextRequest
): Promise<NextResponse | null> {
  const ip = clientIpFromRequest(request);
  const rl = await checkRateLimitPreset("api:key-fail", ip, "apiKeyFail");
  if (rl.allowed) return null;
  return rateLimitResponse(rl, "Too many authentication failures. Try again later.");
}

export async function validateApiKey(
  request: NextRequest,
  requiredScope: ApiScope
): Promise<ApiAuthResult | NextResponse> {
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    const limited = await assertApiKeyFailureBudget(request);
    if (limited) return limited;
    return NextResponse.json(
      { success: false, data: null, meta: null, error: "Missing or invalid Authorization header" },
      { status: 401 }
    );
  }

  const token = authHeader.slice(7);
  if (!API_KEY_PATTERN.test(token)) {
    const limited = await assertApiKeyFailureBudget(request);
    if (limited) return limited;
    return NextResponse.json(
      { success: false, data: null, meta: null, error: "Invalid API key" },
      { status: 401 }
    );
  }

  const now = new Date();
  const keyPrefix = token.slice(0, API_KEY_PREFIX_LENGTH);

  // The prefix narrows bcrypt work to the small set of colliding active keys.
  const keys = await prisma.apiKey.findMany({
    where: {
      keyPrefix,
      isActive: true,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    select: {
      id: true,
      eventId: true,
      keyHash: true,
      scopes: true,
      mcpRole: true,
      name: true,
      createdBy: true,
    },
  });

  let matchedKey = null;
  for (const key of keys) {
    if (await bcrypt.compare(token, key.keyHash)) {
      matchedKey = key;
      break;
    }
  }

  if (!matchedKey) {
    const limited = await assertApiKeyFailureBudget(request);
    if (limited) return limited;
    return NextResponse.json(
      { success: false, data: null, meta: null, error: "Invalid API key" },
      { status: 401 }
    );
  }

  // Check scope
  if (!matchedKey.scopes.includes(requiredScope)) {
    return NextResponse.json(
      { success: false, data: null, meta: null, error: `Missing required scope: ${requiredScope}` },
      { status: 403 }
    );
  }

  // Update last used
  await prisma.apiKey.update({
    where: { id: matchedKey.id },
    data: { lastUsedAt: new Date() },
  });

  return {
    keyId: matchedKey.id,
    eventId: matchedKey.eventId,
    scopes: matchedKey.scopes,
    mcpRole: isMcpRole(matchedKey.mcpRole) ? matchedKey.mcpRole : null,
    name: matchedKey.name,
    createdBy: matchedKey.createdBy,
  };
}

export function apiResponse(data: unknown, meta?: Record<string, unknown>) {
  return NextResponse.json({
    success: true,
    data,
    meta: meta || null,
    error: null,
  });
}

export function apiError(
  message: string,
  status: number = 400,
  code?: string
) {
  return NextResponse.json(
    {
      success: false,
      data: null,
      meta: code ? { code } : null,
      error: message,
    },
    { status }
  );
}

export function paginationParams(request: NextRequest) {
  const url = new URL(request.url);
  const page = Math.max(1, parseInt(url.searchParams.get("page") || "1"));
  const perPage = Math.min(100, Math.max(1, parseInt(url.searchParams.get("perPage") || "50")));
  const sortBy = url.searchParams.get("sortBy") || "createdAt";
  const sortDir = (url.searchParams.get("sortDir") || "desc") as "asc" | "desc";

  return { page, perPage, skip: (page - 1) * perPage, sortBy, sortDir };
}
