/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * "How to connect" panel for the MCP access page (#1119).
 *
 * The toggle above this panel grants access; nothing on the page previously
 * said what to do with it, so an organizer who enabled the flag still had no
 * way to point a client at their install. docs/MCP-RBAC.md carries curl
 * examples, but a curl example is not a connection procedure and the docs are
 * not reachable from this screen.
 *
 * The endpoint is rendered from the install's own request host rather than a
 * constant, because every deployment answers on a different domain and a
 * hardcoded example would be wrong for all but one of them.
 */
export function McpConnectInstructions({ endpoint }: { endpoint: string }) {
  return (
    <section className="mt-10 rounded-lg border border-gray-700 bg-gray-900/40 p-5">
      <h2 className="text-lg font-semibold text-white">Connect a client</h2>
      <p className="mt-1 text-sm text-gray-400">
        This install answers MCP requests at{' '}
        <code className="text-blue-300">{endpoint}</code> over JSON-RPC 2.0.
        Access is rate-limited to 60 requests per minute per principal, and
        every call is written to the audit log.
      </p>

      <h3 className="mt-5 text-sm font-semibold text-gray-200">
        Claude Code (machine API key)
      </h3>
      <p className="mt-1 text-sm text-gray-400">
        Use an API key that carries the <code className="text-blue-300">mcp</code>{' '}
        scope. Its capabilities come from the key&apos;s{' '}
        <code className="text-blue-300">mcpRole</code> — a key with no role is
        read-only.
      </p>
      <pre className="mt-2 overflow-x-auto rounded-md border border-gray-700 bg-black/50 p-3 text-xs text-gray-200">
        <code>{`export COS_API_KEY=…            # your cos_ key, kept out of shell history
claude mcp add --transport http conference-os ${endpoint} \\
  --header "Authorization: Bearer \${COS_API_KEY}"`}</code>
      </pre>

      <h3 className="mt-5 text-sm font-semibold text-gray-200">
        Verify the connection
      </h3>
      <pre className="mt-2 overflow-x-auto rounded-md border border-gray-700 bg-black/50 p-3 text-xs text-gray-200">
        <code>{`curl -s ${endpoint} \\
  -H "Authorization: Bearer \${COS_API_KEY}" \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`}</code>
      </pre>
      <p className="mt-2 text-sm text-gray-400">
        A successful call returns the tool list your principal is allowed to
        use. An empty or short list usually means the key lacks{' '}
        <code className="text-blue-300">mcpRole</code>, not that the connection
        failed.
      </p>

      <h3 className="mt-5 text-sm font-semibold text-gray-200">
        People (Clerk session or OAuth)
      </h3>
      <p className="mt-1 text-sm text-gray-400">
        Someone toggled on above authenticates with their own Clerk session
        cookie or OAuth JWT — no shared secret, and the audit log records a
        person rather than a key. They receive{' '}
        <strong className="font-medium text-gray-300">content-only</strong>{' '}
        tools; system tools such as minting API keys remain machine-key only,
        regardless of site role.
      </p>

      <p className="mt-5 text-xs text-gray-500">
        Keys are for CI and integrations; people are for accountability. Turning
        someone&apos;s toggle off revokes MCP access immediately and leaves
        normal login untouched.
      </p>
    </section>
  );
}
