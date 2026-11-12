/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Direct coverage for resolveMcpAuth (src/lib/mcp-auth.ts) — dual auth for
 * POST /api/mcp: cos_ API keys + Clerk session/JWT with publicMetadata.mcpAdmin.
 * Does not change production auth logic; mocks external seams only.
 */

import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLERK_MCP_ADMIN_ROLE,
  MCP_SCOPE_EXPENSES_WRITE,
  MCP_SCOPE_HOMEPAGE_WRITE,
  MCP_SCOPE_LEGAL_WRITE,
} from "@/lib/mcp-acl";

const mocks = vi.hoisted(() => ({
  clerkConfigured: true,
  validateApiKey: vi.fn(),
  authenticateRequest: vi.fn(),
  getUser: vi.fn(),
  auth: vi.fn(),
  currentUser: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  get isClerkConfigured() {
    return mocks.clerkConfigured;
  },
}));

vi.mock("@/lib/api-auth", () => ({
  validateApiKey: mocks.validateApiKey,
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({
    authenticateRequest: mocks.authenticateRequest,
    users: { getUser: mocks.getUser },
  }),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
  currentUser: mocks.currentUser,
}));

import { resolveMcpAuth } from "@/lib/mcp-auth";

function mcpRequest(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest("http://localhost/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
  });
}

async function asJsonRpcError(result: unknown) {
  expect(result).toBeInstanceOf(NextResponse);
  const res = result as NextResponse;
  const body = await res.json();
  return { status: res.status, body };
}

