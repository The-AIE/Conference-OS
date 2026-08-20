'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Playbook re-anchor banner (#973): shown when a template-generated
 * project's incomplete items no longer sit on the days the template
 * expects under the event's CURRENT start date. There is no stored
 * anchor, so this is drift relative to the template schedule — usually
 * because the event date changed after generation, and the copy says
 * "may have changed" rather than asserting it.
 *
 * Policy: no silent moves. The organizer explicitly chooses between
 * "shift incomplete items onto the new date" and "keep current dates".
 * The preview shows BOTH writes per task (start and due days). Apply
 * carries the reviewed proposal's fingerprint; the server recomputes
 * inside its transaction and refuses a changed write set, in which case
 * the preview is refreshed for a new confirmation. Keeping is remembered
 * per project + proposal fingerprint in localStorage, so the banner
 * returns whenever the proposed write set changes — not only when the
 * event date moves again.
 */

import { useCallback, useState, useSyncExternalStore, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarClock, Loader2, X } from 'lucide-react';
import {
  applyPlaybookReanchorAction,
  previewPlaybookReanchorAction,
  type ReanchorPreviewData,
} from '../playbook-actions';

function dismissalKey(projectId: string, fingerprint: string): string {
  return `cos-playbook-reanchor-kept:${projectId}:${fingerprint}`;
}

// The keep-choice lives in localStorage (client-only). Read it through
// useSyncExternalStore so SSR renders nothing and the client picks up the
// stored choice without setState-in-effect.
const keptListeners = new Set<() => void>();

function subscribeKept(onStoreChange: () => void): () => void {
  keptListeners.add(onStoreChange);
  window.addEventListener('storage', onStoreChange);
  return () => {
    keptListeners.delete(onStoreChange);
    window.removeEventListener('storage', onStoreChange);
  };
}

function notifyKeptChanged(): void {
  for (const listener of keptListeners) listener();
}

