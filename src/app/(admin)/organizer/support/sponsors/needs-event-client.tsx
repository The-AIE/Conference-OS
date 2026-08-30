'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useTransition } from 'react';
import { assignUnroutedInboundAction } from './actions';

export type UnroutedRow = {
  id: string;
  fromEmail: string;
  toEmail: string;
  subject: string;
  reason: string;
  createdAt: string;
  suggestedEventId: string | null;
};

export type EventOption = {
  id: string;
  name: string;
  slug: string;
};

export default function NeedsEventClient({
  rows,
  events,
}: {
  rows: UnroutedRow[];
  events: EventOption[];
}) {
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [picked, setPicked] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const row of rows) {
      if (row.suggestedEventId) init[row.id] = row.suggestedEventId;
    }
    return init;
  });

  if (rows.length === 0) return null;

  return (
    <section
      aria-labelledby="needs-event-heading"
      className="mb-8 rounded-lg border border-amber-800/60 bg-amber-950/20 p-4"
    >
      <h2 id="needs-event-heading" className="text-lg font-semibold text-amber-100">
        Needs event
      </h2>
      <p className="mt-1 text-sm text-amber-100/70">
        Inbound mail that could not be assigned to an event. Subject-line name
        matches are suggestions only — they never auto-route.
      </p>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-red-400">
          {error}
        </p>
      ) : null}
      {info ? (
        <p className="mt-2 text-sm text-green-400">{info}</p>
      ) : null}
      <ul className="mt-4 space-y-3">
        {rows.map((row) => (
          <li
            key={row.id}
            className="rounded-md border border-gray-700 bg-gray-950/50 p-3"
          >
            <p className="text-sm font-medium text-white">{row.subject}</p>
            <p className="mt-1 text-xs text-gray-400">
              From {row.fromEmail}
              {row.toEmail ? ` → ${row.toEmail}` : ''} · {row.reason}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <select
                className="rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
                value={picked[row.id] ?? ''}
                disabled={isPending}
                onChange={(e) =>
                  setPicked((cur) => ({ ...cur, [row.id]: e.target.value }))
                }
                aria-label={`Destination event for ${row.subject}`}
              >
                <option value="">Select event…</option>
                {events.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.name}
                    {row.suggestedEventId === ev.id ? ' (suggested)' : ''}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="rounded-md bg-amber-600 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                disabled={isPending || !picked[row.id]}
                onClick={() => {
                  const dest = picked[row.id];
                  if (!dest) return;
                  setError(null);
                  setInfo(null);
                  startTransition(async () => {
                    const res = await assignUnroutedInboundAction(row.id, dest);
                    if (!res.success) {
                      setError(res.error);
                      return;
                    }
                    setInfo(res.message ?? 'Assigned');
                  });
                }}
              >
                Create case
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
