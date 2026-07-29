/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import {
  createCrmDeliverableAction,
  setCrmDeliverableStatusAction,
} from '../../../../actions';

type DeliverableRow = {
  id: string;
  name: string;
  description: string | null;
  kind: string;
  status: string;
  dueAt: string | null;
};

const STATUSES = ['PENDING', 'RECEIVED', 'WAIVED', 'OVERDUE'] as const;

export default function CrmDeliverablesPanel({
  slug,
  kind,
  subjectId,
  items,
  progressLabel,
}: {
  slug: string;
  kind: string;
  subjectId: string;
  items: DeliverableRow[];
  progressLabel: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [kindSel, setKindSel] = useState<'ASSET' | 'DECISION'>('ASSET');

  const run = (
    fn: () => Promise<{ success: boolean; error?: string }>,
  ) => {
    setError(null);
    startTransition(async () => {
      const res = await fn();
      if (!res.success) setError(res.error || 'Failed');
      else {
        setName('');
        router.refresh();
      }
    });
  };

  return (
    <section
      className="rounded-lg border border-gray-700 bg-gray-950/40 p-4"
      aria-labelledby="crm-deliverables-heading"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="crm-deliverables-heading" className="text-lg font-semibold">
          Deliverables
        </h2>
        <p className="text-sm text-gray-400">{progressLabel}</p>
      </div>
      <p className="mt-1 text-xs text-gray-500">
        Contact owes us these items. Status is independent of sponsor benefit
        checkboxes. Chasers ship in #895 PR2.
      </p>
      {error ? (
        <p className="mt-2 text-sm text-red-300" role="alert">
          {error}
        </p>
      ) : null}
      <ul className="mt-3 space-y-2 text-sm">
        {items.length === 0 ? (
          <li className="text-gray-500">No deliverables yet.</li>
        ) : (
          items.map((d) => (
            <li
              key={d.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-gray-800 px-2 py-1.5"
            >
              <div>
                <span className="font-medium text-gray-100">{d.name}</span>
                <span className="ml-2 text-xs uppercase text-gray-500">
                  {d.kind}
                </span>
                {d.dueAt ? (
                  <span className="ml-2 text-xs text-gray-500">
                    due {new Date(d.dueAt).toLocaleDateString()}
                  </span>
                ) : null}
              </div>
              <select
                value={d.status}
                disabled={isPending}
                onChange={(e) =>
                  run(() =>
                    setCrmDeliverableStatusAction(
                      slug,
                      d.id,
                      e.target.value,
                    ),
                  )
                }
                className="rounded border border-gray-600 bg-gray-950 px-2 py-1 text-xs text-white"
              >
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </li>
          ))
        )}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="New deliverable"
          className="min-w-[10rem] flex-1 rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
        />
        <select
          value={kindSel}
          onChange={(e) =>
            setKindSel(e.target.value as 'ASSET' | 'DECISION')
          }
          className="rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-sm text-white"
        >
          <option value="ASSET">ASSET</option>
          <option value="DECISION">DECISION</option>
        </select>
        <button
          type="button"
          disabled={isPending || !name.trim()}
          onClick={() =>
            run(() =>
              createCrmDeliverableAction(slug, {
                subjectKind: kind,
                subjectId,
                name,
                kind: kindSel,
              }),
            )
          }
          className="rounded-md bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-500 disabled:opacity-50"
        >
          Add
        </button>
      </div>
    </section>
  );
}
