'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Form + live letter preview for #1062. No network calls, no persistence, no
 * email capture — everything happens in the browser against the pure composer.
 */

import { useMemo, useState } from 'react';
import { Check, Copy, Mail } from 'lucide-react';
import {
  composeJustificationLetter,
  type ComposedLetter,
  type JustificationEventFacts,
  type JustificationTicketFacts,
  type ResolvedJustificationConfig,
} from '@/lib/justification-letter';

type SerializedEvent = Omit<JustificationEventFacts, 'startDate' | 'endDate'> & {
  startDate: string | Date;
  endDate: string | Date | null;
};

type SerializedTicket = Omit<JustificationTicketFacts, 'saleEndsAt'> & {
  saleEndsAt: string | Date | null;
};

interface Props {
  event: SerializedEvent;
  tickets: SerializedTicket[];
  config: ResolvedJustificationConfig;
  /** Server-composed letter, shown until the reader edits anything. */
  initialLetter: ComposedLetter;
}

const FIELD_CLASS =
  'w-full rounded-md border border-gray-300 px-3 py-2 text-gray-900 shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-1 focus:ring-nebula-500';

const LABEL_CLASS =
  'mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-600';

export function ConvinceYourBossClient({
  event,
  tickets,
  config,
  initialLetter,
}: Props) {
  const [attendeeName, setAttendeeName] = useState('');
  const [role, setRole] = useState('');
  const [managerName, setManagerName] = useState('');
  const [goal, setGoal] = useState('');
  const [ticketIndex, setTicketIndex] = useState(0);
  const [copied, setCopied] = useState(false);

  // Dates cross the server/client boundary as strings; rehydrate once.
  const eventFacts = useMemo<JustificationEventFacts>(
    () => ({
      ...event,
      startDate: new Date(event.startDate),
      endDate: event.endDate ? new Date(event.endDate) : null,
    }),
    [event]
  );

  const ticketFacts = useMemo<JustificationTicketFacts[]>(
    () =>
      tickets.map((t) => ({
        ...t,
        saleEndsAt: t.saleEndsAt ? new Date(t.saleEndsAt) : null,
      })),
    [tickets]
  );

  const touched =
    attendeeName !== '' || role !== '' || managerName !== '' || goal !== '';

  const letter = useMemo<ComposedLetter>(() => {
    if (!touched && ticketIndex === 0) return initialLetter;
    return composeJustificationLetter({
      event: eventFacts,
      ticket: ticketFacts[ticketIndex] ?? null,
      config,
      form: { attendeeName, role, managerName, goal },
    });
  }, [
    touched,
    ticketIndex,
    initialLetter,
    eventFacts,
    ticketFacts,
    config,
    attendeeName,
    role,
    managerName,
    goal,
  ]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(
        `Subject: ${letter.subject}\n\n${letter.body}`
      );
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard can be denied by permissions policy; the letter is selectable
      // on screen either way, so fail quietly rather than alarm the reader.
      setCopied(false);
    }
  }

  const mailtoHref = `mailto:?subject=${encodeURIComponent(
    letter.subject
  )}&body=${encodeURIComponent(letter.body)}`;

  return (
    <div className="mt-10 grid gap-8 lg:grid-cols-5">
      {/* ---------------------------------------------------------------- */}
      <section className="lg:col-span-2" aria-labelledby="cyb-details">
        <h2
          id="cyb-details"
          className="mb-4 text-sm font-semibold uppercase tracking-wide text-gray-900"
        >
          Your details
        </h2>

        <div className="space-y-4 rounded-lg border border-gray-200 bg-white p-5">
          <div>
            <label className={LABEL_CLASS} htmlFor="cyb-name">
              Your name
            </label>
            <input
              id="cyb-name"
              className={FIELD_CLASS}
              value={attendeeName}
              onChange={(e) => setAttendeeName(e.target.value)}
              autoComplete="name"
            />
          </div>

          <div>
            <label className={LABEL_CLASS} htmlFor="cyb-role">
              Your role <span className="normal-case">(optional)</span>
            </label>
            <input
              id="cyb-role"
              className={FIELD_CLASS}
              value={role}
              onChange={(e) => setRole(e.target.value)}
              autoComplete="organization-title"
            />
          </div>

          <div>
            <label className={LABEL_CLASS} htmlFor="cyb-manager">
              Manager&apos;s name
            </label>
            <input
              id="cyb-manager"
              className={FIELD_CLASS}
              value={managerName}
              onChange={(e) => setManagerName(e.target.value)}
            />
          </div>

          {ticketFacts.length > 1 && (
            <div>
              <label className={LABEL_CLASS} htmlFor="cyb-ticket">
                Ticket
              </label>
              <select
                id="cyb-ticket"
                className={FIELD_CLASS}
                value={ticketIndex}
                onChange={(e) => setTicketIndex(Number(e.target.value))}
              >
                {ticketFacts.map((t, i) => (
                  <option key={`${t.name}-${i}`} value={i}>
                    {t.name} — ${(t.price / 100).toLocaleString('en-US')}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className={LABEL_CLASS} htmlFor="cyb-goal">
              What you want to bring back{' '}
              <span className="normal-case">(optional)</span>
            </label>
            <textarea
              id="cyb-goal"
              className={FIELD_CLASS}
              rows={3}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
            />
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------------------- */}
      <section className="lg:col-span-3" aria-labelledby="cyb-letter">
        <h2
          id="cyb-letter"
          className="mb-4 text-sm font-semibold uppercase tracking-wide text-gray-900"
        >
          Your letter
        </h2>

        <div className="rounded-lg border border-gray-200 bg-white p-5">
          <p className={LABEL_CLASS}>Subject</p>
          <p className="mb-4 font-medium text-gray-900">{letter.subject}</p>

          <p className={LABEL_CLASS}>Message</p>
          <pre className="max-h-[28rem] overflow-y-auto whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-gray-800">
            {letter.body}
          </pre>

          <div className="mt-5 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-2 rounded-md bg-nebula-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-nebula-700"
            >
              {copied ? (
                <Check className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Copy className="h-4 w-4" aria-hidden="true" />
              )}
              {copied ? 'Copied' : 'Copy letter'}
            </button>

            <a
              href={mailtoHref}
              className="inline-flex items-center gap-2 rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50"
            >
              <Mail className="h-4 w-4" aria-hidden="true" />
              Open in email
            </a>
          </div>

          {/* Announce the copy result for screen readers. */}
          <p role="status" aria-live="polite" className="sr-only">
            {copied ? 'Letter copied to clipboard' : ''}
          </p>
        </div>
      </section>
    </div>
  );
}
