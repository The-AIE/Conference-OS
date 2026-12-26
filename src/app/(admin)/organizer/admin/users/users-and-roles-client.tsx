"use client";

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Fragment, useRef, useState, useTransition } from "react";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  ACCESS_EVENT_ROLE_LABELS,
  accessEmailKey,
  hasAnyAccess,
  type AccessMembership,
  type AccessPersonRow,
} from "@/lib/access-directory";
import {
  addOrganizerAction,
  changeEventRoleAction,
  deletePersonAccessAction,
  previewDeletePersonAction,
  refreshAccessDirectoryAction,
  removeEventMembershipAction,
  searchAccessAction,
  setMcpAccessAction,
  setSiteAdminAction,
  type UsersAndRolesResult,
  type DeletePreviewResult,
} from "./actions";
import {
  BUTTON_BASE,
  ConfirmPanel,
  DANGER_BUTTON,
  FIELD,
  MembershipEditor,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  personLabel,
} from "./access-controls";
import { AddOrganizerForm } from "./add-organizer-form";

export type UsersAndRolesEvent = { id: string; name: string; slug: string };

type TableScope = "directory" | "search";

type PendingConfirm =
  | { scope: TableScope; kind: "grant-site-admin"; row: AccessPersonRow }
  | { scope: TableScope; kind: "revoke-site-admin"; row: AccessPersonRow }
  | {
      scope: TableScope;
      kind: "delete-person";
      row: AccessPersonRow;
      previewVersion?: string;
      access?: Extract<DeletePreviewResult, { success: true }>["access"];
    }
  | {
      scope: TableScope;
      kind: "remove-membership";
      row: AccessPersonRow;
      membership: AccessMembership;
    };

/** Only an invitation-only row is identified by its emails (case variants sent once). */
function deleteEmails(row: AccessPersonRow): string[] | undefined {
  return row.userId ? undefined : [...new Set(row.memberships.map((m) => accessEmailKey(m.email)))];
}

