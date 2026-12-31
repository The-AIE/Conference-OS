'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { useState } from 'react';
import type { PassAssignment } from './sponsor-dashboard-types';

export type PassChange =
  | { operation: 'assign' | 'reassign'; name: string | null; email: string }
  | { operation: 'resend' | 'revoke' };

const button = 'rounded-md border border-gray-300 bg-white px-3 py-2 text-xs font-medium disabled:opacity-50';
const field = 'mt-1 block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-base text-gray-900';

export default function PassControls({ assignment, busy, change }: {
  assignment: PassAssignment;
  busy: boolean;
  change: (input: PassChange) => void;
}) {
  const [editing, setEditing] = useState(false);
  const { recipient, delivery, expired } = assignment;
  return (
    <div className="mt-2 min-w-0 text-sm">
      {recipient && <p className="break-all text-gray-800">Assigned to {recipient}</p>}
      {expired ? <p className="text-amber-800">Delivery unavailable. Revoke this pass to release the seat.</p>
        : delivery === 'unconfirmed' ? <p className="text-amber-800">Delivery unconfirmed. Check the address before resending.</p>
        : delivery === 'sent' ? <p className="text-emerald-800">Email sent</p> : null}
      {editing && !expired ? (
        <form className="mt-2 space-y-2" onSubmit={event => {
          event.preventDefault();
          if (busy) return;
          const fields = new FormData(event.currentTarget);
          const email = String(fields.get('email') ?? '').trim();
          const name = String(fields.get('name') ?? '').trim() || null;
          if (email) change({ operation: recipient ? 'reassign' : 'assign', name, email });
        }}>
          <label className="block text-xs text-gray-700">Recipient email
            <input type="email" name="email" required maxLength={320} autoComplete="off" disabled={busy} className={field} />
          </label>
          <label className="block text-xs text-gray-700">Recipient name (optional)
            <input name="name" maxLength={100} autoComplete="off" disabled={busy} className={field} />
          </label>
          <p className="text-xs text-gray-600">Sending replaces the previous link for this seat.</p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy} className="rounded-md bg-[#0055FF] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
              {recipient ? 'Reassign and send' : 'Assign and send'}
            </button>
            <button type="button" disabled={busy} className={button} onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </form>
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          {!expired && recipient && (
            <button type="button" className={button} disabled={busy} onClick={() => change({ operation: 'resend' })}>Resend</button>
          )}
          {!expired && (
            <button type="button" className={button} disabled={busy} onClick={() => setEditing(true)}>
              {recipient ? 'Reassign' : 'Assign'}
            </button>
          )}
          <button type="button" className={button + ' text-red-700'} disabled={busy} onClick={() => change({ operation: 'revoke' })}>
            Revoke
          </button>
        </div>
      )}
    </div>
  );
}
