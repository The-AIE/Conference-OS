/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import { headers } from "next/headers";
import Link from "next/link";
import { requireAuthorized } from "@/lib/authz";
import { listMcpAccessUsers } from "@/lib/mcp-admin-users";
import { McpAccessClient } from "./mcp-access-client";
import { McpConnectInstructions } from "./connect-instructions";

export const metadata = {
  title: "MCP admin access",
  robots: { index: false, follow: false },
};

/**
 * Per-person mcpAdmin toggle (issue #59 / B17). Stored on Clerk
 * publicMetadata — no schema. Off by default; turning off revokes OAuth MCP
 * content-admin tools immediately while leaving normal login intact.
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

  const listed = await listMcpAccessUsers();
  const users = listed.ok ? listed.users : [];
  const listError = listed.ok ? null : listed.error;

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
          Grant or revoke the per-person{" "}
          <code className="text-blue-300">publicMetadata.mcpAdmin</code> flag.
          When enabled, that person can call{" "}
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

      {listError ? (
        <p
          className="mb-4 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200"
          role="alert"
        >
          {listError}
        </p>
      ) : null}

      <McpAccessClient users={users} />

      <McpConnectInstructions endpoint={mcpEndpoint} />
    </div>
  );
}