describe("resolveMcpAuth HTTP auth resolver", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.clerkConfigured = true;
    process.env.CLERK_SECRET_KEY = "sk_test_live_configured_key";
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = "pk_test_live_configured_key";

    // Default: no Clerk session (authenticateRequest unsigned + auth helper empty).
    mocks.authenticateRequest.mockResolvedValue({
      isSignedIn: false,
    });
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.currentUser.mockResolvedValue(null);
    mocks.getUser.mockResolvedValue({ publicMetadata: {} });
    mocks.validateApiKey.mockResolvedValue(
      NextResponse.json(
        {
          success: false,
          data: null,
          meta: null,
          error: "Invalid API key",
        },
        { status: 401 }
      )
    );
  });

  it("unauthenticated request (no token, no Clerk session) → 401", async () => {
    const result = await resolveMcpAuth(mcpRequest());
    const { status, body } = await asJsonRpcError(result);

    expect(status).toBe(401);
    expect(body.jsonrpc).toBe("2.0");
    expect(body.error.code).toBe(-32001);
    expect(body.error.message).toMatch(/Unauthorized|Authenticate/i);
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
  });

  it("signed-in Clerk user WITHOUT publicMetadata.mcpAdmin → 403", async () => {
    mocks.authenticateRequest.mockResolvedValue({
      isSignedIn: true,
      toAuth: () => ({ userId: "user_no_admin" }),
    });
    mocks.getUser.mockResolvedValue({
      publicMetadata: { role: "admin" /* mcpAdmin absent */ },
    });

    const result = await resolveMcpAuth(mcpRequest());
    const { status, body } = await asJsonRpcError(result);

    expect(status).toBe(403);
    expect(body.error.code).toBe(-32003);
    expect(body.error.message).toMatch(/mcpAdmin/i);
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
  });

  it("signed-in Clerk user with mcpAdmin: true → content-only event_admin principal with expenses:write and legal:write", async () => {
    mocks.authenticateRequest.mockResolvedValue({
      isSignedIn: true,
      toAuth: () => ({ userId: "user_mcp_admin" }),
    });
    mocks.getUser.mockResolvedValue({
      publicMetadata: { mcpAdmin: true, role: "admin" },
    });

    const result = await resolveMcpAuth(mcpRequest());

    expect(result).not.toBeInstanceOf(NextResponse);
    expect(result).toEqual({
      keyId: "user_mcp_admin",
      eventId: null,
      // #1188/#2084: Clerk MCP admins get expenses:write and legal:write.
      // API keys do not, unless those scopes are minted explicitly.
      // #21: this user's site role is admin, so homepage:write is added too.
      scopes: ["mcp", MCP_SCOPE_EXPENSES_WRITE, MCP_SCOPE_LEGAL_WRITE, MCP_SCOPE_HOMEPAGE_WRITE],
      role: CLERK_MCP_ADMIN_ROLE,
      principalType: "CLERK",
      clerkUserId: "user_mcp_admin",
    });
    expect(CLERK_MCP_ADMIN_ROLE).toBe("event_admin");
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
  });

  it("valid cos_ DB-backed API key still authenticates (machine-key regression)", async () => {
    mocks.validateApiKey.mockResolvedValue({
      keyId: "key_machine_1",
      eventId: "evt_1",
      scopes: ["mcp", "events:read"],
      mcpRole: "event_admin",
    });

    const result = await resolveMcpAuth(
      mcpRequest({ authorization: "Bearer cos_test_secret_key_value" })
    );

    expect(result).not.toBeInstanceOf(NextResponse);
    expect(result).toEqual({
      keyId: "key_machine_1",
      eventId: "evt_1",
      scopes: ["mcp", "events:read"],
      role: "event_admin",
      principalType: "API_KEY",
      clerkUserId: null,
    });
    expect(mocks.validateApiKey).toHaveBeenCalledWith(
      expect.any(NextRequest),
      "mcp"
    );
    // Cos_ path must not fall through to Clerk.
    expect(mocks.authenticateRequest).not.toHaveBeenCalled();
  });

  it("non-cos_ garbage Bearer token → 401", async () => {
    const result = await resolveMcpAuth(
      mcpRequest({ authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.garbage.token" })
    );
    const { status, body } = await asJsonRpcError(result);

    expect(status).toBe(401);
    expect(body.error.code).toBe(-32001);
    expect(body.error.message).toMatch(/Invalid Bearer token|cos_/i);
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
  });

  it("Clerk entirely unconfigured → Clerk branch short-circuits; only cos_ keys work", async () => {
    mocks.clerkConfigured = false;

    // No token: fail closed without consulting Clerk clients.
    const noToken = await resolveMcpAuth(mcpRequest());
    const noTokenErr = await asJsonRpcError(noToken);
    expect(noTokenErr.status).toBe(401);
    expect(noTokenErr.body.error.message).toMatch(
      /Missing Authorization Bearer|API key or Clerk JWT/i
    );
    expect(mocks.authenticateRequest).not.toHaveBeenCalled();
    expect(mocks.auth).not.toHaveBeenCalled();

    // Non-cos_ Bearer: explicit "Clerk is not configured" guidance.
    const garbage = await resolveMcpAuth(
      mcpRequest({ authorization: "Bearer not_a_cos_key" })
    );
    const garbageErr = await asJsonRpcError(garbage);
    expect(garbageErr.status).toBe(401);
    expect(garbageErr.body.error.message).toMatch(/Clerk is not configured/i);
    expect(mocks.authenticateRequest).not.toHaveBeenCalled();

    // cos_ keys still authenticate via validateApiKey.
    mocks.validateApiKey.mockResolvedValue({
      keyId: "key_when_clerk_off",
      eventId: null,
      scopes: ["mcp"],
      mcpRole: "cos_admin",
    });
    const keyResult = await resolveMcpAuth(
      mcpRequest({ authorization: "Bearer cos_still_works_without_clerk" })
    );
    expect(keyResult).not.toBeInstanceOf(NextResponse);
    expect(keyResult).toMatchObject({
      keyId: "key_when_clerk_off",
      principalType: "API_KEY",
      role: "cos_admin",
    });
    expect(mocks.validateApiKey).toHaveBeenCalled();
    expect(mocks.authenticateRequest).not.toHaveBeenCalled();
  });

  it("falls back to auth()/currentUser cookie session when authenticateRequest is unsigned", async () => {
    mocks.authenticateRequest.mockResolvedValue({ isSignedIn: false });
    mocks.auth.mockResolvedValue({ userId: "user_cookie" });
    mocks.currentUser.mockResolvedValue({
      id: "user_cookie",
      publicMetadata: { mcpAdmin: true },
    });

    const result = await resolveMcpAuth(mcpRequest());

    expect(result).not.toBeInstanceOf(NextResponse);
    expect(result).toEqual({
      keyId: "user_cookie",
      eventId: null,
      // Cookie-session Clerk path is the second return site that must grant
      // expenses:write and legal:write (resolveClerkViaAuthHelper).
      scopes: ["mcp", MCP_SCOPE_EXPENSES_WRITE, MCP_SCOPE_LEGAL_WRITE],
      role: CLERK_MCP_ADMIN_ROLE,
      principalType: "CLERK",
      clerkUserId: "user_cookie",
    });
    expect(mocks.auth).toHaveBeenCalled();
    expect(mocks.currentUser).toHaveBeenCalled();
  });

  it("cookie fallback without mcpAdmin → 403", async () => {
    mocks.authenticateRequest.mockResolvedValue({ isSignedIn: false });
    mocks.auth.mockResolvedValue({ userId: "user_cookie_no_flag" });
    mocks.currentUser.mockResolvedValue({
      id: "user_cookie_no_flag",
      publicMetadata: { mcpAdmin: false },
    });

    const result = await resolveMcpAuth(mcpRequest());
    const { status, body } = await asJsonRpcError(result);

    expect(status).toBe(403);
    expect(body.error.message).toMatch(/mcpAdmin/i);
  });

  it("cookie fallback rejects a currentUser from a different subject", async () => {
    mocks.authenticateRequest.mockResolvedValue({ isSignedIn: false });
    mocks.auth.mockResolvedValue({ userId: "authenticated_subject" });
    mocks.currentUser.mockResolvedValue({
      id: "different_actor",
      publicMetadata: { mcpAdmin: true },
    });

    const result = await resolveMcpAuth(mcpRequest());
    const { status, body } = await asJsonRpcError(result);

    expect(status).toBe(401);
    expect(body.error.message).toMatch(/Unauthorized|Authenticate/i);
  });

  it("invalid cos_ key normalizes validateApiKey failure to JSON-RPC 401", async () => {
    mocks.validateApiKey.mockResolvedValue(
      NextResponse.json(
        {
          success: false,
          data: null,
          meta: null,
          error: "Invalid API key",
        },
        { status: 401 }
      )
    );

    const result = await resolveMcpAuth(
      mcpRequest({ authorization: "Bearer cos_bad_key" })
    );
    const { status, body } = await asJsonRpcError(result);

    expect(status).toBe(401);
    expect(body.jsonrpc).toBe("2.0");
    expect(body.error.message).toMatch(/Invalid API key/i);
  });
});
