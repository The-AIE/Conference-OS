/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Provide RFC 8414/9728 discovery, RFC 7591 registration, and authorization-code exchange with
 * PKCE, minting new keys of the existing cos_ API-key type only after the shared
 * mcp-admin-metadata.ts gate with the deliberate Clerk MCP admin scopes, including
 * expenses:write and legal:write. Existing keys retain their stored scopes until
 * reauthorization; new lifetimes resolve from the site setting, then
 * MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS, then the 365-day default in mcp-oauth-ttl.ts.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { ActorType } from "@prisma/client";
import bcrypt from "bcryptjs";
import { computeSignature, resolveSigningSecret, verifySignature } from "./hmac-signing-secret";
import { prisma } from "./db";
import {
  CLERK_MCP_ADMIN_ROLE,
  CLERK_MCP_ADMIN_SCOPES,
  MCP_ROLE_LABELS,
  MCP_SCOPE_HOMEPAGE_WRITE,
  clerkMcpAdminScopes,
  MCP_OAUTH_KEY_NAME_PREFIX,
} from "./mcp-acl";
import {
  MCP_OAUTH_ACCESS_TOKEN_TTL_ENV,
  MCP_OAUTH_CODE_TTL_MS,
  effectiveAccessTokenTtl,
  type AccessTokenTtlSource,
} from "./mcp-oauth-ttl";
import {
  asPublicMetadata,
  isMcpAdminEnabled,
} from "./mcp-admin-metadata";
import {
  MCP_OAUTH_PATHS,
  buildAuthorizationServerMetadata,
  buildMcpWwwAuthenticate,
  buildProtectedResourceMetadata,
  mcpOAuthPaths,
  resolveMcpOAuthOrigin,
} from "./mcp-oauth-metadata";

export {
  MCP_OAUTH_PATHS,
  buildAuthorizationServerMetadata,
  buildMcpWwwAuthenticate,
  buildProtectedResourceMetadata,
  mcpOAuthPaths,
  resolveMcpOAuthOrigin,
};

/** Opaque client_id prefix so logs and UI can identify OAuth clients. */
export const MCP_OAUTH_CLIENT_ID_PREFIX = "mcp_oauth_";

/** Only S256 PKCE is accepted (OAuth 2.1 / MCP requirement). */
export const MCP_OAUTH_CODE_CHALLENGE_METHOD = "S256" as const;

// ─── Redirect URI validation ─────────────────────────────────

/**
 * Accept only https://… or loopback http:// (localhost / 127.0.0.1 / [::1]).
 * Rejects fragments and empty values. Exact-match registration later.
 */
export function isAllowedRedirectUri(uri: string): boolean {
  if (!uri || typeof uri !== "string") return false;
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  if (parsed.hash) return false;
  if (parsed.protocol === "https:") return true;
  if (parsed.protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "[::1]" ||
      host === "::1"
    );
  }
  // Custom schemes (e.g. cursor://, vscode://) used by some desktop MCP clients.
  // Require a non-empty scheme that is not a known dangerous scheme.
  if (/^[a-z][a-z0-9+.-]*:$/i.test(parsed.protocol)) {
    const scheme = parsed.protocol.slice(0, -1).toLowerCase();
    if (scheme === "javascript" || scheme === "data" || scheme === "file") {
      return false;
    }
    return true;
  }
  return false;
}

// ─── PKCE ────────────────────────────────────────────────────

/** RFC 7636 S256: BASE64URL(SHA256(ASCII(code_verifier))). */
export function pkceS256Challenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

