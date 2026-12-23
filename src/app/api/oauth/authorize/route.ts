/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { MCP_OAUTH_CONSENT_CSP } from "@/lib/security-headers";
import { buildSignInUrl } from "@/lib/auth-redirect";
import { isClerkConfigured } from "@/lib/auth";
import {
  appendOAuthRedirectParams,
  clerkUserHasMcpAdmin,
  issueAuthorizationCode,
  issueMcpOAuthConsent,
  verifyMcpOAuthConsent,
  mcpOAuthConsentAccess,
  type AuthorizeQuery,
  type AuthorizeValidationFailure,
  type AuthorizeValidationSuccess,
  validateAuthorizeRequest,
} from "@/lib/mcp-oauth";
import { isNextControlFlowError, parseQuery, parseValue } from "@/lib/api-validation";
import { errorResponse, errorResponseFromUnknown } from "@/lib/errors";

const authorizeQuerySchema = z.object({
  response_type: z.string().optional(),
  client_id: z.string().optional(),
  redirect_uri: z.string().optional(),
  code_challenge: z.string().optional(),
  code_challenge_method: z.string().optional(),
  state: z.string().optional(),
  scope: z.string().optional(),
  resource: z.string().optional(),
});

/**
 * Validate the client, redirect URI, and PKCE challenge before asking unsigned-in users to sign in.
 * Render consent only to users with publicMetadata.mcpAdmin; GET never issues a code.
 */
