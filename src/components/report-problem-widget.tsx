/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

export type ReportProblemPrefill = {
  /** Registry error code (e.g. ERR_CLI_001) when reporting from a boundary. */
  errorCode?: string | null;
  /** Logical source label, e.g. "root", "organizer", "error-boundary". */
  source?: string | null;
};

type SubmitState = 'idle' | 'submitting' | 'sent' | 'error';

/**
 * "Report a problem" widget (#46a). Renders a toggle button; expands to a
 * one-field form (free-text description) and POSTs to
 * `/api/public/report-problem`, which persists a DomainEvent — see
 * `src/lib/error-reporting.ts` for why there's no dedicated table.
 *
 * Route + a coarse event slug are auto-captured from the current location;
 * the caller supplies `errorCode`/`source` when reporting from a boundary.
 */
export function ReportProblemWidget({
  prefill,
  className,
}: {
  prefill?: ReportProblemPrefill;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [state, setState] = useState<SubmitState>('idle');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = description.trim();
    if (!trimmed) return;

    setState('submitting');
    try {
      const path =
        typeof window !== 'undefined' ? window.location.pathname : '/';
      const eventSlugMatch = /^\/events\/([^/]+)/.exec(path);

      const res = await fetch('/api/public/report-problem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path,
          description: trimmed,
          errorCode: prefill?.errorCode ?? null,
          source: prefill?.source ?? null,
          eventSlug: eventSlugMatch ? eventSlugMatch[1] : null,
        }),
      });

      if (!res.ok && res.status !== 204) {
        setState('error');
        toast.error("Couldn't send your report. Please try again.");
        return;
      }

      setState('sent');
      setDescription('');
      toast.success('Thanks — your report was sent.');
    } catch {
      setState('error');
      toast.error("Couldn't send your report. Please try again.");
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={
          className ??
          'text-xs font-medium text-current underline underline-offset-2 opacity-80 hover:opacity-100'
        }
      >
        Report a problem
      </button>
    );
  }

  if (state === 'sent') {
    return (
      <p className={className ?? 'text-xs opacity-80'} role="status">
        Thanks — your report was sent.
      </p>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-2 flex flex-col gap-2"
      aria-label="Report a problem"
    >
      <Textarea
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder="What were you trying to do, and what happened instead?"
        rows={3}
        maxLength={2000}
        required
        disabled={state === 'submitting'}
        aria-label="Describe the problem"
      />
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={state === 'submitting' || !description.trim()}
        >
          {state === 'submitting' ? 'Sending…' : 'Send report'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setOpen(false)}
          disabled={state === 'submitting'}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
