"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import type { InstallUpdateStatus } from "@/lib/install-updates";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState, useTransition } from "react";
import { loadInstallUpdateStatus, requestInstallUpdate } from "./actions";

const POLL_MS = 4000;
const POLL_GIVE_UP_MS = 15 * 60 * 1000;

function stateBanner(status: InstallUpdateStatus): {
  className: string;
  title: string;
  body: string;
  icon: "ok" | "warn" | "err" | "busy";
} {
  switch (status.state) {
    case "up_to_date":
      return {
        className: "border-emerald-700/50 bg-emerald-950/30 text-emerald-100",
        title: "Up to date",
        body: "This install is running the blessed release. There is no update available.",
        icon: "ok",
      };
    case "update_available":
      if (status.schemaChangeBlocked) {
        return {
          className: "border-amber-700/50 bg-amber-950/30 text-amber-100",
          title: "Database change — apply manually",
          body:
            status.promoteBlockedReason ??
            "This update includes a database change and must be applied manually.",
          icon: "warn",
        };
      }
      return {
        className: "border-amber-700/50 bg-amber-950/30 text-amber-100",
        title: "Update available",
        body: status.skew.ageLabel
          ? `This install is ${status.skew.ageLabel} behind the blessed release.`
          : "A newer blessed release is ready to apply.",
        icon: "warn",
      };
    case "building":
      if (status.statusUnknown) {
        return {
          className: "border-amber-700/50 bg-amber-950/30 text-amber-100",
          title: "Status unknown",
          body:
            status.failureMessage ??
            "This panel cannot confirm the Production deploy. Check Vercel directly. The previous version keeps serving until a Production deploy is READY.",
          icon: "warn",
        };
      }
      return {
        className: "border-blue-700/50 bg-blue-950/30 text-blue-100",
        title: "Update in progress",
        body: "Vercel is building the new version. This install keeps serving the previous version until the Production deploy is READY. You can leave this page and come back — progress is recovered from the pin branch and Vercel, not from this browser tab.",
        icon: "busy",
      };
    case "failed":
      return {
        className: "border-red-700/60 bg-red-950/40 text-red-100",
        title: "Update did not go live",
        body:
          status.failureMessage ??
          "The update failed. The previous version is still serving.",
        icon: "err",
      };
    case "canonical":
      return {
        className: "border-gray-700 bg-gray-900/40 text-gray-300",
        title: "Canonical release",
        body:
          status.promoteBlockedReason ??
          "This deployment is the canonical release pointer, not a customer pin.",
        icon: "warn",
      };
    case "not_pinned":
      return {
        className: "border-gray-700 bg-gray-900/40 text-gray-300",
        title: "Not a pinned install",
        body:
          status.promoteBlockedReason ??
          "This install is not pin-promoted.",
        icon: "warn",
      };
    default:
      return {
        className: "border-gray-700 bg-gray-900/40 text-gray-300",
        title: "Cannot check for updates",
        body:
          status.promoteBlockedReason ??
          "GitHub is not configured on this deployment, so the blessed release cannot be compared.",
        icon: "warn",
      };
  }
}

function StateIcon({ kind }: { kind: "ok" | "warn" | "err" | "busy" }) {
  const className = "mt-0.5 h-5 w-5 shrink-0";
  if (kind === "ok") {
    return <CheckCircle2 className={`${className} text-emerald-300`} aria-hidden={true} />;
  }
  if (kind === "busy") {
    return <Loader2 className={`${className} animate-spin text-blue-300`} aria-hidden={true} />;
  }
  if (kind === "err") {
    return <AlertTriangle className={`${className} text-red-300`} aria-hidden={true} />;
  }
  return <AlertTriangle className={`${className} text-amber-300`} aria-hidden={true} />;
}

function VersionCard({
  label,
  sha,
  date,
  hint,
}: {
  label: string;
  sha: string | null;
  date: string | null;
  hint?: string;
}) {
  return (
    <div className="rounded-lg border border-gray-700 bg-gray-800/60 p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">
        {label}
      </p>
      <p className="mt-2 break-all font-mono text-lg text-white" data-updates-field={label}>
        {sha ?? "Not available"}
      </p>
      {date ? (
        <p className="mt-1 text-sm text-gray-400">
          <time dateTime={date}>{new Date(date).toLocaleString()}</time>
        </p>
      ) : null}
      {hint ? <p className="mt-1 text-xs text-gray-500">{hint}</p> : null}
    </div>
  );
}