function timingSafeEqualString(a: string, b: string): boolean {
  try {
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    if (ba.length !== bb.length) return false;
    return timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

export function verifyPkceS256(
  codeVerifier: string,
  codeChallenge: string
): boolean {
  if (!codeVerifier || !codeChallenge) return false;
  // RFC 7636: verifier length 43–128.
  if (codeVerifier.length < 43 || codeVerifier.length > 128) return false;
  const expected = pkceS256Challenge(codeVerifier);
  return timingSafeEqualString(expected, codeChallenge);
}

export function hashAuthorizationCode(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

function newClientId(): string {
  return `${MCP_OAUTH_CLIENT_ID_PREFIX}${randomBytes(16).toString("hex")}`;
}

function newAuthorizationCode(): string {
  return randomBytes(32).toString("base64url");
}

// ─── Dynamic client registration (RFC 7591) ──────────────────

export type RegisterClientInput = {
  redirect_uris?: unknown;
  client_name?: unknown;
  grant_types?: unknown;
  response_types?: unknown;
  token_endpoint_auth_method?: unknown;
};

export type RegisterClientResult =
  | {
      ok: true;
      client_id: string;
      client_name: string | null;
      redirect_uris: string[];
      grant_types: string[];
      response_types: string[];
      token_endpoint_auth_method: string;
      client_id_issued_at: number;
    }
  | { ok: false; error: string; error_description: string; status: number };

export async function registerMcpOAuthClient(
  input: RegisterClientInput
): Promise<RegisterClientResult> {
  const rawUris = input.redirect_uris;
  if (!Array.isArray(rawUris) || rawUris.length === 0) {
    return {
      ok: false,
      error: "invalid_client_metadata",
      error_description: "redirect_uris is required and must be a non-empty array",
      status: 400,
    };
  }

  const redirectUris: string[] = [];
  for (const u of rawUris) {
    if (typeof u !== "string" || !isAllowedRedirectUri(u)) {
      return {
        ok: false,
        error: "invalid_redirect_uri",
        error_description: `Redirect URI not allowed: ${String(u)}`,
        status: 400,
      };
    }
    redirectUris.push(u);
  }

  // Public PKCE clients only.
  const authMethod =
    typeof input.token_endpoint_auth_method === "string"
      ? input.token_endpoint_auth_method
      : "none";
  if (authMethod !== "none") {
    return {
      ok: false,
      error: "invalid_client_metadata",
      error_description:
        'Only token_endpoint_auth_method "none" (public PKCE clients) is supported',
      status: 400,
    };
  }

  if (input.grant_types !== undefined) {
    if (!Array.isArray(input.grant_types)) {
      return {
        ok: false,
        error: "invalid_client_metadata",
        error_description: "grant_types must be an array",
        status: 400,
      };
    }
    // MCP clients (Claude Code among them) routinely request refresh_token
    // alongside authorization_code. RFC 7591 §3.2.1 lets the server register
    // a narrower set, so tolerate it here; the client is still registered for
    // authorization_code only and no refresh token is ever issued.
    for (const g of input.grant_types) {
      if (g !== "authorization_code" && g !== "refresh_token") {
        return {
          ok: false,
          error: "invalid_client_metadata",
          error_description: `Unsupported grant_type: ${String(g)}`,
          status: 400,
        };
      }
    }
  }

  if (input.response_types !== undefined) {
    if (!Array.isArray(input.response_types)) {
      return {
        ok: false,
        error: "invalid_client_metadata",
        error_description: "response_types must be an array",
        status: 400,
      };
    }
    for (const r of input.response_types) {
      if (r !== "code") {
        return {
          ok: false,
          error: "invalid_client_metadata",
          error_description: `Unsupported response_type: ${String(r)}`,
          status: 400,
        };
      }
    }
  }

  const clientName =
    typeof input.client_name === "string" && input.client_name.trim()
      ? input.client_name.trim().slice(0, 200)
      : null;

  const clientId = newClientId();
  const created = await prisma.mcpOAuthClient.create({
    data: {
      clientId,
      clientName,
      redirectUris,
      grantTypes: ["authorization_code"],
      responseTypes: ["code"],
      tokenEndpointAuthMethod: "none",
    },
  });

  return {
    ok: true,
    client_id: created.clientId,
    client_name: created.clientName,
    redirect_uris: created.redirectUris,
    grant_types: created.grantTypes,
    response_types: created.responseTypes,
    token_endpoint_auth_method: created.tokenEndpointAuthMethod,
    client_id_issued_at: Math.floor(created.createdAt.getTime() / 1000),
  };
}

// ─── Authorization endpoint helpers ──────────────────────────

export type AuthorizeQuery = {
  response_type?: string | null;
  client_id?: string | null;
  redirect_uri?: string | null;
  code_challenge?: string | null;
  code_challenge_method?: string | null;
  state?: string | null;
  scope?: string | null;
  resource?: string | null;
};

export type AuthorizeValidationFailure = {
  ok: false;
  /** When redirect_uri is untrusted, do not redirect — render error. */
  redirectSafe: boolean;
  error: string;
  error_description: string;
  redirect_uri?: string;
  state?: string | null;
};

export type AuthorizeValidationSuccess = {
  ok: true;
  clientId: string;
  clientName: string | null;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  resource: string | null;
};

export async function validateAuthorizeRequest(
  query: AuthorizeQuery
): Promise<AuthorizeValidationSuccess | AuthorizeValidationFailure> {
  const responseType = query.response_type?.trim() ?? "";
  const clientId = query.client_id?.trim() ?? "";
  const redirectUri = query.redirect_uri?.trim() ?? "";
  const codeChallenge = query.code_challenge?.trim() ?? "";
  const method = (query.code_challenge_method?.trim() ||
    MCP_OAUTH_CODE_CHALLENGE_METHOD) as string;
  const state = query.state ?? null;
  const resource = query.resource?.trim() || null;

  if (!clientId) {
    return {
      ok: false,
      redirectSafe: false,
      error: "invalid_request",
      error_description: "client_id is required",
    };
  }

  const client = await prisma.mcpOAuthClient.findUnique({
    where: { clientId },
  });
  if (!client) {
    return {
      ok: false,
      redirectSafe: false,
      error: "invalid_client",
      error_description: "Unknown client_id",
    };
  }

  if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
    return {
      ok: false,
      redirectSafe: false,
      error: "invalid_request",
      error_description:
        "redirect_uri is required and must exactly match a registered URI",
    };
  }

  if (responseType !== "code") {
    return {
      ok: false,
      redirectSafe: true,
      error: "unsupported_response_type",
      error_description: 'Only response_type "code" is supported',
      redirect_uri: redirectUri,
      state,
    };
  }

  if (!codeChallenge) {
    return {
      ok: false,
      redirectSafe: true,
      error: "invalid_request",
      error_description: "code_challenge is required (PKCE)",
      redirect_uri: redirectUri,
      state,
    };
  }

  if (method !== MCP_OAUTH_CODE_CHALLENGE_METHOD) {
    return {
      ok: false,
      redirectSafe: true,
      error: "invalid_request",
      error_description: `code_challenge_method must be ${MCP_OAUTH_CODE_CHALLENGE_METHOD}`,
      redirect_uri: redirectUri,
      state,
    };
  }

  // S256 challenges are base64url of 32 bytes → typically 43 chars.
  if (codeChallenge.length < 43 || codeChallenge.length > 128) {
    return {
      ok: false,
      redirectSafe: true,
      error: "invalid_request",
      error_description: "code_challenge has invalid length",
      redirect_uri: redirectUri,
      state,
    };
  }

  return {
    ok: true,
    clientId,
    clientName: client.clientName,
    redirectUri,
    codeChallenge,
    state,
    resource,
  };
}

/** Authority description shares the role/scope constants used by token minting below. */
export function mcpOAuthConsentAccess(): string {
  return `Grant ${MCP_ROLE_LABELS[CLERK_MCP_ADMIN_ROLE]} across all events with scopes: ${CLERK_MCP_ADMIN_SCOPES.join(", ")}. This allows event content changes, including expense and legal changes, and does not grant system administration tools. If your account is a site administrator at token exchange, the token also receives ${MCP_SCOPE_HOMEPAGE_WRITE} for site content changes. The requested scope does not narrow this grant.`;
}

const CONSENT_TTL_MS = 10 * 60_000;

function consentSecret(): string {
  // Reuse the deployment secret chain, but fail closed even in development.
  const secret = resolveSigningSecret(["NEXTAUTH_SECRET", "CLERK_SECRET_KEY"], "");
  if (!secret) throw new Error("MCP OAuth consent requires a configured signing secret");
  return secret;
}

function consentPayload(userId: string, sessionId: string, query: AuthorizeQuery, expires: number): string {
  // Fixed ordering and explicit nulls distinguish absent values from empty strings.
  return JSON.stringify([
    "mcp-oauth-consent-v1", userId, sessionId, expires, query.response_type ?? null,
    query.client_id ?? null, query.redirect_uri ?? null, query.code_challenge ?? null,
    query.code_challenge_method ?? null, query.resource ?? null, query.state ?? null,
    query.scope ?? null,
  ]);
}

export function issueMcpOAuthConsent(userId: string, sessionId: string, query: AuthorizeQuery): string {
  if (!sessionId) throw new Error("MCP OAuth consent requires a Clerk session id");
  const expires = Date.now() + CONSENT_TTL_MS;
  return `${expires}.${computeSignature(consentPayload(userId, sessionId, query, expires), consentSecret())}`;
}

export function verifyMcpOAuthConsent(userId: string, sessionId: string, query: AuthorizeQuery, token: string): boolean {
  if (!sessionId) return false;
  const match = /^(\d+)\.([a-f0-9]{64})$/.exec(token);
  if (!match) return false;
  const expires = Number(match[1]);
  const now = Date.now();
  if (!Number.isSafeInteger(expires) || expires <= now || expires > now + CONSENT_TTL_MS) return false;
  return verifySignature({
    payload: consentPayload(userId, sessionId, query, expires), signature: match[2], secret: consentSecret(),
  });
}

/**
 * Same mcpAdmin gate as `resolveClerkMcpPrincipal` / `buildClerkMcpContext`
 * in mcp-auth.ts — boolean true on publicMetadata.mcpAdmin only.
 */
export function clerkUserHasMcpAdmin(publicMetadata: unknown): boolean {
  return isMcpAdminEnabled(asPublicMetadata(publicMetadata));
}

export async function issueAuthorizationCode(input: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  clerkUserId: string;
  resource?: string | null;
  now?: number;
}): Promise<{ code: string; expiresAt: Date }> {
  const now = input.now ?? Date.now();
  const code = newAuthorizationCode();
  const codeHash = hashAuthorizationCode(code);
  const expiresAt = new Date(now + MCP_OAUTH_CODE_TTL_MS);

  await prisma.mcpOAuthAuthorizationCode.create({
    data: {
      codeHash,
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      codeChallengeMethod: MCP_OAUTH_CODE_CHALLENGE_METHOD,
      clerkUserId: input.clerkUserId,
      resource: input.resource ?? null,
      expiresAt,
    },
  });

  return { code, expiresAt };
}

export function appendOAuthRedirectParams(
  redirectUri: string,
  params: Record<string, string | null | undefined>
): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== "") url.searchParams.set(k, v);
  }
  return url.toString();
}

