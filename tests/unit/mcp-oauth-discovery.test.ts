/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Coverage for MCP OAuth discovery + registration + PKCE token exchange (#1190).
 */

import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  clientCreate: vi.fn(),
  clientFindUnique: vi.fn(),
  codeCreate: vi.fn(),
  codeFindUnique: vi.fn(),
  codeUpdateMany: vi.fn(),
  apiKeyCreate: vi.fn(),
  auditLogCreate: vi.fn(),
  bcryptHash: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    mcpOAuthClient: {
      create: mocks.clientCreate,
      findUnique: mocks.clientFindUnique,
    },
    mcpOAuthAuthorizationCode: {
      create: mocks.codeCreate,
      findUnique: mocks.codeFindUnique,
      updateMany: mocks.codeUpdateMany,
    },
    apiKey: {
      create: mocks.apiKeyCreate,
    },
    auditLog: {
      create: mocks.auditLogCreate,
    },
    // #24: the site lifetime setting is read at mint time; unset here.
    organization: {
      findFirst: async () => null,
    },
  },
}));

vi.mock("bcryptjs", () => ({
  default: {
    hash: mocks.bcryptHash,
  },
}));

import { MCP_SCOPE_EXPENSES_WRITE, MCP_SCOPE_LEGAL_WRITE } from "@/lib/mcp-acl";
import {
  MCP_OAUTH_CLIENT_ID_PREFIX,
  MCP_OAUTH_CODE_CHALLENGE_METHOD,
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
  clerkUserHasMcpAdmin,
  exchangeAuthorizationCode,
  hashAuthorizationCode,
  isAllowedRedirectUri,
  mintMcpOAuthAccessToken,
  pkceS256Challenge,
  registerMcpOAuthClient,
  resolveMcpOAuthOrigin,
  validateAuthorizeRequest,
  verifyPkceS256,
} from "@/lib/mcp-oauth";

function makeVerifier(): string {
  // 43–128 chars, unreserved per RFC 7636.
  return randomBytes(32).toString("base64url");
}

