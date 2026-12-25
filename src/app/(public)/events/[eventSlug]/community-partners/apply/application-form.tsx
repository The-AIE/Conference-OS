'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { useRef, useState, type FormEvent } from 'react';
import { submitCommunityPartnerApplication } from './actions';

const field = 'mt-1 block w-full rounded-md border border-neutral-400 bg-white px-3 py-2 text-neutral-950';

export default function ApplicationForm({ eventSlug }: { eventSlug: string }) {
  const [rows, setRows] = useState([0]);
  const next = useRef(1);
  const retry = useRef('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? '');
    setBusy(true);
    setError('');
    try {
      retry.current ||= crypto.randomUUID();
      const result = await submitCommunityPartnerApplication(eventSlug, {
        groupName: value('groupName'), website: value('website'), description: value('description'),
        retryKey: retry.current,
        organizers: rows.map(id => ({ name: value('name-' + id), email: value('email-' + id) })),
      }, value('companyUrl'));
      if (result.success) setSaved(true);
      else setError(result.error);
    } catch {
      setError('We could not confirm receipt. Try again on this page to avoid a duplicate.');
    } finally {
      setBusy(false);
    }
  }

  if (saved) return <p role="status">Application received. The event team will review it before granting access.</p>;
  return (
    <form onSubmit={submit}>
      <p className="mb-6">Add your group and its organizers. We’ll send a receipt to the first organizer.</p>
      <fieldset disabled={busy} className="space-y-5">
        <label className="block">Group name<input className={field} name="groupName" required maxLength={180} /></label>
        <label className="block">Website (optional)<input className={field} name="website" type="url" maxLength={2048} /></label>
        <label className="block">About your group (optional)<textarea className={field} name="description" rows={4} maxLength={2000} /></label>
        <label hidden>Leave blank<input name="companyUrl" autoComplete="off" tabIndex={-1} /></label>
        {rows.map((id, index) => (
          <fieldset key={id} className="space-y-3 rounded-lg border p-4">
            <legend className="px-1 font-semibold">Organizer {index + 1}</legend>
            <label className="block">Full name<input className={field} name={'name-' + id} maxLength={180} required /></label>
            <label className="block">Email<input className={field} name={'email-' + id} type="email" maxLength={254} required /></label>
            {index > 0 && <button type="button" className="underline" onClick={() => setRows(rows.filter(row => row !== id))}>
              Remove organizer {index + 1}
            </button>}
          </fieldset>
        ))}
        {rows.length < 20 && <button type="button" className="block underline" onClick={() => setRows([...rows, next.current++])}>
          Add another organizer
        </button>}
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <button type="submit" className="rounded-md bg-primary px-5 py-3 font-semibold text-primary-foreground disabled:opacity-60">
          {busy ? 'Submitting…' : 'Submit application'}
        </button>
      </fieldset>
    </form>
  );
}
