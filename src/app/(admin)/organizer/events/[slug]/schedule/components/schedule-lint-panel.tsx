'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, RotateCcw, X } from 'lucide-react';
import type { ScheduleLintFinding, ScheduleTrackPopularity } from '@/lib/schedule-lint';

interface ScheduleLintPanelProps {
  findings: readonly ScheduleLintFinding[];
  trackPopularity: ScheduleTrackPopularity;
}

export function ScheduleLintPanel({ findings, trackPopularity }: ScheduleLintPanelProps) {
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());
  const dismissButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const statusRef = useRef<HTMLParagraphElement>(null);
  const pendingFocusRef = useRef<{ findingId: string | null } | null>(null);
  const visibleFindings = findings.filter((finding) => !dismissedIds.has(finding.id));

  useLayoutEffect(() => {
    const pendingFocus = pendingFocusRef.current;
    if (!pendingFocus) return;

    pendingFocusRef.current = null;
    const target = pendingFocus.findingId
      ? dismissButtonRefs.current.get(pendingFocus.findingId)
      : statusRef.current;
    target?.focus();
  }, [dismissedIds]);

  const dismiss = (findingId: string) => {
    const findingIndex = visibleFindings.findIndex((finding) => finding.id === findingId);
    pendingFocusRef.current = {
      findingId:
        visibleFindings[findingIndex + 1]?.id ??
        visibleFindings[findingIndex - 1]?.id ??
        null,
    };
    setDismissedIds((current) => {
      const ids = new Set(current);
      ids.add(findingId);
      return ids;
    });
  };

  const restoreDismissed = () => {
    pendingFocusRef.current = {
      findingId: findings.find((finding) => dismissedIds.has(finding.id))?.id ?? null,
    };
    setDismissedIds(new Set());
  };

  return (
    <section
      aria-labelledby="schedule-lint-heading"
      className="rounded-xl border border-gray-700 bg-gray-900/70 p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            {findings.length === 0 ? (
              <CheckCircle2 aria-hidden="true" className="size-5 text-green-400" />
            ) : (
              <AlertTriangle aria-hidden="true" className="size-5 text-amber-400" />
            )}
            <h2 id="schedule-lint-heading" className="text-lg font-semibold text-white">
              Schedule check
            </h2>
          </div>
          <p className="mt-1 max-w-3xl text-sm text-gray-300">
            {trackPopularity.available
              ? `Checks update automatically and never block edits. Popular-track warnings compare the top two scheduled tracks or top quarter, whichever is larger; cutoff ties are included once at least two track pages reach five unique visitors in the last ${trackPopularity.lookbackDays} days.`
              : `Checks update automatically and never block edits. Track popularity could not be loaded; all other checks still ran. Refresh to retry.`}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <p
            ref={statusRef}
            role="status"
            tabIndex={-1}
            className="text-sm font-medium text-gray-200 outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            {visibleFindings.length} visible of {findings.length}
          </p>
          {dismissedIds.size > 0 && (
            <button
              type="button"
              onClick={restoreDismissed}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-gray-600 px-3 py-2 text-sm font-medium text-gray-200 hover:bg-gray-800"
            >
              <RotateCcw aria-hidden="true" className="size-4" />
              Restore dismissed
            </button>
          )}
        </div>
      </div>

      {findings.length === 0 ? (
        <p className="mt-4 rounded-lg border border-green-800 bg-green-950/40 p-4 text-sm text-green-200">
          No issues found in the checks that ran.
        </p>
      ) : visibleFindings.length === 0 ? (
        <p className="mt-4 rounded-lg border border-gray-700 bg-gray-800 p-4 text-sm text-gray-300">
          All current findings are dismissed. They return after schedule data changes or a page
          refresh.
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {visibleFindings.map((finding) => (
            <li
              key={finding.id}
              data-finding-id={finding.id}
              className={`flex items-start justify-between gap-4 rounded-lg border p-4 ${
                finding.severity === 'error'
                  ? 'border-red-800 bg-red-950/30 text-red-100'
                  : 'border-amber-800 bg-amber-950/30 text-amber-100'
              }`}
            >
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide">
                  {finding.severity === 'error' ? 'Problem' : 'Warning'}
                </p>
                <p className="mt-1 text-sm">{finding.message}</p>
              </div>
              <button
                ref={(node) => {
                  if (node) dismissButtonRefs.current.set(finding.id, node);
                  else dismissButtonRefs.current.delete(finding.id);
                }}
                type="button"
                onClick={() => dismiss(finding.id)}
                aria-label={`Dismiss ${finding.code} finding for ${finding.sessionTitles.join(' and ')}`}
                className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-current hover:bg-white/10"
              >
                <X aria-hidden="true" className="size-5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
