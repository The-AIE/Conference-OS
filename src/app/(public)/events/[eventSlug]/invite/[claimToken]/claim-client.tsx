/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { claimInviteRegistrationAction } from '../actions';
import {
  isQuestionVisible,
  questionAppliesToTicket,
  type PublicRegistrationQuestion,
  type RegistrationAnswerInput,
} from '@/lib/registration-questions';

type TicketOption = {
  id: string;
  name: string;
  priceCents: number;
  description: string | null;
};

type InviteData = {
  claimToken: string;
  email: string;
  name: string | null;
  listName: string;
  claimTokenExpiresAt: string | null;
  event: {
    slug: string;
    name: string;
    registrationQuestions: PublicRegistrationQuestion[];
  };
  tickets: TicketOption[];
};

function splitName(full: string | null): { first: string; last: string } {
  if (!full?.trim()) return { first: '', last: '' };
  const parts = full.trim().split(/\s+/);
  if (parts.length === 1) return { first: parts[0]!, last: '' };
  return {
    first: parts[0]!,
    last: parts.slice(1).join(' '),
  };
}

export default function InviteClaimClient({ invite }: { invite: InviteData }) {
  const router = useRouter();
  const nameParts = splitName(invite.name);
  const [answers, setAnswers] = useState<RegistrationAnswerInput>({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  /** Community / Beehiiv invite opt-in (#579) — unchecked by default. */
  const [communityInviteConsent, setCommunityInviteConsent] = useState(false);
  const [ticketTypeId, setTicketTypeId] = useState(
    invite.tickets[0]?.id ?? ''
  );

  const questions = invite.event.registrationQuestions;

  if (invite.tickets.length === 0) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-gray-900">
        <h1 className="text-3xl font-bold">Registration unavailable</h1>
        <p className="mt-3 text-gray-700">
          No public ticket types are open for {invite.event.name} right now.
          Contact the organizer for help.
        </p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-xl px-4 py-12 text-gray-900">
      <h1 className="text-3xl font-bold">You&apos;re invited</h1>
      <p className="mt-2 text-gray-700">{invite.event.name}</p>
      <p className="mt-1 text-sm text-gray-600">
        Complete registration with your invitation link
        {invite.listName ? ` (${invite.listName})` : ''}.
      </p>
      <form
        className="mt-8 space-y-5 rounded border bg-white p-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setLoading(true);
          setError('');
          const form = new FormData(e.currentTarget);
          const result = await claimInviteRegistrationAction({
            claimToken: invite.claimToken,
            eventSlug: invite.event.slug,
            firstName: String(form.get('firstName') ?? ''),
            lastName: String(form.get('lastName') ?? ''),
            email: String(form.get('email') ?? ''),
            ticketTypeId,
            answers,
            communityInviteConsent,
          });
          setLoading(false);
          if (result.error) {
            setError(result.error);
            return;
          }
          router.push(
            result.data!.confirmationToken
              ? `/events/${invite.event.slug}/confirmation?token=${encodeURIComponent(result.data!.confirmationToken)}`
              : `/events/${invite.event.slug}/confirmation`
          );
        }}
      >
        <label className="block text-sm font-medium">
          Ticket
          <select
            required
            value={ticketTypeId}
            onChange={(e) => setTicketTypeId(e.target.value)}
            className="mt-1 w-full rounded border px-3 py-2"
          >
            {invite.tickets.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.priceCents > 0
                  ? ` (invitation — complimentary)`
                  : ' (free)'}
              </option>
            ))}
          </select>
        </label>
        <input
          name="firstName"
          required
          maxLength={100}
          defaultValue={nameParts.first}
          className="w-full rounded border px-3 py-2"
          placeholder="First name"
          autoComplete="given-name"
        />
        <input
          name="lastName"
          required
          maxLength={100}
          defaultValue={nameParts.last}
          className="w-full rounded border px-3 py-2"
          placeholder="Last name"
          autoComplete="family-name"
        />
        <input
          name="email"
          type="email"
          required
          defaultValue={invite.email}
          className="w-full rounded border px-3 py-2"
          placeholder="Email"
          autoComplete="email"
        />
        {questions
          .filter(
            (q) =>
              ticketTypeId &&
              questionAppliesToTicket(q, ticketTypeId) &&
              isQuestionVisible(q, answers, questions)
          )
          .map((q) => {
            const value = answers[q.id];
            const setValue = (next: string | string[]) =>
              setAnswers((current) => ({ ...current, [q.id]: next }));
            return (
              <div key={q.id}>
                <label htmlFor={`invite-${q.id}`} className="block font-medium">
                  {q.label}
                  {q.required ? ' *' : ''}
                </label>
                {q.helpText && (
                  <p className="text-sm text-gray-600">{q.helpText}</p>
                )}
                {q.type === 'TEXTAREA' ? (
                  <textarea
                    id={`invite-${q.id}`}
                    required={q.required}
                    maxLength={4000}
                    value={typeof value === 'string' ? value : ''}
                    onChange={(e) => setValue(e.target.value)}
                    className="mt-1 w-full rounded border px-3 py-2"
                  />
                ) : q.type === 'SELECT' ? (
                  <select
                    id={`invite-${q.id}`}
                    required={q.required}
                    value={typeof value === 'string' ? value : ''}
                    onChange={(e) => setValue(e.target.value)}
                    className="mt-1 w-full rounded border px-3 py-2"
                  >
                    <option value="">Select</option>
                    {q.options.map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </select>
                ) : q.type === 'MULTISELECT' ? (
                  <select
                    id={`invite-${q.id}`}
                    multiple
                    required={q.required}
                    value={Array.isArray(value) ? value : []}
                    onChange={(e) =>
                      setValue(
                        Array.from(
                          e.target.selectedOptions,
                          (option) => option.value
                        )
                      )
                    }
                    className="mt-1 min-h-28 w-full rounded border px-3 py-2"
                  >
                    {q.options.map((option) => (
                      <option key={option}>{option}</option>
                    ))}
                  </select>
                ) : q.type === 'CHECKBOX' ? (
                  <input
                    id={`invite-${q.id}`}
                    type="checkbox"
                    required={q.required}
                    checked={value === 'true'}
                    onChange={(e) => setValue(String(e.target.checked))}
                    className="ml-3"
                  />
                ) : (
                  <input
                    id={`invite-${q.id}`}
                    type={
                      q.type === 'DATE'
                        ? 'date'
                        : q.type === 'NUMBER'
                          ? 'number'
                          : q.type === 'URL'
                            ? 'url'
                            : 'text'
                    }
                    required={q.required}
                    maxLength={4000}
                    value={typeof value === 'string' ? value : ''}
                    onChange={(e) => setValue(e.target.value)}
                    className="mt-1 w-full rounded border px-3 py-2"
                  />
                )}
              </div>
            );
          })}
        <label className="flex items-start gap-2 text-sm text-gray-600">
          <input
            type="checkbox"
            checked={communityInviteConsent}
            onChange={(e) => setCommunityInviteConsent(e.target.checked)}
            className="mt-0.5 rounded"
          />
          <span>
            <span className="font-medium text-gray-700">
              Join the community (optional)
            </span>
            {' — '}I want to receive community messages and invites by email
            (including Beehiiv community invites when enabled). Optional — not
            required to register. Change anytime via messaging preferences.
          </span>
        </label>
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        <button
          disabled={loading || !ticketTypeId}
          className="w-full rounded bg-blue-600 px-4 py-3 font-semibold text-white disabled:bg-gray-400"
        >
          {loading ? 'Registering…' : 'Complete registration'}
        </button>
      </form>
    </main>
  );
}
