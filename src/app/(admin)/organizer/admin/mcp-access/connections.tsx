/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { McpOAuthConnection } from "@/lib/mcp-oauth-connections";
import {
  MCP_OAUTH_ACCESS_TOKEN_TTL_ENV,
  MCP_OAUTH_ACCESS_TOKEN_TTL_MAX_HOURS,
  MCP_OAUTH_ACCESS_TOKEN_TTL_MIN_HOURS,
} from "@/lib/mcp-oauth-ttl";
import { formatTimeLeft } from "@/lib/mcp-oauth-ttl";

/**
 * Sign-in lifetimes and the sign-ins currently on file. A client that shows
 * "Needs authentication" about once a day is usually this timeout, not a fault,
 * so the numbers are shown next to the toggle that grants access.
 */
export function McpConnections({
  connections,
  accessTokenLifetime,
  signInWindow,
}: {
  connections: McpOAuthConnection[];
  accessTokenLifetime: string;
  signInWindow: string;
}) {
  return (
    <section
      aria-labelledby="mcp-lifetimes-heading"
      className="mt-10 rounded-lg border border-gray-700 bg-gray-800/60 p-5"
    >
      <h2 id="mcp-lifetimes-heading" className="text-lg font-semibold text-white">
        Sign-in lifetimes
      </h2>
      <dl className="mt-3 grid max-w-2xl grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
        <dt className="text-gray-400">Stay signed in</dt>
        <dd className="text-gray-200">{accessTokenLifetime}</dd>
        <dt className="text-gray-400">Finish signing in within</dt>
        <dd className="text-gray-200">{signInWindow}</dd>
      </dl>
      <p className="mt-2 max-w-2xl text-sm text-gray-400">
        There is no automatic renewal yet, so a connected client asks you to
        sign in again each time {accessTokenLifetime} pass. A developer can
        change this with the{' '}
        <code className="text-blue-300">{MCP_OAUTH_ACCESS_TOKEN_TTL_ENV}</code>{' '}
        environment variable ({MCP_OAUTH_ACCESS_TOKEN_TTL_MIN_HOURS}&ndash;
        {MCP_OAUTH_ACCESS_TOKEN_TTL_MAX_HOURS} hours); it applies to new
        sign-ins only. A longer lifetime means a lost token stays valid longer.
      </p>

      <h3 className="mt-5 text-sm font-semibold text-gray-200">
        Recent sign-ins
      </h3>
      {connections.length === 0 ? (
        <p className="mt-1 text-sm text-gray-400">
          No one has signed in to MCP from the Claude or ChatGPT apps yet.
        </p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <caption className="sr-only">Recent MCP sign-ins</caption>
            <thead className="text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th scope="col" className="py-1 pr-4 font-medium">Person</th>
                <th scope="col" className="py-1 pr-4 font-medium">Signed in</th>
                <th scope="col" className="py-1 pr-4 font-medium">Expires</th>
                <th scope="col" className="py-1 font-medium">Last used</th>
              </tr>
            </thead>
            <tbody className="text-gray-300">
              {connections.map((c) => {
                return (
                  <tr key={c.id} className="border-t border-gray-700">
                    <td className="py-1.5 pr-4">{c.person}</td>
                    <td className="py-1.5 pr-4">
                      <time dateTime={c.createdAt.toISOString()}>
                        {c.createdAt.toLocaleString("en-US")}
                      </time>
                    </td>
                    <td className="py-1.5 pr-4">
                      {c.status === "revoked"
                        ? "Revoked"
                        : c.timeLeftMs !== null
                          ? formatTimeLeft(c.timeLeftMs)
                          : "No expiry"}
                    </td>
                    <td className="py-1.5">
                      {c.lastUsedAt
                        ? c.lastUsedAt.toLocaleString("en-US")
                        : "Never"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
