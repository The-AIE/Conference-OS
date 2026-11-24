"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ClipboardCheck, AlertTriangle } from "lucide-react";
import { activateQaMode, deactivateQaMode } from "./actions";
import { clearQaModeClient } from "@/lib/qa/qa-mode";

export default function QaModeAdminClient({
  active,
  queryParamAllowed,
  pageCount,
}: {
  active: boolean;
  queryParamAllowed: boolean;
  pageCount: number;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  const handleActivate = async () => {
    setPending(true);
    try {
      const result = await activateQaMode();
      if (result.ok) {
        toast.success("QA walkthrough active — open any page to use the panel");
        router.refresh();
      } else {
        toast.error(result.error);
      }
    } catch (error) {
      toast.error("Failed to activate QA walkthrough");
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "qa-mode-admin-client",
      });
    } finally {
      setPending(false);
    }
  };

  const handleDeactivate = async () => {
    setPending(true);
    try {
      await deactivateQaMode();
      // The server action clears the cookie; this also drops the in-memory
      // flag a `?qa=1` activation in this tab may hold, and tells the panel.
      clearQaModeClient();
      toast.success("QA walkthrough deactivated");
      router.refresh();
    } catch (error) {
      toast.error("Failed to deactivate QA walkthrough");
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "qa-mode-admin-client",
      });
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="space-y-6">
      {active ? (
        <div className="flex flex-col gap-4 rounded-lg border border-emerald-700/50 bg-emerald-950/30 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <ClipboardCheck
              className="mt-0.5 h-5 w-5 shrink-0 text-emerald-300"
              aria-hidden={true}
            />
            <div>
              <h2 className="font-semibold text-emerald-100">
                QA walkthrough is on
              </h2>
              <p className="mt-1 text-sm text-emerald-100/80">
                The top-drop panel is available on every page. Enter your email,
                walk the {pageCount}-page checklist, and export JSON when done.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleDeactivate}
            disabled={pending}
            className="shrink-0 rounded-md border border-emerald-600/60 bg-emerald-900/40 px-3 py-1.5 text-sm font-medium text-emerald-100 hover:bg-emerald-900/70 disabled:opacity-50"
          >
            {pending ? "Working…" : "Turn off"}
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-4 rounded-lg border border-gray-700 bg-gray-800/60 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <ClipboardCheck
              className="mt-0.5 h-5 w-5 shrink-0 text-blue-300"
              aria-hidden={true}
            />
            <div>
              <h2 className="font-semibold text-white">Start a walkthrough</h2>
              <p className="mt-1 text-sm text-gray-400">
                Sets the UI cookie for this browser only. Reviewer progress is
                stored in localStorage keyed by email (no schema yet).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleActivate}
            disabled={pending}
            className="shrink-0 rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {pending ? "Working…" : "Turn on QA mode"}
          </button>
        </div>
      )}

      <section
        aria-labelledby="qa-query-heading"
        className="rounded-lg border border-gray-700 bg-gray-800/40 p-5"
      >
        <h2
          id="qa-query-heading"
          className="text-sm font-semibold uppercase tracking-wide text-gray-400"
        >
          URL toggle
        </h2>
        {queryParamAllowed ? (
          <p className="mt-2 text-sm text-gray-300">
            Non-production (or{" "}
            <code className="rounded bg-black/30 px-1">QA_MODE_QUERY_ENABLED=true</code>
            ): append{" "}
            <code className="rounded bg-black/30 px-1">?qa=1</code> to any URL
            to activate the same cookie without this page.
          </p>
        ) : (
          <div className="mt-2 flex gap-2 text-sm text-amber-200/90">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden={true} />
            <p>
              Production query toggle is off (fail-closed). Use this admin hub
              to start a walkthrough, or set{" "}
              <code className="rounded bg-black/30 px-1">QA_MODE_QUERY_ENABLED=true</code>{" "}
              if external reviewers must self-serve via{" "}
              <code className="rounded bg-black/30 px-1">?qa=1</code>.
            </p>
          </div>
        )}
      </section>

      <section
        aria-labelledby="qa-triage-heading"
        className="rounded-lg border border-gray-700 bg-gray-800/40 p-5"
      >
        <h2
          id="qa-triage-heading"
          className="text-sm font-semibold uppercase tracking-wide text-gray-400"
        >
          Feedback triage
        </h2>
        <p className="mt-2 text-sm text-gray-300">
          Feedback submitted from the panel is stored as BugReport rows with{" "}
          <code className="rounded bg-black/30 px-1">pageContext.qaWalkthrough</code>
          . Open{" "}
          <a
            href="/organizer/bug-reports"
            className="text-blue-300 underline-offset-2 hover:underline"
          >
            Bug reports
          </a>{" "}
          and filter by QA source badges. Server-side walkthrough sessions are a
          follow-up (schema / owner-gate).
        </p>
      </section>
    </div>
  );
}
