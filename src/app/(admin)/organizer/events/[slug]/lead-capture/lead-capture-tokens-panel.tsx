/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  issueBoothStaffTokenAction,
  revokeBoothStaffTokenAction,
} from "./actions";

type SponsorOption = {
  id: string;
  companyName: string;
  tierName: string;
};

type TokenRow = {
  id: string;
  eventSponsorId: string;
  sponsorCompanyName: string;
  displayLabel: string;
  issuedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  deviceBound: boolean;
  status: "active" | "expired" | "revoked";
};

export default function LeadCaptureTokensPanel({
  slug,
  readOnly,
  sponsors,
  tokens,
}: {
  slug: string;
  readOnly: boolean;
  sponsors: SponsorOption[];
  tokens: TokenRow[];
}) {
  const router = useRouter();
  const [eventSponsorId, setEventSponsorId] = useState(sponsors[0]?.id ?? "");
  const [ttlHours, setTtlHours] = useState("24");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issuedOnce, setIssuedOnce] = useState<{
    rawToken: string;
    displayLabel: string;
    expiresAt: string;
  } | null>(null);

  const issue = async () => {
    if (readOnly || !eventSponsorId) return;
    setBusy(true);
    setError(null);
    setIssuedOnce(null);
    try {
      const hours = Number.parseInt(ttlHours, 10);
      const result = await issueBoothStaffTokenAction(
        slug,
        eventSponsorId,
        Number.isFinite(hours) ? hours : 24
      );
      if (!result.success) {
        setError(result.error);
      } else {
        setIssuedOnce({
          rawToken: result.rawToken,
          displayLabel: result.token.displayLabel,
          expiresAt: result.token.expiresAt,
        });
        router.refresh();
      }
    } catch {
      setError("Failed to issue token.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (tokenId: string) => {
    if (readOnly) return;
    if (!window.confirm("Revoke this booth token? It will stop working immediately.")) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await revokeBoothStaffTokenAction(slug, tokenId);
      if (!result.success) {
        setError(result.error);
      } else {
        router.refresh();
      }
    } catch {
      setError("Failed to revoke token.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      {error && (
        <div
          className="rounded-lg border border-red-500/40 bg-red-950/40 px-4 py-3 text-sm text-red-200"
          role="alert"
        >
          {error}
        </div>
      )}

      {issuedOnce && (
        <div className="rounded-lg border border-amber-500/50 bg-amber-950/40 px-4 py-4">
          <p className="font-semibold text-amber-100">
            Copy this token now — it will not be shown again
          </p>
          <p className="mt-1 text-xs text-amber-200/80">
            Label {issuedOnce.displayLabel} · expires{" "}
            {new Date(issuedOnce.expiresAt).toLocaleString()}
          </p>
          <code className="mt-3 block break-all rounded bg-black/40 p-3 font-mono text-sm text-amber-50">
            {issuedOnce.rawToken}
          </code>
          <button
            type="button"
            className="mt-3 rounded bg-amber-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-500"
            onClick={() => {
              void navigator.clipboard?.writeText(issuedOnce.rawToken);
            }}
          >
            Copy to clipboard
          </button>
        </div>
      )}

      <section className="rounded-xl border border-gray-700 bg-gray-800/60 p-5">
        <h2 className="text-lg font-semibold">Issue token</h2>
        <p className="mt-1 text-sm text-gray-400">
          Organizer-only. Scoped to one event sponsor. Default lifetime 24
          hours. The raw secret is shown once; only a hash is stored.
        </p>

        {sponsors.length === 0 ? (
          <p className="mt-4 text-sm text-gray-400">
            Add an event sponsor on the Sponsors page before issuing a token.
          </p>
        ) : (
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="flex flex-1 flex-col gap-1 text-sm">
              <span className="text-gray-300">Sponsor</span>
              <select
                className="rounded-md border border-gray-600 bg-gray-900 px-3 py-2"
                value={eventSponsorId}
                disabled={readOnly || busy}
                onChange={(e) => setEventSponsorId(e.target.value)}
              >
                {sponsors.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.companyName} ({s.tierName})
                  </option>
                ))}
              </select>
            </label>
            <label className="flex w-full flex-col gap-1 text-sm sm:w-32">
              <span className="text-gray-300">TTL (hours)</span>
              <input
                type="number"
                min={1}
                max={168}
                className="rounded-md border border-gray-600 bg-gray-900 px-3 py-2"
                value={ttlHours}
                disabled={readOnly || busy}
                onChange={(e) => setTtlHours(e.target.value)}
              />
            </label>
            <button
              type="button"
              disabled={readOnly || busy || !eventSponsorId}
              onClick={() => void issue()}
              className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? "Working…" : "Issue token"}
            </button>
          </div>
        )}
        {readOnly && (
          <p className="mt-3 text-sm text-amber-200/90">
            Demo preview is read-only — sign in as an organizer to issue tokens.
          </p>
        )}
      </section>

      <section className="rounded-xl border border-gray-700 bg-gray-800/60 p-5">
        <h2 className="text-lg font-semibold">Issued tokens</h2>
        <p className="mt-1 text-sm text-gray-400">
          Labels are a short hash prefix for identification only — not the
          credential.
        </p>
        {tokens.length === 0 ? (
          <p className="mt-4 text-sm text-gray-400">No tokens issued yet.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="border-b border-gray-600 text-gray-400">
                <tr>
                  <th className="px-2 py-2 font-medium">Label</th>
                  <th className="px-2 py-2 font-medium">Sponsor</th>
                  <th className="px-2 py-2 font-medium">Status</th>
                  <th className="px-2 py-2 font-medium">Device</th>
                  <th className="px-2 py-2 font-medium">Expires</th>
                  <th className="px-2 py-2 font-medium">Last used</th>
                  <th className="px-2 py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {tokens.map((t) => (
                  <tr key={t.id} className="border-b border-gray-700/80">
                    <td className="px-2 py-2 font-mono text-xs">
                      {t.displayLabel}
                    </td>
                    <td className="px-2 py-2">{t.sponsorCompanyName}</td>
                    <td className="px-2 py-2 capitalize">{t.status}</td>
                    <td className="px-2 py-2">
                      {t.deviceBound ? "Bound" : "Unclaimed"}
                    </td>
                    <td className="px-2 py-2 text-gray-300">
                      {new Date(t.expiresAt).toLocaleString()}
                    </td>
                    <td className="px-2 py-2 text-gray-300">
                      {t.lastUsedAt
                        ? new Date(t.lastUsedAt).toLocaleString()
                        : "—"}
                    </td>
                    <td className="px-2 py-2 text-right">
                      {t.status === "active" && !readOnly && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void revoke(t.id)}
                          className="rounded border border-red-500/50 px-2 py-1 text-xs text-red-200 hover:bg-red-950/50 disabled:opacity-50"
                        >
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