// ─── Token endpoint ──────────────────────────────────────────

export type TokenRequestBody = {
  grant_type?: unknown;
  code?: unknown;
  redirect_uri?: unknown;
  client_id?: unknown;
  code_verifier?: unknown;
  resource?: unknown;
};

export type TokenResult =
  | {
      ok: true;
      access_token: string;
      token_type: "Bearer";
      expires_in: number;
      scope: string;
    }
  | {
      ok: false;
      error: string;
      error_description: string;
      status: number;
    };

/**
 * Mint cos_ keys with the existing hash/prefix scheme, event_admin role, no event restriction, and
 * deliberate CLERK_MCP_ADMIN_SCOPES only after callers pass the authorize-time mcpAdmin gate;
 * ordinary API-key defaults and existing keys remain unchanged. The token endpoint supplies
 * oauthGrantScopes to add homepage:write for site admins, and currentMcpOAuthAccessTokenTtl
 * determines lifetime with a 365-day default.
 */
export async function mintMcpOAuthAccessToken(input: {
  clerkUserId: string;
  clientId: string;
  now?: number;
  scopes?: readonly string[];
}): Promise<
  | { ok: true; token: string; expiresIn: number; keyId: string }
  | { ok: false; error: string }
> {
  try {
    const now = input.now ?? Date.now();
    const ttlMs = (await currentMcpOAuthAccessTokenTtl()).ms;
    const expiresIn = Math.floor(ttlMs / 1000);
    const expiresAt = new Date(now + ttlMs);
    const token = `cos_${randomBytes(24).toString("hex")}`;
    const keyHash = await bcrypt.hash(token, 10);
    const keyPrefix = token.slice(0, 12);
    const name = `${MCP_OAUTH_KEY_NAME_PREFIX}${input.clientId.slice(0, 24)}`;

    const key = await prisma.apiKey.create({
      data: {
        name,
        keyHash,
        keyPrefix,
        // Match Clerk mcpAdmin session scopes (mcp-auth.ts). OAuth mints only
        // after authorize-time mcpAdmin=true — not a default API-key grant.
        scopes: input.scopes ? [...input.scopes] : [...CLERK_MCP_ADMIN_SCOPES],
        // Same role as CLERK_MCP_ADMIN_ROLE; system-wide (null eventId) like humans.
        mcpRole: CLERK_MCP_ADMIN_ROLE,
        eventId: null,
        expiresAt,
        createdBy: input.clerkUserId,
      },
      select: { id: true },
    });

    await prisma.auditLog.create({
      data: {
        actorType: "HUMAN" satisfies ActorType,
        actorId: input.clerkUserId,
        action: "CREATE_API_KEY",
        entityType: "api_key",
        entityId: key.id,
        diff: {
          name,
          role: CLERK_MCP_ADMIN_ROLE,
          eventId: null,
          source: "mcp_oauth",
          clientId: input.clientId,
        },
      },
    });

    return { ok: true, token, expiresIn, keyId: key.id };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to mint access token";
    return { ok: false, error: message };
  }
}