describe("MCP OAuth discovery documents (#1190)", () => {
  it("protected resource metadata points authorization_servers at install origin", () => {
    const origin = "https://demo.conferenceos.io";
    const doc = buildProtectedResourceMetadata(origin);

    expect(doc.resource).toBe(`${origin}/api/mcp`);
    expect(doc.authorization_servers).toEqual([origin]);
    expect(doc.scopes_supported).toEqual(["mcp"]);
    expect(doc.bearer_methods_supported).toEqual(["header"]);
  });

  it("authorization server metadata advertises code+PKCE endpoints", () => {
    const origin = "https://demo.conferenceos.io";
    const doc = buildAuthorizationServerMetadata(origin);

    expect(doc.issuer).toBe(origin);
    expect(doc.authorization_endpoint).toBe(`${origin}/api/oauth/authorize`);
    expect(doc.token_endpoint).toBe(`${origin}/api/oauth/token`);
    expect(doc.registration_endpoint).toBe(`${origin}/api/oauth/register`);
    expect(doc.grant_types_supported).toEqual(["authorization_code"]);
    expect(doc.response_types_supported).toEqual(["code"]);
    expect(doc.code_challenge_methods_supported).toEqual(["S256"]);
    expect(doc.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(doc.scopes_supported).toEqual(["mcp"]);
  });

  it("resolveMcpOAuthOrigin prefers the request host", () => {
    expect(
      resolveMcpOAuthOrigin("https://preview.example.com/api/mcp")
    ).toBe("https://preview.example.com");
  });
});

describe("redirect URI allowlist", () => {
  it("allows https and loopback http", () => {
    expect(isAllowedRedirectUri("https://app.example.com/callback")).toBe(
      true
    );
    expect(isAllowedRedirectUri("http://localhost:6274/callback")).toBe(true);
    expect(isAllowedRedirectUri("http://127.0.0.1:3000/cb")).toBe(true);
  });

  it("allows desktop custom schemes used by MCP clients", () => {
    expect(isAllowedRedirectUri("cursor://oauth/callback")).toBe(true);
    expect(isAllowedRedirectUri("vscode://mcp/callback")).toBe(true);
  });

  it("rejects javascript/data and fragments", () => {
    expect(isAllowedRedirectUri("javascript:alert(1)")).toBe(false);
    expect(isAllowedRedirectUri("https://evil.com/cb#frag")).toBe(false);
    expect(isAllowedRedirectUri("")).toBe(false);
  });
});

describe("PKCE S256", () => {
  it("computes the RFC 7636 challenge", () => {
    // Known test vector from RFC 7636 appendix B.
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = pkceS256Challenge(verifier);
    expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    expect(verifyPkceS256(verifier, challenge)).toBe(true);
  });

  it("rejects a mismatched verifier", () => {
    const verifier = makeVerifier();
    const challenge = pkceS256Challenge(verifier);
    expect(verifyPkceS256(makeVerifier(), challenge)).toBe(false);
    expect(verifyPkceS256("short", challenge)).toBe(false);
  });
});

describe("registerMcpOAuthClient", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("issues a client_id for a public PKCE client", async () => {
    const now = new Date("2026-08-08T12:00:00.000Z");
    mocks.clientCreate.mockImplementation(async ({ data }) => ({
      ...data,
      id: "row_1",
      createdAt: now,
    }));

    const result = await registerMcpOAuthClient({
      client_name: "Claude",
      redirect_uris: ["http://localhost:6274/callback"],
      token_endpoint_auth_method: "none",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.client_id).toMatch(
      new RegExp(`^${MCP_OAUTH_CLIENT_ID_PREFIX}[0-9a-f]{32}$`)
    );
    expect(result.redirect_uris).toEqual([
      "http://localhost:6274/callback",
    ]);
    expect(result.token_endpoint_auth_method).toBe("none");
    expect(result.grant_types).toEqual(["authorization_code"]);
    expect(mocks.clientCreate).toHaveBeenCalledOnce();
  });

  it("accepts a refresh_token request but registers authorization_code only", async () => {
    mocks.clientCreate.mockImplementation(async ({ data }) => ({
      ...data,
      id: "row_2",
      createdAt: new Date("2026-09-23T12:00:00.000Z"),
    }));

    const result = await registerMcpOAuthClient({
      client_name: "Claude Code",
      redirect_uris: ["http://localhost:53682/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.grant_types).toEqual(["authorization_code"]);
    expect(mocks.clientCreate.mock.calls[0][0].data.grantTypes).toEqual([
      "authorization_code",
    ]);
  });

  it("still rejects other unsupported grant types", async () => {
    const result = await registerMcpOAuthClient({
      redirect_uris: ["http://localhost:53682/callback"],
      grant_types: ["authorization_code", "client_credentials"],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("invalid_client_metadata");
    expect(mocks.clientCreate).not.toHaveBeenCalled();
  });

  it("rejects missing redirect_uris", async () => {
    const result = await registerMcpOAuthClient({ client_name: "x" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("invalid_client_metadata");
    expect(mocks.clientCreate).not.toHaveBeenCalled();
  });

  it("rejects confidential client secrets", async () => {
    const result = await registerMcpOAuthClient({
      redirect_uris: ["https://app.example.com/cb"],
      token_endpoint_auth_method: "client_secret_basic",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("invalid_client_metadata");
  });
});

describe("authorize gate (mcpAdmin)", () => {
  it("reuses isMcpAdminEnabled — only boolean true grants access", () => {
    expect(clerkUserHasMcpAdmin({ mcpAdmin: true })).toBe(true);
    expect(clerkUserHasMcpAdmin({ mcpAdmin: false })).toBe(false);
    expect(clerkUserHasMcpAdmin({ mcpAdmin: "true" })).toBe(false);
    expect(clerkUserHasMcpAdmin({})).toBe(false);
    expect(clerkUserHasMcpAdmin(null)).toBe(false);
  });

  it("validateAuthorizeRequest rejects unknown clients without redirecting", async () => {
    mocks.clientFindUnique.mockResolvedValue(null);
    const result = await validateAuthorizeRequest({
      response_type: "code",
      client_id: "mcp_oauth_unknown",
      redirect_uri: "http://localhost/cb",
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.redirectSafe).toBe(false);
    expect(result.error).toBe("invalid_client");
  });

  it("validateAuthorizeRequest accepts a registered client with PKCE", async () => {
    mocks.clientFindUnique.mockResolvedValue({
      clientId: "mcp_oauth_abc",
      redirectUris: ["http://localhost:6274/callback"],
    });
    const challenge = pkceS256Challenge(makeVerifier());
    const result = await validateAuthorizeRequest({
      response_type: "code",
      client_id: "mcp_oauth_abc",
      redirect_uri: "http://localhost:6274/callback",
      code_challenge: challenge,
      code_challenge_method: MCP_OAUTH_CODE_CHALLENGE_METHOD,
      state: "xyz",
    });
    expect(result).toEqual({
      ok: true,
      clientId: "mcp_oauth_abc",
      redirectUri: "http://localhost:6274/callback",
      codeChallenge: challenge,
      state: "xyz",
      resource: null,
    });
  });
});

describe("exchangeAuthorizationCode (token endpoint)", () => {
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
  const plainCode = "test-auth-code-value-not-real";
  const codeHash = hashAuthorizationCode(plainCode);
  const now = Date.parse("2026-08-08T12:00:00.000Z");

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.clientFindUnique.mockResolvedValue({
      clientId: "mcp_oauth_client1",
      redirectUris: ["http://localhost:6274/callback"],
    });
    mocks.codeFindUnique.mockResolvedValue({
      id: "code_row_1",
      codeHash,
      clientId: "mcp_oauth_client1",
      redirectUri: "http://localhost:6274/callback",
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      clerkUserId: "user_mcp_admin",
      resource: null,
      expiresAt: new Date(now + 60_000),
      usedAt: null,
    });
    mocks.codeUpdateMany.mockResolvedValue({ count: 1 });
    mocks.bcryptHash.mockResolvedValue("hashed");
    mocks.apiKeyCreate.mockResolvedValue({ id: "key_oauth_1" });
    mocks.auditLogCreate.mockResolvedValue({});
  });

  it("exchanges a valid code + matching PKCE verifier for a cos_ token", async () => {
    const result = await exchangeAuthorizationCode(
      {
        grant_type: "authorization_code",
        code: plainCode,
        redirect_uri: "http://localhost:6274/callback",
        client_id: "mcp_oauth_client1",
        code_verifier: verifier,
      },
      now
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.token_type).toBe("Bearer");
    expect(result.access_token).toMatch(/^cos_[0-9a-f]{48}$/);
    // Exact grant: connector tokens carry expenses:write and legal:write
    // (authorize-time mcpAdmin gate). Mutation-sensitive — do not loosen
    // to toContain. Spelled out so a shared constant cannot hide a drop.
    expect(result.scope).toBe(
      ["mcp", MCP_SCOPE_EXPENSES_WRITE, MCP_SCOPE_LEGAL_WRITE].join(" ")
    );
    expect(result.expires_in).toBeGreaterThan(0);
    expect(mocks.apiKeyCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          scopes: ["mcp", MCP_SCOPE_EXPENSES_WRITE, MCP_SCOPE_LEGAL_WRITE],
          mcpRole: "event_admin",
          eventId: null,
          createdBy: "user_mcp_admin",
        }),
      })
    );
    expect(mocks.codeUpdateMany).toHaveBeenCalledWith({
      where: { id: "code_row_1", usedAt: null },
      data: { usedAt: new Date(now) },
    });
  });

  it("rejects a mismatched PKCE verifier", async () => {
    const result = await exchangeAuthorizationCode(
      {
        grant_type: "authorization_code",
        code: plainCode,
        redirect_uri: "http://localhost:6274/callback",
        client_id: "mcp_oauth_client1",
        code_verifier: makeVerifier(),
      },
      now
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("invalid_grant");
    expect(result.error_description).toMatch(/PKCE|code_verifier/i);
    expect(mocks.apiKeyCreate).not.toHaveBeenCalled();
    expect(mocks.codeUpdateMany).not.toHaveBeenCalled();
  });

  it("rejects an already-used authorization code", async () => {
    mocks.codeFindUnique.mockResolvedValue({
      id: "code_row_1",
      codeHash,
      clientId: "mcp_oauth_client1",
      redirectUri: "http://localhost:6274/callback",
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      clerkUserId: "user_mcp_admin",
      resource: null,
      expiresAt: new Date(now + 60_000),
      usedAt: new Date(now - 1000),
    });

    const result = await exchangeAuthorizationCode(
      {
        grant_type: "authorization_code",
        code: plainCode,
        redirect_uri: "http://localhost:6274/callback",
        client_id: "mcp_oauth_client1",
        code_verifier: verifier,
      },
      now
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("invalid_grant");
    expect(result.error_description).toMatch(/already been used/i);
  });

  it("rejects unsupported grant types", async () => {
    const result = await exchangeAuthorizationCode(
      {
        grant_type: "client_credentials",
        code: plainCode,
        redirect_uri: "http://localhost:6274/callback",
        client_id: "mcp_oauth_client1",
        code_verifier: verifier,
      },
      now
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("unsupported_grant_type");
  });
});

describe("hashAuthorizationCode", () => {
  it("is stable SHA-256 hex", () => {
    const h = hashAuthorizationCode("abc");
    expect(h).toBe(createHash("sha256").update("abc", "utf8").digest("hex"));
  });
});

describe("mintMcpOAuthAccessToken lifetime", () => {
  const now = Date.parse("2026-10-22T12:00:00Z");
  const H = 3600_000;

  beforeEach(() => {
    mocks.apiKeyCreate.mockReset().mockResolvedValue({ id: "key_1" });
    mocks.auditLogCreate.mockReset().mockResolvedValue({});
    mocks.bcryptHash.mockReset().mockResolvedValue("hash");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function mint() {
    const out = await mintMcpOAuthAccessToken({
      clerkUserId: "user_1",
      clientId: "mcp_oauth_x",
      now,
    });
    if (!out.ok) throw new Error(out.error);
    const data = mocks.apiKeyCreate.mock.calls[0][0].data;
    return { expiresIn: out.expiresIn, expiresAt: data.expiresAt as Date };
  }

  it("expires after 365 days by default, expires_in matching the stored key", async () => {
    const { expiresIn, expiresAt } = await mint();
    expect(expiresIn).toBe(365 * 24 * 3600);
    expect(expiresAt).toEqual(new Date(now + 365 * 24 * H));
  });

  it("uses MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS for both values", async () => {
    vi.stubEnv("MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS", "48");
    const { expiresIn, expiresAt } = await mint();
    expect(expiresIn).toBe(48 * 3600);
    expect(expiresAt).toEqual(new Date(now + 48 * H));
  });

  it("clamps an oversized value to 8760h", async () => {
    vi.stubEnv("MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS", "100000");
    const { expiresIn, expiresAt } = await mint();
    expect(expiresIn).toBe(8760 * 3600);
    expect(expiresAt).toEqual(new Date(now + 8760 * H));
  });
});
