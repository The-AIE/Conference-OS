"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  DEMO_ROLE_LABELS,
  clearDemoSessionClient,
  getDemoDefaultProfileLinks,
  setDemoSessionClient,
  type DemoRole,
} from "@/lib/demo-mode";
import { updateDemoMode } from "@/app/(admin)/organizer/events/[slug]/settings/actions";

export type DemoModeEventRow = {
  id: string;
  name: string;
  slug: string;
  status: string;
  startDate: string;
  demoMode: boolean;
};

export default function DemoModeAdminClient({
  initialEvents,
}: {
  initialEvents: DemoModeEventRow[];
}) {
  const router = useRouter();
  const [events, setEvents] = useState(initialEvents);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const handleToggle = async (event: DemoModeEventRow) => {
    setPendingId(event.id);
    const next = !event.demoMode;
    try {
      await updateDemoMode(event.id, next);
      setEvents((rows) =>
        rows.map((row) =>
          row.id === event.id ? { ...row, demoMode: next } : row
        )
      );
      // #1210: after disabling, drop any client-held preview cookie and
      // refresh server layouts so the sitewide banner re-resolves immediately.
      if (!next) {
        clearDemoSessionClient();
        router.refresh();
      }
      toast.success(
        next
          ? `Demo Mode enabled for ${event.name}`
          : `Demo Mode disabled for ${event.name}`
      );
    } catch (error) {
      toast.error("Failed to update Demo Mode");
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "demo-mode-admin-client",
      });
    } finally {
      setPendingId(null);
    }
  };

  const enabledCount = events.filter((e) => e.demoMode).length;

  return (
    <div className="space-y-8">
      <section
        aria-labelledby="demo-mode-events-heading"
        className="rounded-xl border border-gray-700 bg-gray-800/60 p-5"
      >
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2
              id="demo-mode-events-heading"
              className="text-sm font-semibold uppercase tracking-wide text-gray-400"
            >
              Per-event Demo Mode
            </h2>
            <p className="mt-1 text-sm text-gray-500">
              Platform administrators only. Enabling exposes the public Demo
              Mode discovery and role selector for that event; mutations stay
              rejected server-side.
            </p>
          </div>
          <p className="text-xs text-gray-500">
            {enabledCount} enabled · {events.length} events
          </p>
        </div>

        {events.length === 0 ? (
          <p className="rounded-lg border border-dashed border-gray-700 bg-gray-900/40 px-4 py-8 text-center text-sm text-gray-500">
            No events yet. Create an event, then enable Demo Mode here.
          </p>
        ) : (
          <ul className="divide-y divide-gray-800 overflow-hidden rounded-xl border border-gray-700 bg-gray-900/30">
            {events.map((event) => {
              const profileLinks = getDemoDefaultProfileLinks(event.slug);
              const busy = pendingId === event.id;
              return (
                <li key={event.id} className="px-4 py-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-white">
                        {event.name}
                      </p>
                      <p className="mt-0.5 text-xs text-gray-500">
                        {event.slug} · {event.status}
                      </p>
                    </div>
                    <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-gray-200">
                      <input
                        type="checkbox"
                        checked={event.demoMode}
                        disabled={busy}
                        onChange={() => void handleToggle(event)}
                        className="rounded border border-gray-600 bg-gray-700 text-blue-600 focus:ring-blue-500 disabled:opacity-50"
                        aria-label={`Enable Demo Mode for ${event.name}`}
                      />
                      <span>{event.demoMode ? "Enabled" : "Disabled"}</span>
                    </label>
                  </div>

                  {event.demoMode ? (
                    <div className="mt-3 border-t border-gray-800 pt-3">
                      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">
                        Default profile links
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {profileLinks.map((link) => (
                          <Link
                            key={link.role}
                            href={link.href}
                            onClick={() => {
                              // All persona homes that sit behind auth gates
                              // need the UI-only demo session (#1116).
                              setDemoSessionClient(event.slug);
                            }}
                            className="rounded-md border border-gray-600 bg-gray-900/60 px-2.5 py-1 text-xs font-medium text-gray-200 transition-colors hover:border-blue-500/50 hover:text-white"
                            data-demo-default-profile={link.role}
                          >
                            {link.label}
                          </Link>
                        ))}
                      </div>
                      <p className="mt-2 text-xs text-gray-500">
                        Roles:{" "}
                        {(Object.keys(DEMO_ROLE_LABELS) as DemoRole[])
                          .map((r) => DEMO_ROLE_LABELS[r])
                          .join(" · ")}
                      </p>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