export async function exchangeAuthorizationCode(
  body: TokenRequestBody,
  now = Date.now()
): Promise<TokenResult> {
  if (body.grant_type !== "authorization_code") {
    return {
      ok: false,
      error: "unsupported_grant_type",
      error_description: 'Only grant_type "authorization_code" is supported',
      status: 400,
    };
  }

  const code = typeof body.code === "string" ? body.code.trim() : "";
  const redirectUri =
    typeof body.redirect_uri === "string" ? body.redirect_uri.trim() : "";
  const clientId =
    typeof body.client_id === "string" ? body.client_id.trim() : "";
  const codeVerifier =
    typeof body.code_verifier === "string" ? body.code_verifier : "";

  if (!code || !redirectUri || !clientId || !codeVerifier) {
    return {
      ok: false,
      error: "invalid_request",
      error_description:
        "code, redirect_uri, client_id, and code_verifier are required",
      status: 400,
    };
  }

  const client = await prisma.mcpOAuthClient.findUnique({
    where: { clientId },
  });
  if (!client) {
    return {
      ok: false,
      error: "invalid_client",
      error_description: "Unknown client_id",
      status: 401,
    };
  }

  const codeHash = hashAuthorizationCode(code);
  const record = await prisma.mcpOAuthAuthorizationCode.findUnique({
    where: { codeHash },
  });

  if (!record) {
    return {
      ok: false,
      error: "invalid_grant",
      error_description: "Invalid authorization code",
      status: 400,
    };
  }

  if (record.usedAt) {
    return {
      ok: false,
      error: "invalid_grant",
      error_description: "Authorization code has already been used",
      status: 400,
    };
  }

  if (record.expiresAt.getTime() <= now) {
    return {
      ok: false,
      error: "invalid_grant",
      error_description: "Authorization code has expired",
      status: 400,
    };
  }

  if (record.clientId !== clientId) {
    return {
      ok: false,
      error: "invalid_grant",
      error_description: "client_id does not match the authorization code",
      status: 400,
    };
  }

  if (record.redirectUri !== redirectUri) {
    return {
      ok: false,
      error: "invalid_grant",
      error_description: "redirect_uri does not match the authorization request",
      status: 400,
    };
  }

  if (record.codeChallengeMethod !== MCP_OAUTH_CODE_CHALLENGE_METHOD) {
    return {
      ok: false,
      error: "invalid_grant",
      error_description: "Unsupported code_challenge_method on stored code",
      status: 400,
    };
  }

  if (!verifyPkceS256(codeVerifier, record.codeChallenge)) {
    return {
      ok: false,
      error: "invalid_grant",
      error_description: "PKCE code_verifier does not match code_challenge",
      status: 400,
    };
  }

  // Mark used before minting so concurrent exchanges cannot double-spend.
  const marked = await prisma.mcpOAuthAuthorizationCode.updateMany({
    where: { id: record.id, usedAt: null },
    data: { usedAt: new Date(now) },
  });
  if (marked.count !== 1) {
    return {
      ok: false,
      error: "invalid_grant",
      error_description: "Authorization code has already been used",
      status: 400,
    };
  }

  const scopes = await oauthGrantScopes(record.clerkUserId);
  const minted = await mintMcpOAuthAccessToken({
    clerkUserId: record.clerkUserId,
    clientId,
    now,
    scopes,
  });

  if (!minted.ok) {
    return {
      ok: false,
      error: "server_error",
      error_description: minted.error,
      status: 500,
    };
  }

  return {
    ok: true,
    access_token: minted.token,
    token_type: "Bearer",
    expires_in: minted.expiresIn,
    // Space-delimited granted scopes — must match mintMcpOAuthAccessToken.
    scope: scopes.join(" "),
  };
}

