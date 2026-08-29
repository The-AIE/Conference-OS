'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, BookMarked, FileText } from 'lucide-react';
import { ErrorBanner } from '@/components/ui/error-banner';
import type { EventPlanViewModel } from '@/lib/event-plan-core';
import {
  FIGURE_ACK_UNAVAILABLE,
  FIGURE_ACK_VALUE_MOVED,
  effectiveFigureRejection,
  formatFigureValue,
  withoutExpiredFigureRejections,
  type FigureCardExtras,
} from '@/lib/event-plan-figure-core';
import {
  acknowledgePlanFigureAction,
  markPlanOfRecordAction,
  recordPlanDocumentAction,
} from '../plan-actions';

type FigureCard = EventPlanViewModel['figures'][number] &
  Partial<FigureCardExtras>;

type FigureRejection = {
  wasValue: number | null;
  liveValue: number | null;
};

export default function EventPlanView({
  slug,
  eventId,
  plan,
  readOnly,
}: {
  slug: string;
  eventId: string;
  plan: EventPlanViewModel;
  readOnly: boolean;
}) {
  const router = useRouter();
  const titleId = useId();
  const [error, setError] = useState<string | null>(null);
  const [docTitle, setDocTitle] = useState('');
  const [docKind, setDocKind] = useState('prospectus');
  const [docUrl, setDocUrl] = useState('');
  const [rejections, setRejections] = useState<Record<string, FigureRejection>>(
    {}
  );
  const [isPending, startTransition] = useTransition();

  // Sticky expiry for stored rejections (round-2/round-3 review): merely
  // gating a stale rejection at render is not enough -- if the value
  // later cycles back to wasValue/liveValue (room deactivated then
  // reactivated at old capacity), a suppressed-but-retained entry would
  // resurrect. Delete it the first render it is observed invalid. This is
  // the React-docs "adjust state while rendering" pattern (a guarded
  // same-component setState during render, which React applies before
  // committing), deliberately NOT an effect -- repo lint forbids
  // setState-in-effect, and the docs pattern avoids the cascading render.
  // withoutExpiredFigureRejections returns the same object when nothing
  // expired, so this setState is self-terminating.
  const nextRejections = withoutExpiredFigureRejections(
    plan.figures as FigureCard[],
    rejections
  );
  if (nextRejections !== rejections) {
    setRejections(nextRejections);
  }

  function refresh(fn: () => Promise<{ success: boolean; error?: string }>) {
    startTransition(async () => {
      const result = await fn();
      if (!result.success) {
        setError(result.error ?? 'Request failed');
        return;
      }
      setError(null);
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-gray-800 bg-gray-900/40 px-4 py-3">
        <div>
          <p className="text-xs uppercase tracking-wide text-gray-500">
            Plan of record
          </p>
          <h2 id={titleId} className="text-lg font-semibold text-white">
            {plan.name}
            <span className="ml-2 text-sm font-normal text-gray-400">
              rev {plan.revision}
            </span>
          </h2>
          {plan.anchorAt && (
            <p className="mt-1 text-xs text-gray-500">
              T+0 {plan.anchorAt.slice(0, 10)}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {plan.isOfRecord ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-700/60 bg-emerald-500/10 px-2 py-1 text-xs text-emerald-300">
              <BookMarked className="h-3 w-3" aria-hidden={true} /> Of record
            </span>
          ) : (
            !readOnly && (
              <button
                type="button"
                disabled={isPending}
                onClick={() =>
                  refresh(() =>
                    markPlanOfRecordAction(slug, eventId, plan.id)
                  )
                }
                className="rounded-md border border-gray-700 px-2 py-1 text-xs text-gray-300 hover:bg-gray-800"
              >
                Mark of record
              </button>
            )
          )}
        </div>
      </div>

      <ErrorBanner error={error} onDismiss={() => setError(null)} />

      <section aria-labelledby={`${titleId}-figures`}>
        <h3
          id={`${titleId}-figures`}
          className="mb-2 text-sm font-semibold text-white"
        >
          Bound figures
        </h3>
        <p className="mb-3 text-xs text-gray-500">
          Recomputed from live Room, TicketType, and Event rows. A flag means
          the underlying data moved since the last acknowledgement — the plan
          does not silently rewrite the number.
        </p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {plan.figures.map((raw) => {
            const figure = raw as FigureCard;
            const unavailable = Boolean(figure.unavailable);
            const rejection = effectiveFigureRejection(
              { unavailable, value: figure.value },
              rejections[figure.id]
            );
            const flagged =
              figure.staleState !== 'ok' || unavailable || Boolean(rejection);
            const shownValue = rejection ? rejection.liveValue : figure.value;
            const shownDisplay = rejection
              ? formatFigureValue(rejection.liveValue, figure.unit)
              : figure.display;
            const badge = rejection
              ? 'changed'
              : unavailable
                ? 'unavailable'
                : figure.staleState === 'unacked'
                  ? 'unacked'
                  : 'moved';
            const cardClass = rejection
              ? 'border-red-700/70 bg-red-500/10'
              : unavailable
                ? 'border-dashed border-amber-700/70 bg-amber-500/10'
                : flagged
                  ? 'border-amber-700/70 bg-amber-500/10'
                  : 'border-gray-800 bg-gray-900/40';
            const badgeClass = rejection
              ? 'text-red-300'
              : 'text-amber-300';
            const ackLabel = rejection
              ? `Review & acknowledge ${shownDisplay}`
              : `Acknowledge ${shownDisplay}`;

            return (
              <article
                key={figure.id}
                className={`rounded-lg border p-3 ${cardClass}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-xs uppercase tracking-wide text-gray-400">
                    {figure.label}
                  </p>
                  {flagged && (
                    <span
                      className={`inline-flex items-center gap-1 text-[10px] uppercase tracking-wide ${badgeClass}`}
                    >
                      <AlertTriangle className="h-3 w-3" aria-hidden={true} />
                      {badge}
                    </span>
                  )}
                </div>
                <p className="mt-1 font-mono text-xl text-white">
                  {shownDisplay}
                </p>
                {figure.meta && (
                  <p
                    className={`mt-1 text-[11px] ${
                      unavailable || flagged
                        ? rejection
                          ? 'text-red-200/80'
                          : 'text-amber-200/80'
                        : 'text-gray-400'
                    }`}
                  >
                    {figure.meta}
                  </p>
                )}
                {rejection && (
                  <p className="mt-1 text-xs text-red-200" aria-live="polite">
                    Moved while you were reviewing (was{' '}
                    {formatFigureValue(rejection.wasValue, figure.unit)}).
                    Nothing was acknowledged.
                  </p>
                )}
                {!rejection && flagged && !unavailable && (
                  <p className="mt-1 text-xs text-amber-200/80">
                    Last acked {figure.acknowledgedDisplay}
                  </p>
                )}
                {figure.dependants.length > 0 && (
                  <ul className="mt-2 space-y-0.5 text-[11px] text-gray-500">
                    {figure.dependants.map((d) => (
                      <li key={`${d.kind}-${d.id}`}>{d.label}</li>
                    ))}
                  </ul>
                )}
                {/* shownValue === null: nothing to acknowledge (e.g.
                    event_capacity with totalCapacity unset) — the server
                    rejects null acks, so don't offer the button. */}
                {!readOnly && flagged && !unavailable && shownValue !== null && (
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={() =>
                      startTransition(async () => {
                        const result = await acknowledgePlanFigureAction(
                          slug,
                          eventId,
                          plan.id,
                          figure.id,
                          shownValue
                        );
                        if (result.success) {
                          setRejections((prev) => {
                            const next = { ...prev };
                            delete next[figure.id];
                            return next;
                          });
                          setError(null);
                          router.refresh();
                          return;
                        }
                        if (result.code === FIGURE_ACK_VALUE_MOVED) {
                          setRejections((prev) => ({
                            ...prev,
                            [figure.id]: {
                              wasValue: shownValue,
                              liveValue: result.data?.liveValue ?? null,
                            },
                          }));
                          setError(null);
                          router.refresh();
                          return;
                        }
                        if (result.code === FIGURE_ACK_UNAVAILABLE) {
                          setRejections((prev) => {
                            const next = { ...prev };
                            delete next[figure.id];
                            return next;
                          });
                          setError(null);
                          router.refresh();
                          return;
                        }
                        setError(result.error ?? 'Request failed');
                      })
                    }
                    className={`mt-2 text-xs underline-offset-2 hover:underline ${
                      rejection ? 'text-red-200' : 'text-amber-200'
                    }`}
                  >
                    {ackLabel}
                  </button>
                )}
              </article>
            );
          })}
        </div>
      </section>

      <section aria-labelledby={`${titleId}-docs`}>
        <h3
          id={`${titleId}-docs`}
          className="mb-2 flex items-center gap-2 text-sm font-semibold text-white"
        >
          <FileText className="h-4 w-4" aria-hidden={true} /> Outbound documents
        </h3>
        <p className="mb-3 text-xs text-gray-500">
          Each artifact is stamped with this plan version so a later revision
          can answer what was quoted.
        </p>
        {plan.documents.length === 0 ? (
          <p className="text-xs text-gray-600">None recorded yet.</p>
        ) : (
          <ul className="space-y-1 text-sm text-gray-300">
            {plan.documents.map((doc) => (
              <li key={doc.id}>
                <span className="text-gray-500">{doc.kind}</span> · {doc.title}
                {doc.url ? (
                  <>
                    {' '}
                    ·{' '}
                    <a
                      href={doc.url}
                      className="text-blue-400 hover:underline"
                    >
                      link
                    </a>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {!readOnly && (
          <form
            className="mt-3 flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              refresh(async () => {
                const result = await recordPlanDocumentAction(
                  slug,
                  eventId,
                  plan.id,
                  { title: docTitle, kind: docKind, url: docUrl }
                );
                if (result.success) {
                  setDocTitle('');
                  setDocUrl('');
                }
                return result;
              });
            }}
          >
            <label className="text-xs text-gray-400">
              Title
              <input
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
                className="mt-1 block rounded-md border border-gray-700 bg-gray-900 px-2 py-1 text-sm text-white"
                required
              />
            </label>
            <label className="text-xs text-gray-400">
              Kind
              <select
                value={docKind}
                onChange={(e) => setDocKind(e.target.value)}
                className="mt-1 block rounded-md border border-gray-700 bg-gray-900 px-2 py-1 text-sm text-white"
              >
                <option value="prospectus">prospectus</option>
                <option value="letter">letter</option>
                <option value="quote">quote</option>
                <option value="other">other</option>
              </select>
            </label>
            <label className="text-xs text-gray-400">
              URL
              <input
                value={docUrl}
                onChange={(e) => setDocUrl(e.target.value)}
                className="mt-1 block rounded-md border border-gray-700 bg-gray-900 px-2 py-1 text-sm text-white"
              />
            </label>
            <button
              type="submit"
              disabled={isPending}
              className="rounded-md bg-gray-700 px-3 py-1 text-xs text-white"
            >
              Record against this version
            </button>
          </form>
        )}
      </section>

      {plan.sections.map((section) => (
        <section
          key={section.id}
          id={`plan-section-${section.sectionNumber}`}
          className="rounded-xl border border-gray-800 bg-gray-900/30 p-4"
        >
          <p className="font-mono text-xs text-blue-400/80">
            §{section.sectionNumber}
          </p>
          <h3 className="text-lg font-semibold text-white">{section.title}</h3>
          {section.prose && (
            <div className="mt-3 space-y-3 text-sm leading-relaxed text-gray-300">
              {section.prose.split('\n\n').map((para, i) => (
                <p key={i}>{para}</p>
              ))}
            </div>
          )}
          {section.tables.map((table, ti) => (
            <div key={ti} className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-sm">
                {table.headers.length > 0 && (
                  <thead>
                    <tr className="border-b border-gray-700 text-xs uppercase tracking-wide text-gray-500">
                      {table.headers.map((h, hi) => (
                        <th key={hi} className="px-2 py-1 font-medium">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                )}
                <tbody>
                  {table.rows.map((row, ri) => (
                    <tr key={ri} className="border-b border-gray-800">
                      {row.map((cell, ci) => (
                        <td key={ci} className="px-2 py-1.5 text-gray-300">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