export default function ReanchorBanner({
  slug,
  eventId,
  projectId,
  eventStartDay,
  driftedCount,
  proposalFingerprint,
}: {
  slug: string;
  eventId: string;
  projectId: string;
  /** YYYY-MM-DD current event start (display only). */
  eventStartDay: string;
  /** Server-computed count of incomplete items off their expected day. */
  driftedCount: number;
  /**
   * Server-computed fingerprint of the page-load proposal. Keys the
   * keep-choice, so a changed write set resurfaces the banner even when
   * the event start day is unchanged.
   */
  proposalFingerprint: string;
}) {
  const router = useRouter();
  const [reviewing, setReviewing] = useState(false);
  const [applied, setApplied] = useState(false);
  const [preview, setPreview] = useState<ReanchorPreviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [isPending, startTransition] = useTransition();

  const readKept = useCallback(() => {
    try {
      return (
        window.localStorage.getItem(
          dismissalKey(projectId, proposalFingerprint)
        ) !== null
      );
    } catch {
      return false;
    }
  }, [projectId, proposalFingerprint]);

  // SSR snapshot says "kept" so the server renders nothing; the client
  // snapshot then reveals the banner unless the choice was stored.
  const kept = useSyncExternalStore(subscribeKept, readKept, () => true);

  if (kept || applied || driftedCount === 0) return null;

  const loadPreview = () => {
    setError(null);
    setLoadingPreview(true);
    previewPlaybookReanchorAction(slug, eventId, projectId)
      .then((result) => {
        if (result.success && result.data) {
          setPreview(result.data);
        } else {
          setError(result.error ?? 'Re-anchor preview failed');
        }
      })
      .catch(() => setError('Re-anchor preview failed'))
      .finally(() => setLoadingPreview(false));
  };

  const openReview = () => {
    setReviewing(true);
    loadPreview();
  };

  const keepDates = () => {
    try {
      // Key by the freshest fingerprint in hand so "keep" covers exactly
      // the proposal the organizer looked at.
      window.localStorage.setItem(
        dismissalKey(projectId, preview?.fingerprint ?? proposalFingerprint),
        '1'
      );
    } catch {
      // Private-mode storage failure just means the banner returns next visit.
    }
    setReviewing(false);
    notifyKeptChanged();
  };

  const applyShift = () => {
    if (!preview) return;
    setError(null);
    startTransition(async () => {
      const result = await applyPlaybookReanchorAction(
        slug,
        eventId,
        projectId,
        preview.fingerprint
      );
      if (result.success) {
        setApplied(true);
        setReviewing(false);
        router.refresh();
      } else {
        setError(result.error ?? 'Failed to re-anchor Playbook dates');
        // The server refused a write set that no longer matches what was
        // reviewed — refresh the rows so the next confirm is informed.
        if (result.error?.includes('schedule changed since you reviewed')) {
          loadPreview();
        }
      }
    });
  };

  return (
    <div
      className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3"
      role="status"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-sm text-amber-100">
          <CalendarClock className="h-4 w-4 shrink-0" aria-hidden={true} />
          <span>
            {driftedCount} incomplete Playbook{' '}
            {driftedCount === 1 ? 'item is' : 'items are'} not on the{' '}
            {driftedCount === 1 ? 'day' : 'days'} the template expects for the
            current event start ({eventStartDay}) — usually because the event
            date changed after this project was generated. Dates are never
            moved without your say-so.
          </span>
        </p>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={openReview}
            className="rounded-md border border-amber-400/60 px-3 py-1.5 text-xs font-medium text-amber-100 hover:bg-amber-500/20"
          >
            Review &amp; shift dates
          </button>
          <button
            type="button"
            onClick={keepDates}
            className="rounded-md px-3 py-1.5 text-xs text-amber-200/80 hover:bg-amber-500/20"
          >
            Keep current dates
          </button>
        </div>
      </div>

      {reviewing && (
        <div className="mt-3 rounded-lg border border-gray-700 bg-gray-950/60 p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-white">
              Re-anchor to {eventStartDay}
            </h3>
            <button
              type="button"
              onClick={() => setReviewing(false)}
              className="rounded-md p-1 text-gray-400 hover:bg-gray-800 hover:text-white"
              aria-label="Close re-anchor review"
            >
              <X className="h-4 w-4" aria-hidden={true} />
            </button>
          </div>

          {loadingPreview && (
            <p className="mt-2 flex items-center gap-2 text-sm text-gray-400">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden={true} />
              Computing new dates…
            </p>
          )}

          {error && (
            <p className="mt-2 text-sm text-red-300" role="alert">
              {error}
            </p>
          )}

          {preview && !loadingPreview && (
            <div className="mt-2 space-y-3">
              {preview.milestoneChanges.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                    Milestones to shift
                  </h4>
                  <ul className="mt-1 divide-y divide-gray-800 rounded-lg border border-gray-800">
                    {preview.milestoneChanges.map((m) => (
                      <li
                        key={m.id}
                        className="flex items-center justify-between gap-3 px-3 py-1.5 text-sm"
                      >
                        <span className="text-gray-200">{m.name}</span>
                        <span className="shrink-0 text-xs text-gray-400">
                          {m.currentDueDay ?? 'no date'} → {m.newDueDay}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {preview.taskChanges.length > 0 && (
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                    Tasks to shift
                  </h4>
                  <ul className="mt-1 max-h-48 divide-y divide-gray-800 overflow-y-auto rounded-lg border border-gray-800">
                    {preview.taskChanges.map((t) => (
                      <li
                        key={t.id}
                        className="flex items-center justify-between gap-3 px-3 py-1.5 text-sm"
                      >
                        <span className="text-gray-200">{t.title}</span>
                        <span className="shrink-0 text-right text-xs text-gray-400">
                          start {t.currentStartDay ?? 'no date'} →{' '}
                          {t.newStartDay}
                          <br />
                          due {t.currentDueDay ?? 'no date'} → {t.newDueDay}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <p className="text-xs text-gray-500">
                Staying put: {preview.keptDoneCount} completed,{' '}
                {preview.keptUnmatchedCount} customized or renamed,{' '}
                {preview.unchangedCount} already on the right day. Completed
                items are never moved.
              </p>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={applyShift}
                  disabled={isPending}
                  className="rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-gray-950 hover:bg-amber-400 disabled:opacity-50"
                >
                  {isPending ? 'Shifting…' : 'Shift these dates'}
                </button>
                <button
                  type="button"
                  onClick={keepDates}
                  disabled={isPending}
                  className="rounded-md border border-gray-600 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-800 disabled:opacity-50"
                >
                  Keep current dates
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
