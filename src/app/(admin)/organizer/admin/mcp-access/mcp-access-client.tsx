"use client";

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { McpAccessUserRow } from "@/lib/mcp-admin-users";
import { toggleMcpAdminAction } from "./actions";

export function McpAccessClient({ users: initial }: { users: McpAccessUserRow[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [rows, setRows] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  async function handleToggle(row: McpAccessUserRow) {
    setError(null);
    setMessage(null);
    setBusyId(row.id);
    const next = !row.mcpAdmin;
    const result = await toggleMcpAdminAction(row.id, next);
    setBusyId(null);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setRows((prev) =>
      prev.map((r) => (r.id === row.id ? { ...r, mcpAdmin: result.user.mcpAdmin } : r))
    );
    setMessage(
      next
        ? `Enabled MCP admin for ${result.user.email ?? result.user.id}.`
        : `Disabled MCP admin for ${result.user.email ?? result.user.id}.`
    );
    startTransition(() => router.refresh());
  }

  return (
    <div className="space-y-4">
      {error ? (
        <p className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200" role="alert">
          {error}
        </p>
      ) : null}
      {message ? (
        <p className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200" role="status">
          {message}
        </p>
      ) : null}

      <div className="overflow-x-auto rounded-xl border border-gray-700">
        <table className="min-w-full divide-y divide-gray-700 text-left text-sm">
          <thead className="bg-gray-900/80 text-xs uppercase tracking-wide text-gray-400">
            <tr>
              <th scope="col" className="px-4 py-3 font-semibold">
                Person
              </th>
              <th scope="col" className="px-4 py-3 font-semibold">
                Role
              </th>
              <th scope="col" className="px-4 py-3 font-semibold">
                MCP admin
              </th>
              <th scope="col" className="px-4 py-3 font-semibold">
                Action
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-800 bg-gray-900/40">
            {rows.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-gray-400">
                  No Clerk users found.
                </td>
              </tr>
            ) : (
              rows.map((row) => {
                const name = [row.firstName, row.lastName].filter(Boolean).join(" ");
                const label = name || row.email || row.id;
                const isBusy = busyId === row.id || pending;
                return (
                  <tr key={row.id}>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        {row.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={row.imageUrl}
                            alt=""
                            className="h-8 w-8 rounded-full bg-gray-800"
                          />
                        ) : (
                          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gray-800 text-xs text-gray-400">
                            {(label[0] ?? "?").toUpperCase()}
                          </span>
                        )}
                        <div>
                          <div className="font-medium text-white">{label}</div>
                          {row.email && name ? (
                            <div className="text-xs text-gray-400">{row.email}</div>
                          ) : null}
                          <div className="font-mono text-[10px] text-gray-600">{row.id}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="rounded-full bg-gray-800 px-2 py-0.5 text-xs text-gray-300">
                        {row.role ?? "—"}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {row.mcpAdmin ? (
                        <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-200">
                          On
                        </span>
                      ) : (
                        <span className="rounded-full border border-gray-600 bg-gray-800 px-2.5 py-0.5 text-xs font-semibold text-gray-400">
                          Off
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleToggle(row)}
                        className={
                          row.mcpAdmin
                            ? "rounded-md border border-gray-600 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-800 disabled:opacity-50"
                            : "rounded-md border border-blue-600/50 bg-blue-600/20 px-3 py-1.5 text-xs font-medium text-blue-100 hover:bg-blue-600/30 disabled:opacity-50"
                        }
                      >
                        {isBusy
                          ? "Saving…"
                          : row.mcpAdmin
                            ? "Disable MCP admin"
                            : "Enable MCP admin"}
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
