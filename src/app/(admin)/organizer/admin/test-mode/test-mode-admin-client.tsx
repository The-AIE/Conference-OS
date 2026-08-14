"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, FlaskConical } from "lucide-react";
import {
  TEST_PERSONA_LABELS,
  type TestPersonaKey,
} from "@/lib/test-mode";
import { activateTestMode, deactivateTestMode } from "./actions";

export default function TestModeAdminClient({
  enabled,
  personas,
  activePersona,
}: {
  enabled: boolean;
  personas: readonly TestPersonaKey[];
  activePersona: TestPersonaKey | null;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  const handleActivate = async (persona: TestPersonaKey) => {
    setPending(true);
    try {
      const result = await activateTestMode(persona);
      if (result.ok) {
        toast.success(`Test Mode active — acting as ${TEST_PERSONA_LABELS[persona]}`);
        router.refresh();
      } else {
        toast.error(result.error);
      }
    } catch (error) {
      toast.error("Failed to activate Test Mode");
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "test-mode-admin-client",
      });
    } finally {
      setPending(false);
    }
  };

  const handleDeactivate = async () => {
    setPending(true);
    try {
      await deactivateTestMode();
      toast.success("Test Mode deactivated");
      router.refresh();
    } catch (error) {
      toast.error("Failed to deactivate Test Mode");
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "test-mode-admin-client",
      });
    } finally {
      setPending(false);
    }
  };

  if (!enabled) {
    return (
      <div className="space-y-4">
        <div className="flex gap-3 rounded-lg border border-amber-700/50 bg-amber-950/30 p-5">
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" aria-hidden={true} />
          <div>
            <h2 className="font-semibold text-amber-200">Test Mode is disabled here</h2>
            <p className="mt-1 text-sm text-amber-200/80">
              This environment is production, or <code className="rounded bg-black/30 px-1">TEST_MODE_ENABLED</code>{" "}
              is not set. Test Mode never activates in production regardless of
              this flag — set <code className="rounded bg-black/30 px-1">TEST_MODE_ENABLED=true</code> in a
              non-production environment to use it.
            </p>
          </div>
        </div>
        {/* Deactivation never depends on the feature being enabled — the
            resolver itself refuses to grant the override while disabled, so
            this control is purely for cleanup: if the flag was turned off
            (or live Clerk keys were detected) while a session cookie was
            still sitting in the browser, clearing it is always safe and
            should always be reachable (#978 round-3 finding 2). */}
        <button
          type="button"
          onClick={handleDeactivate}
          disabled={pending}
          className="rounded-md border border-gray-600 px-3 py-1.5 text-sm font-medium text-gray-300 hover:bg-gray-800 disabled:opacity-50"
        >
          Clear any Test Mode cookies
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {activePersona ? (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-fuchsia-700/50 bg-fuchsia-950/30 p-5">
          <div className="flex items-center gap-3">
            <FlaskConical className="h-5 w-5 shrink-0 text-fuchsia-300" aria-hidden={true} />
            <div>
              <h2 className="font-semibold text-fuchsia-100">
                Active — acting as {TEST_PERSONA_LABELS[activePersona]}
              </h2>
              <p className="mt-1 text-sm text-fuchsia-200/80">
                Every visitor sees the sitewide TEST MODE banner while this is on.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleDeactivate}
            disabled={pending}
            className="shrink-0 rounded-md border border-fuchsia-500/60 px-3 py-1.5 text-sm font-medium text-fuchsia-100 hover:bg-fuchsia-900/40 disabled:opacity-50"
          >
            Exit Test Mode
          </button>
        </div>
      ) : (
        <p className="text-sm text-gray-400">
          Not active. Pick a persona below to submit forms as a fabricated
          test identity.
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {personas.map((persona) => (
          <button
            key={persona}
            type="button"
            onClick={() => handleActivate(persona)}
            disabled={pending || activePersona === persona}
            className="flex items-center justify-between rounded-lg border border-gray-700 bg-gray-800 p-4 text-left transition-colors hover:border-blue-600/50 hover:bg-gray-800/80 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span className="font-medium text-white">{TEST_PERSONA_LABELS[persona]}</span>
            {activePersona === persona ? (
              <span className="text-xs font-semibold uppercase tracking-wide text-fuchsia-300">
                Active
              </span>
            ) : (
              <span className="text-xs font-medium text-blue-400">Activate</span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
