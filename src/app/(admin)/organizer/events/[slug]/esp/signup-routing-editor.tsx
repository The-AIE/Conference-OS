"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Onboarding entry-point routing editor (#79, backlog B38): lets an
 * organizer pick which Beehiiv signup flow drives the "newsletter box"
 * entry point (the public `<NewsletterSignupForm>` / `/api/subscribe`).
 * A subscriber who signs up through this event's newsletter box is
 * redirected to the chosen flow's first step immediately after a
 * successful subscribe, instead of the plain inline confirmation.
 *
 * "Registration opt-in" and "community join" entry points from B38's own
 * text are NOT built here — see signup-routing.ts's file-level comment for
 * why (no existing reachable code path to attach routing to yet).
 */

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import LoadingSpinner from "@/components/loading-spinner";
import type { BeehiivSignupFlowSummary } from "@/lib/esp/providers/beehiiv";
import { saveBeehiivSignupRoutingAction } from "./actions";

interface SignupRoutingEditorProps {
  eventSlug: string;
  connected: boolean;
  signupFlows: BeehiivSignupFlowSummary[];
  initialSelectedFlowId: string | null;
  flowsError?: string;
}

const NONE_VALUE = "";

export default function SignupRoutingEditor({
  eventSlug,
  connected,
  signupFlows,
  initialSelectedFlowId,
  flowsError,
}: SignupRoutingEditorProps) {
  const router = useRouter();
  const selectId = useId();
  const [draftFlowId, setDraftFlowId] = useState(initialSelectedFlowId ?? NONE_VALUE);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const savedFlowStillListed =
    !initialSelectedFlowId ||
    signupFlows.some((flow) => flow.id === initialSelectedFlowId);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const result = await saveBeehiivSignupRoutingAction(
        eventSlug,
        draftFlowId || null,
      );
      if (result.success) {
        setSuccess(
          result.selectedFlowId
            ? "Newsletter box will now redirect to the selected signup flow."
            : "Signup-flow redirect cleared — the newsletter box shows its plain confirmation again.",
        );
        router.refresh();
      } else {
        setError(result.error || "Failed to save signup routing");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "An unexpected error occurred");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-lg border border-slate-700 bg-slate-800/40 p-6">
      <h2 className="text-lg font-semibold text-white">
        Onboarding entry points
      </h2>
      <p className="mt-1 text-sm text-gray-400">
        Route the newsletter box (the public &ldquo;stay in the loop&rdquo;
        form on this event&rsquo;s page) through a Beehiiv signup flow.
        Subscribers are redirected to the flow&rsquo;s first step right
        after subscribing, instead of the plain confirmation message.
      </p>

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-400"
        >
          {error}
        </div>
      )}
      {success && (
        <div
          role="status"
          className="mt-4 rounded-lg border border-green-500/20 bg-green-500/10 p-3 text-sm text-green-400"
        >
          {success}
        </div>
      )}

      {!connected ? (
        <div
          role="status"
          className="mt-4 rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-sm text-amber-200"
        >
          Beehiiv isn&rsquo;t connected for this event yet — enable ESP above
          with Beehiiv and a publication ID to pick a signup flow.
          {initialSelectedFlowId && (
            <span className="mt-2 block">
              A routing choice is still saved ({initialSelectedFlowId}) from
              before. Reconnect Beehiiv to verify it, or clear it below.
            </span>
          )}
        </div>
      ) : flowsError ? (
        <div
          role="alert"
          className="mt-4 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-sm text-red-400"
        >
          Couldn&rsquo;t load Beehiiv signup flows: {flowsError}
        </div>
      ) : signupFlows.length === 0 ? (
        <div
          role="status"
          className="mt-4 rounded-lg border border-slate-600 bg-slate-900/50 p-3 text-sm text-gray-400"
        >
          No signup flows found for this publication yet. Create one in
          Beehiiv, then return here.
        </div>
      ) : null}

      {initialSelectedFlowId && !savedFlowStillListed && connected && !flowsError && (
        <div
          role="status"
          className="mt-4 rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-sm text-amber-200"
        >
          The previously-saved flow ({initialSelectedFlowId}) no longer
          appears in this publication&rsquo;s signup flows — it may have been
          renamed or deleted in Beehiiv. Pick another, or clear it below.
        </div>
      )}

      <div className="mt-4">
        <label
          htmlFor={selectId}
          className="mb-2 block text-sm font-medium text-gray-300"
        >
          Newsletter box redirect
        </label>
        <select
          id={selectId}
          value={draftFlowId}
          onChange={(e) => setDraftFlowId(e.target.value)}
          disabled={saving || (connected && signupFlows.length === 0 && !flowsError)}
          className="w-full rounded border border-slate-600 bg-slate-700 px-3 py-2 text-white focus:border-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <option value={NONE_VALUE}>None — plain confirmation message</option>
          {signupFlows.map((flow) => (
            <option key={flow.id} value={flow.id}>
              {flow.name}
              {flow.isDefault ? " (default)" : ""}
              {flow.entryUrl ? "" : " — no destination URL"}
            </option>
          ))}
        </select>
      </div>

      <button
        type="button"
        onClick={handleSave}
        disabled={saving}
        className="mt-4 inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {saving ? (
          <>
            <LoadingSpinner /> Saving…
          </>
        ) : (
          "Save routing"
        )}
      </button>
    </div>
  );
}