/**
 * Resolve new connector token lifetime from the site setting, then
 * MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS, then the default. Propagate settings-read failures as retryable
 * server_error so minting cannot silently exceed a shorter configured lifetime.
 */
export async function currentMcpOAuthAccessTokenTtl(): Promise<{
  ms: number;
  source: AccessTokenTtlSource;
  settingHours: number | null;
}> {
  const org = await prisma.organization.findFirst({
    select: { mcpOAuthTokenTtlHours: true },
  });
  const settingHours = org?.mcpOAuthTokenTtlHours ?? null;
  const effective = effectiveAccessTokenTtl(
    settingHours,
    process.env[MCP_OAUTH_ACCESS_TOKEN_TTL_ENV]
  );
  return { ...effective, settingHours };
}

/**
 * Add homepage:write to the Clerk MCP admin scopes only when the account is a site admin at
 * exchange time, matching mcp-auth.ts. Without Clerk configuration or a successful lookup, grant
 * only the base set.
 */
export async function oauthGrantScopes(clerkUserId: string): Promise<string[]> {
  if (!process.env.CLERK_SECRET_KEY) return [...CLERK_MCP_ADMIN_SCOPES];
  try {
    // mcp-admin-users.ts is the allowlisted Clerk lookup (clerk-import-boundary).
    const { getAccessAccount } = await import("./mcp-admin-users");
    const account = await getAccessAccount(clerkUserId);
    // MCP access turned off between authorize and exchange: no site write.
    if (!account?.mcpAdmin) return [...CLERK_MCP_ADMIN_SCOPES];
    return clerkMcpAdminScopes(account.role ?? null);
  } catch {
    return [...CLERK_MCP_ADMIN_SCOPES];
  }
}
