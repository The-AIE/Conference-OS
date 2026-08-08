'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Download, Loader2, Quote, Trash2 } from 'lucide-react';
import {
  createManualPullQuote,
  deleteSessionPullQuote,
  extractSessionPullQuotes,
  updateSessionPullQuote,
} from './actions';

type QuoteRow = {
  id: string;
  quoteText: string;
  speakerName: string | null;
  status: string;
  source: string;
  sourceExcerpt: string | null;
  displayOrder: number;
  publishedAt: string | null;
  updatedAt: string;
  cardImageUrl: string;
  downloadName: string;
};

type SessionRow = {
  id: string;
  title: string;
  speakerName: string | null;
  startTime: string;
  hasRecording: boolean;
  hasDescription: boolean;
  quotes: QuoteRow[];
};

const STATUS_STYLES: Record<string, string> = {
  CANDIDATE: 'bg-slate-100 text-slate-700',
  SELECTED: 'bg-blue-100 text-blue-800',
  PUBLISHED: 'bg-emerald-100 text-emerald-800',
  REJECTED: 'bg-rose-100 text-rose-800',
};

export function PullQuotesClient({
  event,
  sessions,
  readOnly,
}: {
  event: { id: string; name: string; slug: string };
  sessions: SessionRow[];
  readOnly: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [activeSessionId, setActiveSessionId] = useState(sessions[0]?.id ?? '');
  const [transcript, setTranscript] = useState('');
  const [manualQuote, setManualQuote] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editDrafts, setEditDrafts] = useState<Record<string, string>>({});

  const active = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null,
    [sessions, activeSessionId],
  );

  function run(action: () => Promise<void>) {
    setMessage(null);
    setError(null);
    startTransition(async () => {
      try {
        await action();
        router.refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Something went wrong');
      }
    });
  }

  if (!active) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-12">
        <h1 className="text-2xl font-bold text-white">Pull-quote cards</h1>
        <p className="mt-3 text-gray-400">
          Add sessions to the schedule first, then extract pull quotes from transcripts.
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-8">
      <header>
        <p className="text-xs font-semibold uppercase tracking-wider text-gray-400">
          {event.name}
        </p>
        <h1 className="mt-1 flex items-center gap-2 text-2xl font-bold text-white">
          <Quote className="size-6 text-nebula-400" aria-hidden />
          Speaker pull-quote cards
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-gray-400">
          Extract 2–3 shareable quotes per session from a transcript, edit them,
          generate branded cards, and publish only after review. Nothing auto-publishes.
        </p>
        {readOnly && (
          <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Demo preview is read-only. Sign in as admin to extract or publish quotes.
          </p>
        )}
      </header>

      {(message || error) && (
        <div
          role="status"
          className={`rounded-md px-3 py-2 text-sm ${
            error ? 'bg-rose-50 text-rose-800' : 'bg-emerald-50 text-emerald-800'
          }`}
        >
          {error ?? message}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
        <aside className="space-y-1">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">
            Sessions
          </p>
          {sessions.map((s) => {
            const published = s.quotes.filter((q) => q.status === 'PUBLISHED').length;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setActiveSessionId(s.id)}
                className={`w-full rounded-lg border px-3 py-2 text-left text-sm transition ${
                  s.id === active.id
                    ? 'border-nebula-400 bg-nebula-50 text-nebula-900'
                    : 'border-slate-200 bg-white text-slate-900 hover:border-slate-300'
                }`}
              >
                <span className="line-clamp-2 font-medium">{s.title}</span>
                <span className="mt-0.5 block text-xs text-slate-500">
                  {s.speakerName ?? 'No speaker'}
                  {published > 0 ? ` · ${published} live` : ''}
                </span>
              </button>
            );
          })}
        </aside>

        <section className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-semibold text-slate-900">{active.title}</h2>
            <p className="mt-1 text-sm text-slate-600">
              {active.speakerName ?? 'Speaker TBD'}
              {active.hasRecording ? ' · recording attached' : ''}
              {active.hasDescription ? ' · description available as weak fallback' : ''}
            </p>

            {!readOnly && (
              <>
                <label className="mt-4 block text-sm font-medium text-slate-700">
                  Session transcript
                  <textarea
                    value={transcript}
                    onChange={(e) => setTranscript(e.target.value)}
                    rows={8}
                    placeholder="Paste transcript text here (from Fireflies / #165 intake or manual notes). Extraction never auto-publishes."
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-200"
                  />
                </label>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() =>
                      run(async () => {
                        const res = await extractSessionPullQuotes({
                          eventSlug: event.slug,
                          sessionId: active.id,
                          transcriptText: transcript,
                          replaceCandidates: false,
                        });
                        if (!res.ok) {
                          setError(res.error);
                          return;
                        }
                        setMessage(
                          `Created ${res.created} candidate${res.created === 1 ? '' : 's'}${
                            res.usedAi ? ' (AI)' : ' (heuristic)'
                          }. Review before publishing.`,
                        );
                        setTranscript('');
                      })
                    }
                    className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-60"
                  >
                    {pending ? <Loader2 className="size-4 animate-spin" /> : null}
                    Extract candidates
                  </button>
                </div>

                <div className="mt-6 border-t border-slate-100 pt-4">
                  <label className="block text-sm font-medium text-slate-700">
                    Or add a manual quote
                    <textarea
                      value={manualQuote}
                      onChange={(e) => setManualQuote(e.target.value)}
                      rows={3}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-200"
                      placeholder="Paste a single pull quote…"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={pending || !manualQuote.trim()}
                    onClick={() =>
                      run(async () => {
                        const res = await createManualPullQuote({
                          eventSlug: event.slug,
                          sessionId: active.id,
                          quoteText: manualQuote,
                          speakerName: active.speakerName ?? undefined,
                        });
                        if (!res.ok) {
                          setError(res.error);
                          return;
                        }
                        setMessage('Manual quote added as Selected — ready for card download.');
                        setManualQuote('');
                      })
                    }
                    className="mt-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
                  >
                    Add manual quote
                  </button>
                </div>
              </>
            )}
          </div>

          <div className="space-y-4">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
              Quotes ({active.quotes.length})
            </h3>
            {active.quotes.length === 0 && (
              <p className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
                No quotes yet. Paste a transcript and extract candidates, or add one manually.
              </p>
            )}
            {active.quotes.map((q) => {
              const draft = editDrafts[q.id] ?? q.quoteText;
              const canCard = q.status === 'SELECTED' || q.status === 'PUBLISHED';
              return (
                <article
                  key={q.id}
                  className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                        STATUS_STYLES[q.status] ?? STATUS_STYLES.CANDIDATE
                      }`}
                    >
                      {q.status}
                    </span>
                    <span className="text-xs text-slate-500">{q.source}</span>
                    {q.speakerName && (
                      <span className="text-xs text-slate-600">— {q.speakerName}</span>
                    )}
                  </div>

                  {readOnly ? (
                    <p className="mt-3 text-sm leading-relaxed text-slate-800">
                      “{q.quoteText}”
                    </p>
                  ) : (
                    <textarea
                      value={draft}
                      onChange={(e) =>
                        setEditDrafts((prev) => ({ ...prev, [q.id]: e.target.value }))
                      }
                      rows={3}
                      className="mt-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-200"
                    />
                  )}

                  {q.sourceExcerpt && (
                    <p className="mt-2 text-xs text-slate-400">
                      Context: {q.sourceExcerpt}
                    </p>
                  )}

                  <div className="mt-3 flex flex-wrap gap-2">
                    {!readOnly && (
                      <>
                        <button
                          type="button"
                          disabled={pending || draft === q.quoteText}
                          onClick={() =>
                            run(async () => {
                              const res = await updateSessionPullQuote({
                                eventSlug: event.slug,
                                quoteId: q.id,
                                quoteText: draft,
                              });
                              if (!res.ok) {
                                setError(res.error);
                                return;
                              }
                              setMessage('Quote text saved.');
                            })
                          }
                          className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50"
                        >
                          Save edit
                        </button>
                        {q.status !== 'SELECTED' && q.status !== 'PUBLISHED' && (
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              run(async () => {
                                const res = await updateSessionPullQuote({
                                  eventSlug: event.slug,
                                  quoteId: q.id,
                                  status: 'SELECTED',
                                });
                                if (!res.ok) {
                                  setError(res.error);
                                  return;
                                }
                                setMessage('Selected for card download.');
                              })
                            }
                            className="rounded-md border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-900 hover:bg-blue-100 disabled:opacity-50"
                          >
                            Select
                          </button>
                        )}
                        {q.status !== 'PUBLISHED' && (
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              run(async () => {
                                const res = await updateSessionPullQuote({
                                  eventSlug: event.slug,
                                  quoteId: q.id,
                                  status: 'PUBLISHED',
                                });
                                if (!res.ok) {
                                  setError(res.error);
                                  return;
                                }
                                setMessage('Published to recap + speaker pages.');
                              })
                            }
                            className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
                          >
                            Publish
                          </button>
                        )}
                        {q.status === 'PUBLISHED' && (
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              run(async () => {
                                const res = await updateSessionPullQuote({
                                  eventSlug: event.slug,
                                  quoteId: q.id,
                                  status: 'SELECTED',
                                });
                                if (!res.ok) {
                                  setError(res.error);
                                  return;
                                }
                                setMessage('Unpublished (still selected for download).');
                              })
                            }
                            className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50"
                          >
                            Unpublish
                          </button>
                        )}
                        {q.status !== 'REJECTED' && (
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              run(async () => {
                                const res = await updateSessionPullQuote({
                                  eventSlug: event.slug,
                                  quoteId: q.id,
                                  status: 'REJECTED',
                                });
                                if (!res.ok) {
                                  setError(res.error);
                                  return;
                                }
                                setMessage('Rejected.');
                              })
                            }
                            className="rounded-md border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-50 disabled:opacity-50"
                          >
                            Reject
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() =>
                            run(async () => {
                              const res = await deleteSessionPullQuote(event.slug, q.id);
                              if (!res.ok) {
                                setError(res.error);
                                return;
                              }
                              setMessage('Quote deleted.');
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                        >
                          <Trash2 className="size-3.5" />
                          Delete
                        </button>
                      </>
                    )}
                    {canCard && (
                      <a
                        href={q.cardImageUrl}
                        download={q.downloadName}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700"
                      >
                        <Download className="size-3.5" />
                        Download card
                      </a>
                    )}
                  </div>

                  {canCard && (
                    <div className="mt-4 overflow-hidden rounded-lg border border-slate-200">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={q.cardImageUrl}
                        alt={`Pull-quote card: ${q.quoteText.slice(0, 80)}`}
                        className="w-full"
                        style={{ aspectRatio: '1200/630', objectFit: 'cover' }}
                      />
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