export default function UpdatesClient({
  initialStatus,
}: {
  initialStatus: InstallUpdateStatus;
}) {
  const [status, setStatus] = useState(initialStatus);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [pollStartedAt] = useState(() => Date.now());
  const [pollGaveUp, setPollGaveUp] = useState(false);

  const refresh = useCallback(async () => {
    const result = await loadInstallUpdateStatus();
    if (result.ok) {
      setStatus(result.status);
      setError(null);
    } else {
      setError(result.error);
    }
  }, []);

  useEffect(() => {
    if (status.state !== "building" || status.statusUnknown || pollGaveUp) return;
    const id = window.setInterval(() => {
      if (Date.now() - pollStartedAt >= POLL_GIVE_UP_MS) {
        setPollGaveUp(true);
        return;
      }
      void refresh();
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [status.state, status.statusUnknown, pollGaveUp, pollStartedAt, refresh]);

  function handleUpdate() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await requestInstallUpdate();
        if (!result.ok) {
          const detail = "message" in result && result.message
            ? result.message
            : result.reason;
          setError(`${detail} ${result.stillServingMessage}`.trim());
        }
        await refresh();
      } catch (err) {
        setError("Unable to start the update.");
        captureClientError({
          code: "ERR_CLI_002",
          message: err instanceof Error ? err.message : "A client request failed",
          source: "admin-updates-client",
        });
      }
    });
  }

  const banner = stateBanner(status);
  const updating = status.state === "building" || isPending;

  return (
    <div className="space-y-6">
      <section
        aria-live="polite"
        aria-atomic="true"
        role={status.state === "failed" ? "alert" : undefined}
        className={`flex gap-3 rounded-lg border p-4 ${banner.className}`}
        data-updates-state={status.state}
      >
        <StateIcon kind={banner.icon} />
        <div>
          <h2 className="font-semibold">{banner.title}</h2>
          <p className="mt-1 text-sm opacity-90">{banner.body}</p>
          {status.skew.behindByCommits != null && status.state === "update_available" ? (
            <p className="mt-1 text-sm opacity-90">
              {status.skew.behindByCommits === 1
                ? "1 commit behind."
                : `${status.skew.behindByCommits} commits behind.`}
            </p>
          ) : null}
        </div>
      </section>

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-red-700/60 bg-red-950/40 p-4 text-sm text-red-100"
        >
          {error}
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <VersionCard
          label="Running version"
          sha={status.running.shortSha}
          date={status.running.date}
          hint="Build SHA currently serving this install (/api/status)."
        />
        <VersionCard
          label="Available version"
          sha={status.available.shortSha}
          date={status.available.date}
          hint="Tip of the blessed release branch."
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={handleUpdate}
          disabled={!status.canPromote || updating}
          data-can-promote={status.canPromote ? "true" : "false"}
          className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {updating ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden={true} />
          ) : (
            <RefreshCw className="h-4 w-4" aria-hidden={true} />
          )}
          {status.state === "up_to_date"
            ? "Up to date"
            : updating
              ? "Updating…"
              : "Update"}
        </button>
        <p className="text-sm text-gray-400">
          {status.canPromote
            ? "Applies the blessed release to this install. The live site stays on the current version until the new build is READY."
            : status.schemaChangeBlocked
              ? "This update includes a database change and must be applied manually."
              : pollGaveUp && status.state === "building"
                ? "Status unknown — check Vercel directly. Polling stopped."
                : status.promoteBlockedReason}
        </p>
      </div>

      {status.changelog.length > 0 ? (
        <section aria-labelledby="updates-changelog-heading">
          <h2
            id="updates-changelog-heading"
            className="text-sm font-semibold uppercase tracking-wide text-gray-400"
          >
            What you would get
          </h2>
          <ul className="mt-3 divide-y divide-gray-800 rounded-lg border border-gray-700 bg-gray-900/40">
            {status.changelog.map((entry) => (
              <li key={entry.sha} className="px-4 py-3">
                <p className="text-sm text-gray-200">{entry.message || entry.shortSha}</p>
                <p className="mt-0.5 font-mono text-xs text-gray-500">
                  {entry.shortSha}
                  {entry.date
                    ? ` · ${new Date(entry.date).toLocaleDateString()}`
                    : ""}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="text-xs leading-5 text-gray-500">
        Operators who prefer git can still fast-forward the pin branch by hand
        — see{" "}
        <code className="rounded bg-gray-800 px-1.5 py-0.5 text-xs">
          docs/runbooks/pinned-install-promotion.md
        </code>
        . Agents: MCP tools{" "}
        <code className="rounded bg-gray-800 px-1.5 py-0.5 text-xs">
          install_status
        </code>{" "}
        and{" "}
        <code className="rounded bg-gray-800 px-1.5 py-0.5 text-xs">
          promote_install
        </code>{" "}
        (cos_admin API keys).
      </p>
    </div>
  );
}
