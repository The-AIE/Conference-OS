/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = "force-dynamic";

import { headers } from "next/headers";
import Link from "next/link";
import { requireAuthorized } from "@/lib/authz";
import { listMcpOAuthConnections } from "@/lib/mcp-oauth-connections";
import { currentMcpOAuthAccessTokenTtl } from "@/lib/mcp-oauth";
import { MCP_OAUTH_CODE_TTL_MS, formatDuration } from "@/lib/mcp-oauth-ttl";
import { McpConnectInstructions } from "./connect-instructions";
import { McpConnections } from "./connections";

export const metadata = {
  title: "MCP admin access",
  robots: { index: false, follow: false },
};

/**
 * MCP access (issue #59 / B17). The per-person `publicMetadata.mcpAdmin`
 * toggle lives in Site Admin → Users & roles, which lists everyone with
 * access (this page used to show only the 200 most recently created
 * accounts). This page keeps the client connection instructions.
 */
export default async function McpAccessAdminPage() {
  await requireAuthorized("organizer:admin");

  // Render the endpoint from the install's own host: every deployment answers
  // on a different domain, so a constant would be wrong everywhere but one.
  // x-forwarded-host wins because custom-domain installs are rewritten
  // upstream (see rewriteCustomDomainHost in src/middleware.ts).
  const requestHeaders = await headers();
  const host =
    requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host") ?? "";
  const proto = host.startsWith("localhost") ? "http" : "https";
  const mcpEndpoint = host ? `${proto}://${host}/api/mcp` : "/api/mcp";

  const [connections, lifetime] = await Promise.all([
    listMcpOAuthConnections(),
    currentMcpOAuthAccessTokenTtl(),
  ]);
  const accessTokenLifetime = formatDuration(lifetime.ms);
  // The setting is stored in hours; the page edits whole days.
  const settingDays =
    lifetime.source === "setting" && lifetime.settingHours !== null
      ? Math.round(lifetime.settingHours / 24)
      : null;

  return (
    <div>
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
          <Link href="/organizer/admin" className="hover:text-blue-300">
            Site administration
          </Link>
          <span className="mx-2 text-gray-600">/</span>
          MCP access
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">MCP admin access</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          A person with MCP access can call{" "}
          <code className="text-blue-300">POST /api/mcp</code> with their Clerk
          session or OAuth JWT and use{" "}
          <strong className="font-medium text-gray-300">content-only</strong>{" "}
          event-admin tools (schedule, speakers, FAQ, etc.). System tools such as
          minting API keys stay on machine API keys only. See{" "}
          <Link href="/organizer/docs" className="text-blue-400 hover:underline">
            MCP capability reference
          </Link>{" "}
          and <code className="text-blue-300">docs/MCP-RBAC.md</code>.
        </p>
      </div>

      <section
        aria-labelledby="mcp-who-heading"
        className="rounded-lg border border-gray-700 bg-gray-800/60 p-5"
      >
        <h2 id="mcp-who-heading" className="text-lg font-semibold text-white">
          Who has MCP access
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-gray-400">
          Turn MCP access on or off in the MCP column of Users &amp; roles. That
          page lists everyone with access and can search any account. Access is
          off by default, and turning it off revokes MCP tools immediately while
          leaving normal login intact.
        </p>
        <Link
          href="/organizer/admin/users"
          className="mt-3 inline-flex min-h-11 items-center rounded-md bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900"
        >
          Open Users &amp; roles
        </Link>
      </section>

      <McpConnections
        connections={connections}
        accessTokenLifetime={accessTokenLifetime}
        lifetimeSource={lifetime.source}
        settingDays={settingDays}
        signInWindow={formatDuration(MCP_OAUTH_CODE_TTL_MS)}
      />

      <McpConnectInstructions
        endpoint={mcpEndpoint}
        accessTokenLifetime={accessTokenLifetime}
      />
    </div>
  );
}
