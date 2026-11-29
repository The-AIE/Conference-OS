/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { McpOAuthConnection } from "@/lib/mcp-oauth-connections";
import {
  MCP_OAUTH_ACCESS_TOKEN_TTL_ENV,
  formatTimeLeft,
  type AccessTokenTtlSource,
} from "@/lib/mcp-oauth-ttl";
import {
  RevokeConnectionButton,
  SignInLifetimeForm,
  SignOutEverywhereButton,
} from "./connection-controls";

const SOURCE_LABEL: Record<AccessTokenTtlSource, string> = {
  setting: "set on this page",
  environment: `from the ${MCP_OAUTH_ACCESS_TOKEN_TTL_ENV} environment variable`,
  default: "the default",
};

/**
 * Show the configured connector lifetime and current sign-ins. A connector signs in once and stays
 * signed in for that lifetime. Revocation or disabling MCP access stops it on its next call,
 * even before the sign-in lifetime ends.
 */
export function McpConnections({
  connections,
  accessTokenLifetime,
  lifetimeSource,
  settingDays,
  signInWindow,
}: {
  connections: McpOAuthConnection[];
  accessTokenLifetime: string;
  lifetimeSource: AccessTokenTtlSource;
  settingDays: number | null;
  signInWindow: string;
}) {
  // One "Sign out everywhere" per person, on their first active row.
  const firstActiveRowFor = new Map<string, string>();
  for (const c of connections) {
    if (c.status === "active" && !firstActiveRowFor.has(c.personId)) {
      firstActiveRowFor.set(c.personId, c.id);
    }
  }

  return (
    <section
      aria-labelledby="mcp-lifetimes-heading"
      className="mt-10 rounded-lg border border-gray-700 bg-gray-800/60 p-5"
    >
      <h2 id="mcp-lifetimes-heading" className="text-lg font-semibold text-white">
        Sign-in lifetime
      </h2>
      <dl className="mt-3 grid max-w-2xl grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
        <dt className="text-gray-400">Stay signed in</dt>
        <dd className="text-gray-200">
          {accessTokenLifetime}{" "}
          <span className="text-gray-500">({SOURCE_LABEL[lifetimeSource]})</span>
        </dd>
        <dt className="text-gray-400">Finish signing in within</dt>
        <dd className="text-gray-200">{signInWindow}</dd>
      </dl>
      <p className="mt-2 max-w-2xl text-sm text-gray-400">
        A Claude or ChatGPT app signs in once and stays signed in for this long.
        Access is still checked on every call: turning off someone&apos;s MCP
        access in Users &amp; roles, or revoking a sign-in below, stops it within
        a minute. Turning off MCP access works for every sign-in a person has,
        including any not listed here. A longer lifetime means a lost token
        stays usable longer, so revoke sign-ins you don&apos;t recognize.
      </p>
      <SignInLifetimeForm settingDays={settingDays} />

      <h3 className="mt-6 text-sm font-semibold text-gray-200">Sign-ins</h3>
      {connections.length === 0 ? (
        <p className="mt-1 text-sm text-gray-400">
          No one has signed in to MCP from the Claude or ChatGPT apps yet.
        </p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <caption className="sr-only">MCP sign-ins</caption>
            <thead className="text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th scope="col" className="py-1 pr-4 font-medium">Person</th>
                <th scope="col" className="py-1 pr-4 font-medium">Signed in</th>
                <th scope="col" className="py-1 pr-4 font-medium">Expires</th>
                <th scope="col" className="py-1 pr-4 font-medium">Last used</th>
                <th scope="col" className="py-1 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="text-gray-300">
              {connections.map((c) => (
                <tr key={c.id} className="border-t border-gray-700 align-top">
                  <td className="py-1.5 pr-4">
                    {c.person}
                    <span className="block text-xs text-gray-500">
                      Client <code>{c.clientId}</code>
                    </span>
                  </td>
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
                  <td className="py-1.5 pr-4">
                    {c.lastUsedAt ? c.lastUsedAt.toLocaleString("en-US") : "Never"}
                    {c.unused && (
                      <span className="ml-2 rounded bg-amber-500/15 px-1.5 py-0.5 text-xs text-amber-200">
                        Unused 30+ days
                      </span>
                    )}
                  </td>
                  <td className="py-1.5">
                    {c.status === "active" && (
                      <div className="flex flex-wrap gap-2">
                        <RevokeConnectionButton id={c.id} person={`${c.person} (${c.clientId})`} />
                        {firstActiveRowFor.get(c.personId) === c.id && (
                          <SignOutEverywhereButton userId={c.personId} person={c.person} />
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