export async function GET(req: NextRequest) {
  try {
    const query = parseQuery(authorizeQuerySchema, req);
    if (query instanceof Response) return query;

    const url = req.nextUrl;
    const validation = await validateAuthorizeRequest({
      response_type: query.response_type ?? null,
      client_id: query.client_id ?? null,
      redirect_uri: query.redirect_uri ?? null,
      code_challenge: query.code_challenge ?? null,
      code_challenge_method: query.code_challenge_method ?? null,
      state: query.state ?? null,
      scope: query.scope ?? null,
      resource: query.resource ?? null,
    });

    if (!validation.ok) return validationFailure(validation);

    if (!isClerkConfigured) {
      return NextResponse.redirect(
        appendOAuthRedirectParams(validation.redirectUri, {
          error: "server_error",
          error_description:
            "Clerk is not configured; MCP OAuth requires Clerk sign-in",
          state: validation.state,
        })
      );
    }

    const session = await loadClerkSession();
    if (!session.userId || !session.sessionId) {
      // Preserve the full authorize URL (path + query) across sign-in.
      const returnPath = `${url.pathname}${url.search}`;
      const signIn = buildSignInUrl(returnPath, req.url);
      return NextResponse.redirect(signIn);
    }

    if (!clerkUserHasMcpAdmin(session.publicMetadata)) {
      return NextResponse.redirect(
        appendOAuthRedirectParams(validation.redirectUri, {
          error: "access_denied",
          error_description:
            "MCP admin is disabled for this account. An organizer must set publicMetadata.mcpAdmin=true.",
          state: validation.state,
        })
      );
    }

    return htmlResponse(consentHtml(validation, query, issueMcpOAuthConsent(session.userId, session.sessionId, query)));

  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

const consentBodySchema = authorizeQuerySchema.extend({
  csrf_token: z.string().default(""),
  decision: z.enum(["approve", "deny"]),
});

/** Revalidate both the authorization request and the human's explicit decision. */
export async function POST(req: NextRequest) {
  try {
    if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
      return errorResponse("ERR_API_001");
    }
    const form = await req.formData();
    // Reject duplicate fields rather than let form/query parsers disagree on signed values.
    if ([...form.keys()].some(key => form.getAll(key).length !== 1)) {
      return errorResponse("ERR_API_001");
    }
    const body = parseValue(consentBodySchema, Object.fromEntries(form));
    if (body instanceof Response) return body;
    const validation = await validateAuthorizeRequest(body);
    if (!validation.ok) return validationFailure(validation, 303);
    if (!isClerkConfigured) return errorResponse("ERR_AUTH_003");
    const session = await loadClerkSession();
    if (!session.userId || !session.sessionId) return errorResponse("ERR_AUTH_001");
    if (!clerkUserHasMcpAdmin(session.publicMetadata)) return errorResponse("ERR_AUTH_002");
    if (!verifyMcpOAuthConsent(session.userId, session.sessionId, body, body.csrf_token)) {
      return errorResponse("ERR_AUTH_002", { message: "Consent expired or invalid. Start connecting again from your MCP client." });
    }
    if (body.decision === "deny") {
      return NextResponse.redirect(appendOAuthRedirectParams(validation.redirectUri, {
        error: "access_denied", state: validation.state,
      }), 303);
    }
    const { code } = await issueAuthorizationCode({
      clientId: validation.clientId, redirectUri: validation.redirectUri,
      codeChallenge: validation.codeChallenge, clerkUserId: session.userId, resource: validation.resource,
    });
    return NextResponse.redirect(appendOAuthRedirectParams(validation.redirectUri, {
      code, state: validation.state,
    }), 303);
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

function validationFailure(validation: AuthorizeValidationFailure, status: 303 | 307 = 307) {
  if (validation.redirectSafe && validation.redirect_uri) {
    return NextResponse.redirect(appendOAuthRedirectParams(validation.redirect_uri, {
      error: validation.error, error_description: validation.error_description, state: validation.state,
    }), status);
  }
  return htmlResponse(oauthErrorHtml(validation.error, validation.error_description), 400);
}

function htmlResponse(html: string, status = 200) {
  return new NextResponse(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      // A form-action restriction also blocks the validated external OAuth redirect in Chromium.
      // The form action is fixed on-origin, base URLs and scripts are disabled, and POST verifies HMAC.
      "Content-Security-Policy": MCP_OAUTH_CONSENT_CSP,
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
    },
  });
}

// This endpoint uses the same standalone HTML convention as oauthErrorHtml below.
function consentHtml(validation: AuthorizeValidationSuccess, query: AuthorizeQuery, csrfToken: string): string {
  const redirectHost = new URL(validation.redirectUri).host;
  const fields = Object.entries(query).filter(([, value]) => value != null)
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value!)}" />`).join("\n");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize MCP access</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem; color: #111; background: #fff; }
    h1 { font-size: 1.5rem; }
    p { line-height: 1.6; overflow-wrap: anywhere; }
    bdi { unicode-bidi: isolate; }
    button { font: inherit; padding: .75rem 1.25rem; margin: .5rem .5rem .5rem 0; cursor: pointer; }
    button:focus-visible { outline: 3px solid #174ea6; outline-offset: 3px; }
  </style>
</head>
<body><main>
  <h1>Authorize MCP access</h1>
  <p><strong>Client:</strong> <bdi>${escapeHtml(validation.clientName || validation.clientId)}</bdi></p>
  <p>Client names are supplied by the client and are not verified.</p>
  <p><strong>Redirect host:</strong> <bdi>${escapeHtml(redirectHost || "No host (application URI)")}</bdi></p>
  <p><strong>Full redirect URI:</strong> <bdi>${escapeHtml(validation.redirectUri)}</bdi></p>
  <p>${escapeHtml(mcpOAuthConsentAccess())}</p>
  <p>Approve only if you trust this client and recognize the redirect destination.</p>
  <form method="post" action="/api/oauth/authorize">
    ${fields}
    <input type="hidden" name="csrf_token" value="${escapeHtml(csrfToken)}" />
    <button type="submit" name="decision" value="deny">Deny</button>
    <button type="submit" name="decision" value="approve">Approve</button>
  </form>
</main></body>
</html>`;
}

async function loadClerkSession(): Promise<{
  userId: string | null;
  sessionId: string | null;
  publicMetadata: unknown;
}> {
  try {
    const { auth, currentUser } = await import("@clerk/nextjs/server");
    const { userId, sessionId } = await auth();
    if (!userId || !sessionId) return { userId: null, sessionId: null, publicMetadata: null };
    const user = await currentUser();
    if (!user || user.id !== userId) {
      return { userId: null, sessionId: null, publicMetadata: null };
    }
    return { userId, sessionId, publicMetadata: user.publicMetadata };
  } catch {
    return { userId: null, sessionId: null, publicMetadata: null };
  }
}

function oauthErrorHtml(error: string, description: string): string {
  const safeError = escapeHtml(error);
  const safeDesc = escapeHtml(description);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>MCP OAuth error</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 36rem; margin: 3rem auto; padding: 0 1rem; color: #111; }
    h1 { font-size: 1.25rem; }
    code { background: #f3f4f6; padding: 0.1em 0.35em; border-radius: 0.25rem; }
  </style>
</head>
<body>
  <h1>Authorization request rejected</h1>
  <p><strong>Error:</strong> <code>${safeError}</code></p>
  <p>${safeDesc}</p>
  <p>Close this window and try connecting again from your MCP client after an organizer enables MCP access for your account.</p>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
