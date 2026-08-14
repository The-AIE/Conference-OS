/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { buildSignInUrl } from "@/lib/auth-redirect";
import { isClerkConfigured } from "@/lib/auth";
import {
  appendOAuthRedirectParams,
  clerkUserHasMcpAdmin,
  issueAuthorizationCode,
  validateAuthorizeRequest,
} from "@/lib/mcp-oauth";
import { isNextControlFlowError, parseQuery } from "@/lib/api-validation";
import { errorResponseFromUnknown } from "@/lib/errors";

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
 * OAuth 2.1 authorization endpoint for MCP (#1190).
 *
 * Flow:
 * 1. Validate client_id, redirect_uri, PKCE challenge.
 * 2. If unsigned-in → redirect to Clerk sign-in, then back here.
 * 3. If signed-in without publicMetadata.mcpAdmin → OAuth error (same gate
 *    as mcp-auth.ts Clerk path).
 * 4. If mcpAdmin → issue short-lived code and redirect to client.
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

    if (!validation.ok) {
      if (validation.redirectSafe && validation.redirect_uri) {
        return NextResponse.redirect(
          appendOAuthRedirectParams(validation.redirect_uri, {
            error: validation.error,
            error_description: validation.error_description,
            state: validation.state,
          })
        );
      }
      return new NextResponse(
        oauthErrorHtml(validation.error, validation.error_description),
        {
          status: 400,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }
      );
    }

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
    if (!session.userId) {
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

    const { code } = await issueAuthorizationCode({
      clientId: validation.clientId,
      redirectUri: validation.redirectUri,
      codeChallenge: validation.codeChallenge,
      clerkUserId: session.userId,
      resource: validation.resource,
    });

    return NextResponse.redirect(
      appendOAuthRedirectParams(validation.redirectUri, {
        code,
        state: validation.state,
      })
    );
  } catch (err) {
    if (isNextControlFlowError(err)) throw err;
    return errorResponseFromUnknown(err);
  }
}

async function loadClerkSession(): Promise<{
  userId: string | null;
  publicMetadata: unknown;
}> {
  try {
    const { auth, currentUser } = await import("@clerk/nextjs/server");
    const { userId } = await auth();
    if (!userId) return { userId: null, publicMetadata: null };
    const user = await currentUser();
    if (!user || user.id !== userId) {
      return { userId: null, publicMetadata: null };
    }
    return { userId, publicMetadata: user.publicMetadata };
  } catch {
    return { userId: null, publicMetadata: null };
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