function EmptyCell({ label }: { label: string }) {
  return (
    <span className="text-gray-500">
      <span aria-hidden="true">—</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function UsersAndRolesClient({
  currentUserId,
  rows,
  events,
  accountsScanned,
}: {
  currentUserId: string;
  rows: AccessPersonRow[];
  events: UsersAndRolesEvent[];
  accountsScanned: number | null;
}) {
  const router = useRouter();
  const [, startRefresh] = useTransition();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [searchedFor, setSearchedFor] = useState<string | null>(null);
  const [results, setResults] = useState<AccessPersonRow[] | null>(null);
  const [searching, setSearching] = useState(false);

  const busy = busyKey !== null;

  // The search on screen; the latest asked for (still loading, or null once
  // cleared); and a counter so a slow search can't undo a newer one.
  const shownSearch = useRef<string | null>(null);
  const latestSearch = useRef<string | null>(null);
  const searchGeneration = useRef(0);
  // Counts confirm-panel changes, so a Delete preview that resolves late
  // can't open a panel for a person the operator no longer chose.
  const confirmGeneration = useRef(0);

  /** "ok" when the results now reflect the server; "stale" if superseded. */
  async function runSearch(value: string): Promise<"ok" | "failed" | "stale"> {
    const generation = ++searchGeneration.current;
    if (value.trim()) latestSearch.current = value.trim(); // an empty Find is always rejected
    setSearching(true);
    // A failed search leaves the rows on screen, so a later refresh re-runs theirs.
    const failed = (error: string) => ((latestSearch.current = shownSearch.current), setError(error), "failed" as const);
    try {
      const result = await searchAccessAction(value);
      if (generation !== searchGeneration.current) return "stale";
      if (!result.success) return failed(result.error);
      setResults(result.rows);
      setSearchedFor(value.trim());
      shownSearch.current = value.trim();
      return "ok";
    } catch {
      return generation !== searchGeneration.current ? "stale" : failed("Search failed. Try again.");
    } finally {
      if (generation === searchGeneration.current) setSearching(false);
    }
  }

  /** Re-run the latest search, not an older one on screen; on failure drop stale results. */
  async function refreshSearch(): Promise<void> {
    const current = latestSearch.current;
    if (current && (await runSearch(current)) === "failed") {
      setResults(null);
      shownSearch.current = latestSearch.current = null;
    }
  }

  async function runWrite(
    key: string,
    action: () => Promise<UsersAndRolesResult>,
    options: { refreshOnFailure?: boolean } = {}
  ): Promise<boolean> {
    confirmGeneration.current += 1;
    setBusyKey(key);
    setError(null);
    setMessage(null);
    try {
      const result = await action();
      if (!result.success) {
        setError(result.error);
        // A delete can stop part way; show what is left. Its message is the
        // only record of what was removed, so it stays if the refresh fails.
        if (options.refreshOnFailure) {
          setPending(null);
          await refreshSearch();
          setError(result.error);
          startRefresh(() => router.refresh());
        }
        return false;
      }
      setMessage(result.message);
      setPending(null);
      setEditingKey(null);
      await refreshSearch();
      startRefresh(() => router.refresh());
      return true;
    } catch {
      setError("Something went wrong, so nothing may have changed. Reload and try again.");
      // A delete can commit and still lose its response; show what's there now.
      if (options.refreshOnFailure) {
        setPending(null);
        await refreshSearch();
        setError("Something went wrong, so some access may have been removed. Check the row and try again.");
        startRefresh(() => router.refresh());
      }
      return false;
    } finally {
      setBusyKey(null);
    }
  }

  // Take the server's preview of the access as the confirm step opens, so the
  // Delete is bound to what the operator then confirms (#326).
  async function openDeleteConfirm(scope: TableScope, row: AccessPersonRow) {
    const generation = ++confirmGeneration.current;
    setPending(null);
    setBusyKey("delete-preview:" + row.key);
    setError(null); setMessage(null);
    try {
      const preview = await previewDeletePersonAction({ userId: row.userId, emails: deleteEmails(row) });
      if (generation !== confirmGeneration.current) return;
      if (!preview.success) return setError(preview.error);
      setPending({ scope, kind: "delete-person", row, previewVersion: preview.previewVersion, access: preview.access });
    } catch {
      if (generation === confirmGeneration.current) setError("Couldn't read their current access. Try again.");
    } finally {
      // Only clear the busy state this preview set, never a newer write's.
      setBusyKey((current) => (current === "delete-preview:" + row.key ? null : current));
    }
  }

  const onSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    confirmGeneration.current += 1;
    setError(null);
    setMessage(null);
    void runSearch(query);
  };

  const clearSearch = () => {
    confirmGeneration.current += 1;
    searchGeneration.current += 1;
    shownSearch.current = latestSearch.current = null;
    setSearching(false);
    setResults(null);
    setSearchedFor(null);
    setQuery("");
  };

  function renderConfirm(confirm: PendingConfirm) {
    const who = personLabel(confirm.row);
    const cancel = () => {
      confirmGeneration.current += 1;
      setPending(null);
    };
    if (confirm.kind === "grant-site-admin" || confirm.kind === "revoke-site-admin") {
      const grant = confirm.kind === "grant-site-admin";
      const key = `site:${confirm.row.userId}`;
      const otherRole =
        grant && confirm.row.siteRole && confirm.row.siteRole !== "attendee"
          ? confirm.row.siteRole
          : null;
      return (
        <ConfirmPanel
          title={grant ? `Make ${who} a site admin?` : `Revoke site admin for ${who}?`}
          confirmLabel={grant ? "Make site admin" : "Revoke site admin"}
          tone={grant ? "primary" : "danger"}
          busy={busyKey === key}
          onCancel={cancel}
          onConfirm={() =>
            void runWrite(key, () =>
              setSiteAdminAction({
                userId: confirm.row.userId ?? "",
                enabled: grant,
                confirmed: true,
              })
            )
          }
        >
          {grant
            ? "This gives full access to every event and site settings."
            : "They lose full access to every event and site settings. Their event team roles and MCP access stay as they are."}
          {otherRole ? ` It replaces their current site role (${otherRole}).` : null}
        </ConfirmPanel>
      );
    }
    if (confirm.kind === "delete-person") {
      const { row } = confirm;
      // List the access the server preview read, which is what the version binds.
      const shown = confirm.access ?? row;
      const key = `delete:${row.key}`;
      const losing: string[] = [];
      if (shown.siteAdmin) losing.push("site admin");
      if (shown.mcpAdmin) losing.push("MCP access");
      if (shown.memberships.length > 0) {
        losing.push(
          `${shown.memberships.length} event ${shown.memberships.length === 1 ? "role" : "roles"} (${shown.memberships
            .map((membership) => membership.eventName)
            .join(", ")})`
        );
      }
      return (
        <ConfirmPanel
          title={`Delete ${who} from Users & roles?`}
          confirmLabel="Delete access"
          tone="danger"
          busy={busyKey === key}
          onCancel={cancel}
          onConfirm={() =>
            void runWrite(
              key,
              () =>
                deletePersonAccessAction({
                  userId: row.userId,
                  // Only an invitation-only row is identified by its emails (its
                  // grouping keys, so case variants are sent once).
                  emails: deleteEmails(row),
                  confirmed: true,
                  previewVersion: pending?.kind === "delete-person" ? pending.previewVersion : undefined,
                }),
              { refreshOnFailure: true }
            )
          }
        >
          They lose {losing.length > 0 ? losing.join(", ") : confirm.access?.kept?.length ? "no access listed for removal" : "all management access"}.
          {confirm.access?.kept && confirm.access.kept.length > 0 && (
            <> Left in place (an unlinked invitation listed here can still be removed if this person links it to their account before Delete finishes): {confirm.access.kept.join(", ")}.</>
          )}
          Their sign-in account, registrations, and history stay, and you can add
          access back later.
        </ConfirmPanel>
      );
    }
    const { membership } = confirm;
    return (
      <ConfirmPanel
        title={`Remove ${who} from ${membership.eventName}?`}
        confirmLabel="Remove from event"
        tone="danger"
        busy={busyKey === `member:${membership.memberId}`}
        onCancel={cancel}
        onConfirm={() =>
          void runWrite(`member:${membership.memberId}`, () =>
            removeEventMembershipAction({
              eventId: membership.eventId,
              email: membership.email,
              memberId: membership.memberId,
              confirmed: true,
            }),
          // A removal can commit and still fail (its activity record), so refresh.
          { refreshOnFailure: true }
          )
        }
      >
        Their {ACCESS_EVENT_ROLE_LABELS[membership.role]} access to this event ends
        now. You can add them again later.
      </ConfirmPanel>
    );
  }

  function renderMembership(scope: TableScope, row: AccessPersonRow, membership: AccessMembership) {
    const who = personLabel(row);
    const editKey = `${scope}:${membership.memberId}`;
    return (
      <li key={membership.memberId} className="flex flex-wrap items-center gap-2">
        <span className="rounded-full border border-gray-600 bg-gray-800 px-2.5 py-1 text-xs text-gray-200">
          {membership.eventName} · {ACCESS_EVENT_ROLE_LABELS[membership.role]}
        </span>
        {editingKey === editKey ? (
          <MembershipEditor
            membership={membership}
            who={who}
            busy={busy}
            onCancel={() => setEditingKey(null)}
            onSave={(role) =>
              void runWrite(`member:${membership.memberId}`, () =>
                changeEventRoleAction({
                  eventId: membership.eventId,
                  email: membership.email,
                  memberId: membership.memberId,
                  role,
                })
              )
            }
            onRemove={() => {
              confirmGeneration.current += 1;
              setPending({ scope, kind: "remove-membership", row, membership });
            }}
          />
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              confirmGeneration.current += 1;
              setPending(null);
              setEditingKey(editKey);
            }}
            aria-label={`Change ${who}'s access to ${membership.eventName}`}
            className={SECONDARY_BUTTON}
          >
            Change
          </button>
        )}
      </li>
    );
  }

  function renderRow(scope: TableScope, row: AccessPersonRow) {
    const who = personLabel(row);
    const isSelf = Boolean(row.userId) && row.userId === currentUserId;
    const confirm =
      pending && pending.scope === scope && pending.row.key === row.key ? pending : null;
    const canEditAccount = row.hasAccount && Boolean(row.userId);
    const canDelete = !isSelf && hasAnyAccess(row);
    const openSiteConfirm = (kind: "grant-site-admin" | "revoke-site-admin") => {
      confirmGeneration.current += 1;
      setEditingKey(null);
      setPending({ scope, kind, row });
    };

    return (
      <Fragment key={row.key}>
        <tr className="align-top">
          <th scope="row" className="px-4 py-3 text-left font-normal">
            <div className="font-medium text-white">{who}</div>
            {row.name && row.email ? (
              <div className="text-xs text-gray-400">{row.email}</div>
            ) : null}
            {isSelf ? (
              <span className="mt-1 inline-block rounded-full bg-blue-600/20 px-2 py-0.5 text-xs text-blue-200">
                You
              </span>
            ) : null}
            {!row.hasAccount && !row.accountMissing ? (
              <div className="mt-1 text-xs text-amber-300">Invited, hasn&apos;t signed in yet</div>
            ) : null}
            {row.accountMissing ? (
              <div className="mt-1 text-xs text-amber-300">Account not found</div>
            ) : null}
            {canDelete ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setEditingKey(null);
                  void openDeleteConfirm(scope, row);
                }}
                aria-label={`Delete ${who} from Users & roles`}
                className={`mt-2 ${DANGER_BUTTON}`}
              >
                Delete
              </button>
            ) : null}
          </th>
          <td className="px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              {row.siteAdmin ? (
                <span className="rounded-full border border-blue-500/40 bg-blue-600/15 px-2.5 py-0.5 text-xs font-medium text-blue-100">
                  Admin
                </span>
              ) : (
                <EmptyCell label="Not a site admin" />
              )}
              {canEditAccount && row.siteAdmin && !isSelf ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => openSiteConfirm("revoke-site-admin")}
                  aria-label={`Revoke site admin for ${who}`}
                  className={SECONDARY_BUTTON}
                >
                  Revoke
                </button>
              ) : null}
              {canEditAccount && !row.siteAdmin ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => openSiteConfirm("grant-site-admin")}
                  aria-label={`Make ${who} a site admin`}
                  className={SECONDARY_BUTTON}
                >
                  Make admin
                </button>
              ) : null}
            </div>
          </td>
          <td className="px-4 py-3">
            {row.memberships.length === 0 ? (
              <EmptyCell label="No event roles" />
            ) : (
              <ul className="space-y-2">
                {row.memberships.map((membership) =>
                  renderMembership(scope, row, membership)
                )}
              </ul>
            )}
          </td>
          <td className="px-4 py-3">
            {canEditAccount ? (
              <button
                type="button"
                role="switch"
                aria-checked={row.mcpAdmin}
                aria-label={`MCP access for ${who}`}
                disabled={busy}
                onClick={() =>
                  void runWrite(`mcp:${row.userId}`, () =>
                    setMcpAccessAction({ userId: row.userId ?? "", enabled: !row.mcpAdmin })
                  )
                }
                className={`${BUTTON_BASE} min-w-[4.5rem] border ${
                  row.mcpAdmin
                    ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25"
                    : "border-gray-600 bg-gray-800 text-gray-300 hover:bg-gray-700"
                }`}
              >
                {busyKey === `mcp:${row.userId}` ? "Saving…" : row.mcpAdmin ? "On" : "Off"}
              </button>
            ) : (
              <span className="text-xs text-gray-500">
                Off<span className="sr-only"> — needs an account first</span>
              </span>
            )}
          </td>
        </tr>
        {confirm ? (
          <tr>
            <td colSpan={4} className="px-4 pb-4">
              {renderConfirm(confirm)}
            </td>
          </tr>
        ) : null}
      </Fragment>
    );
  }

  function renderTable(
    scope: TableScope,
    tableRows: AccessPersonRow[],
    labelledBy: string,
    emptyText: string
  ) {
    return (
      <div className="overflow-x-auto rounded-xl border border-gray-700">
        <table
          aria-labelledby={labelledBy}
          className="min-w-full divide-y divide-gray-700 text-left text-sm"
        >
          <thead className="bg-gray-900/80 text-xs uppercase tracking-wide text-gray-400">
            <tr>
              {["Person", "Site", "Events", "MCP"].map((column) => (
                <th key={column} scope="col" className="px-4 py-3 font-semibold">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-800 bg-gray-900/40">
            {tableRows.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-gray-400">
                  {emptyText}
                </td>
              </tr>
            ) : (
              tableRows.map((row) => renderRow(scope, row))
            )}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {error ? (
        <p
          role="alert"
          className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200"
        >
          {error}
        </p>
      ) : null}
      {message ? (
        <p
          role="status"
          className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200"
        >
          {message}
        </p>
      ) : null}

      <section aria-labelledby="users-search-heading" className="space-y-3">
        <h2 id="users-search-heading" className="sr-only">
          Find a person
        </h2>
        <form role="search" onSubmit={onSearch} className="flex flex-wrap items-end gap-3">
          <div className="min-w-[16rem] flex-1">
            <label htmlFor="users-search" className="text-xs font-medium text-gray-400">
              Search by email or name
            </label>
            <input
              id="users-search"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="search by email or name…"
              autoComplete="off"
              maxLength={100}
              className={`mt-1 w-full ${FIELD}`}
            />
          </div>
          <button type="submit" disabled={searching} className={PRIMARY_BUTTON}>
            {searching ? "Finding…" : "Find"}
          </button>
        </form>

        {results !== null ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="users-search-results-heading" className="text-sm font-semibold text-gray-200">
                Matches for “{searchedFor}”
              </h3>
              <button type="button" onClick={clearSearch} className={SECONDARY_BUTTON}>
                Clear search
              </button>
            </div>
            {renderTable(
              "search",
              results,
              "users-search-results-heading",
              "No accounts match. Someone who hasn't signed up yet can still get event access under Add organizer."
            )}
          </div>
        ) : null}
      </section>

      <section aria-labelledby="users-access-heading" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="users-access-heading" className="text-lg font-semibold text-white">
              People with access
            </h2>
            <p className="text-sm text-gray-400">
              {rows.length} {rows.length === 1 ? "person" : "people"}
              {accountsScanned !== null
                ? ` · site admin and MCP access checked across all ${accountsScanned.toLocaleString("en-US")} accounts`
                : ""}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runWrite("refresh", () => refreshAccessDirectoryAction())}
            className={SECONDARY_BUTTON}
          >
            {busyKey === "refresh" ? "Rescanning…" : "Rescan accounts"}
          </button>
        </div>
        {renderTable("directory", rows, "users-access-heading", "No one has access yet.")}
      </section>

      <AddOrganizerForm
        events={events}
        busy={busy}
        saving={busyKey === "add"}
        onSubmit={(input) => runWrite("add", () => addOrganizerAction(input))}
      />
    </div>
  );
}
