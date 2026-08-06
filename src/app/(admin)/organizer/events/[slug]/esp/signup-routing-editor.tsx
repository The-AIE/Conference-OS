"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Onboarding entry-point routing editor (#79, backlog B38):
 * - Newsletter box → post-subscribe redirect to a Beehiiv signup flow
 * - Registration → ESP sync tags (`signup-flow:<id>`) for Beehiiv automations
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
  initialSelectedRegistrationFlowId?: string | null;
  flowsError?: string;
}

const NONE_VALUE = "";

export default function SignupRoutingEditor({
  eventSlug,
  connected,
  signupFlows,
  initialSelectedFlowId,
  initialSelectedRegistrationFlowId = null,
  flowsError,
}: SignupRoutingEditorProps) {
  const router = useRouter();
  const newsletterSelectId = useId();
  const registrationSelectId = useId();
  const [newsletterFlowId, setNewsletterFlowId] = useState(
    initialSelectedFlowId ?? NONE_VALUE,
  );
  const [registrationFlowId, setRegistrationFlowId] = useState(
    initialSelectedRegistrationFlowId ?? NONE_VALUE,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const newsletterStillListed =
    !initialSelectedFlowId ||
    signupFlows.some((flow) => flow.id === initialSelectedFlowId);
  const registrationStillListed =
    !initialSelectedRegistrationFlowId ||
    signupFlows.some((flow) => flow.id === initialSelectedRegistrationFlowId);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const result = await saveBeehiivSignupRoutingAction(eventSlug, {
        newsletterBoxSignupFlowId: newsletterFlowId || null,
        registrationSignupFlowId: registrationFlowId || null,
      });
      if (result.success) {
        const parts: string[] = [];
        if (result.selectedFlowId) {
          parts.push("newsletter box redirects to its signup flow");
        } else {
          parts.push("newsletter box uses plain confirmation");
        }
        if (result.selectedRegistrationFlowId) {
          parts.push("registration ESP sync tags the chosen signup flow");
        } else {
          parts.push("registration ESP sync has no signup-flow tag");
        }
        setSuccess(`Saved — ${parts.join("; ")}.`);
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
        Pick which Beehiiv signup flows drive ConferenceOS entry points.
        Welcome sequences and tagging stay in Beehiiv — we only subscribe and
        route (newsletter redirect or registration tags).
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
          with Beehiiv and a publication ID to pick signup flows.
        </div>
      ) : (
        <div className="mt-4 space-y-5">
          {flowsError && (
            <div
              role="status"
              className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-sm text-amber-200"
            >
              Could not refresh signup flows from Beehiiv: {flowsError}
            </div>
          )}

          <div>
            <label
              htmlFor={newsletterSelectId}
              className="block text-sm font-medium text-gray-200"
            >
              Newsletter box flow
            </label>
            <p className="mt-0.5 text-xs text-gray-500">
              After a successful public subscribe, redirect to this flow&rsquo;s
              first step (optional).
            </p>
            <select
              id={newsletterSelectId}
              value={newsletterFlowId}
              onChange={(e) => setNewsletterFlowId(e.target.value)}
              className="mt-2 w-full rounded-md border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-white"
            >
              <option value={NONE_VALUE}>None — plain confirmation</option>
              {!newsletterStillListed && initialSelectedFlowId && (
                <option value={initialSelectedFlowId}>
                  {initialSelectedFlowId} (saved — not in live list)
                </option>
              )}
              {signupFlows.map((flow) => (
                <option key={flow.id} value={flow.id}>
                  {flow.name}
                  {flow.isDefault ? " (default)" : ""}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor={registrationSelectId}
              className="block text-sm font-medium text-gray-200"
            >
              Registration opt-in flow
            </label>
            <p className="mt-0.5 text-xs text-gray-500">
              When a registration is synced to Beehiiv, tag the subscriber with{" "}
              <code className="rounded bg-slate-900 px-1">{"signup-flow:<id>"}</code>{" "}
              so your Beehiiv automation can enroll them. Never blocks
              registration if unset.
            </p>
            <select
              id={registrationSelectId}
              value={registrationFlowId}
              onChange={(e) => setRegistrationFlowId(e.target.value)}
              className="mt-2 w-full rounded-md border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-white"
            >
              <option value={NONE_VALUE}>None — plain ESP sync only</option>
              {!registrationStillListed && initialSelectedRegistrationFlowId && (
                <option value={initialSelectedRegistrationFlowId}>
                  {initialSelectedRegistrationFlowId} (saved — not in live list)
                </option>
              )}
              {signupFlows.map((flow) => (
                <option key={`reg-${flow.id}`} value={flow.id}>
                  {flow.name}
                  {flow.isDefault ? " (default)" : ""}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {saving && <LoadingSpinner className="h-4 w-4" />}
            Save entry-point routing
          </button>
        </div>
      )}
    </div>
  );
}
