/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

'use client';

import { useState } from 'react';

type Score = 1 | 2 | 3;

export default function CsatCommentForm({
  token,
  initialScore = null,
}: {
  token: string;
  /** Optional preselect from email one-tap link query (?score=). */
  initialScore?: Score | null;
}) {
  const [score, setScore] = useState<Score | null>(initialScore);
  const [comment, setComment] = useState('');
  const [status, setStatus] = useState<'idle' | 'saving' | 'done' | 'error'>(
    'idle',
  );
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!score) return;
    setStatus('saving');
    setError(null);
    try {
      const res = await fetch(`/api/support/csat/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ score, comment }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error || 'Could not save rating');
        setStatus('error');
        return;
      }
      setStatus('done');
    } catch {
      setError('Network error');
      setStatus('error');
    }
  };

  if (status === 'done') {
    return (
      <p className="mt-6 text-emerald-300" role="status">
        Thanks for your feedback!
      </p>
    );
  }

  return (
    <div className="mt-6 space-y-4">
      <fieldset>
        <legend className="text-sm font-medium text-slate-200">
          How was your experience?
        </legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {(
            [
              { v: 3 as const, label: 'Great' },
              { v: 2 as const, label: 'Okay' },
              { v: 1 as const, label: 'Bad' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.v}
              type="button"
              onClick={() => setScore(opt.v)}
              className={
                score === opt.v
                  ? 'rounded-md bg-blue-600 px-4 py-2 text-sm text-white'
                  : 'rounded-md border border-slate-600 px-4 py-2 text-sm text-slate-200 hover:border-blue-500'
              }
            >
              {opt.label}
            </button>
          ))}
        </div>
      </fieldset>
      <label className="block text-sm text-slate-300">
        Optional comment
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={3}
          maxLength={2000}
          className="mt-1 w-full rounded-md border border-slate-600 bg-slate-950 px-3 py-2 text-sm text-white"
        />
      </label>
      {error ? (
        <p className="text-sm text-red-300" role="alert">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        disabled={!score || status === 'saving'}
        onClick={() => void submit()}
        className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
      >
        {status === 'saving' ? 'Saving…' : 'Submit rating'}
      </button>
    </div>
  );
}
