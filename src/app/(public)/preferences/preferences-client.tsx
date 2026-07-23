'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState, useTransition } from 'react';
import { PushEnableButton } from '@/components/push-enable-button';
import {
  CATEGORY_DESCRIPTIONS,
  CATEGORY_LABELS,
  CHANNEL_LABELS,
  COMM_CATEGORIES,
  COMM_CHANNELS,
  type CommCategory,
  type CommChannel,
  type PreferenceCell,
} from '@/lib/comm-preferences';
import {
  saveCommPreferencesAction,
  type PreferenceUpdate,
} from './actions';

type Props = {
  email: string;
  token: string | null;
  phone: string | null;
  cells: PreferenceCell[];
  accessMode: 'signed-in' | 'token';
  /** Server-side VAPID keys present. */
  vapidConfigured: boolean;
};

function cellKey(channel: CommChannel, category: CommCategory): string {
  return `${channel}:${category}`;
}

export function PreferencesClient({
  email,
  token,
  phone: initialPhone,
  cells,
  accessMode,
  vapidConfigured,
}: Props) {
  const initialMap = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const cell of cells) {
      map.set(cellKey(cell.channel, cell.category), cell.optedIn);
    }
    return map;
  }, [cells]);

  const [optIns, setOptIns] = useState<Record<string, boolean>>(() => {
    const record: Record<string, boolean> = {};
    for (const [key, value] of initialMap) {
      record[key] = value;
    }
    return record;
  });
  const [phone, setPhone] = useState(initialPhone ?? '');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function setCell(
    channel: CommChannel,
    category: CommCategory,
    optedIn: boolean
  ) {
    if (category === 'transactional') return;
    setOptIns((prev) => ({
      ...prev,
      [cellKey(channel, category)]: optedIn,
    }));
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setMessage(null);
    setError(null);

    const updates: PreferenceUpdate[] = [];
    for (const channel of COMM_CHANNELS) {
      for (const category of COMM_CATEGORIES) {
        const key = cellKey(channel, category);
        const optedIn =
          category === 'transactional' ? true : Boolean(optIns[key]);
        updates.push({ channel, category, optedIn });
      }
    }

    startTransition(async () => {
      const result = await saveCommPreferencesAction({
        email,
        token: token ?? undefined,
        phone: phone.trim() || null,
        updates,
      });
      if (result.success) {
        setMessage('Your messaging preferences were saved.');
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-8">
      <div className="rounded-lg border border-white/10 bg-white/5 p-4 text-sm text-white/80">
        <p>
          <span className="font-medium text-white">Contact:</span> {email}
        </p>
        <p className="mt-1 text-white/60">
          Access:{' '}
          {accessMode === 'signed-in'
            ? 'Signed-in account'
            : 'Secure email link (no login required)'}
        </p>
      </div>

      <div>
        <label
          htmlFor="pref-phone"
          className="mb-1 block text-sm font-medium text-white"
        >
          Mobile number (optional, for SMS preferences)
        </label>
        <input
          id="pref-phone"
          name="phone"
          type="tel"
          autoComplete="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="+1 919 555 0100"
          className="w-full max-w-md rounded-md border border-white/15 bg-space-900 px-3 py-2 text-white placeholder:text-white/40 focus:border-rocket-400 focus:outline-none focus:ring-1 focus:ring-rocket-400"
        />
      </div>

      <div className="overflow-x-auto rounded-xl border border-white/10">
        <table className="min-w-full text-left text-sm">
          <caption className="sr-only">
            Messaging opt-in preferences by channel and category
          </caption>
          <thead className="bg-white/5 text-white">
            <tr>
              <th scope="col" className="px-4 py-3 font-semibold">
                Category
              </th>
              {COMM_CHANNELS.map((channel) => (
                <th
                  key={channel}
                  scope="col"
                  className="px-4 py-3 font-semibold"
                >
                  {CHANNEL_LABELS[channel]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-white/10">
            {COMM_CATEGORIES.map((category) => {
              const isTransactional = category === 'transactional';
              return (
                <tr key={category} className="align-top">
                  <th
                    scope="row"
                    className="px-4 py-4 font-medium text-white"
                  >
                    <div>{CATEGORY_LABELS[category]}</div>
                    <p className="mt-1 text-xs font-normal leading-relaxed text-white/55">
                      {CATEGORY_DESCRIPTIONS[category]}
                    </p>
                  </th>
                  {COMM_CHANNELS.map((channel) => {
                    const key = cellKey(channel, category);
                    const checked = isTransactional
                      ? true
                      : Boolean(optIns[key]);
                    const id = `pref-${channel}-${category}`;
                    return (
                      <td key={channel} className="px-4 py-4">
                        <label
                          htmlFor={id}
                          className={`inline-flex items-center gap-2 ${
                            isTransactional
                              ? 'cursor-not-allowed text-white/50'
                              : 'cursor-pointer text-white'
                          }`}
                        >
                          <input
                            id={id}
                            type="checkbox"
                            checked={checked}
                            disabled={isTransactional || pending}
                            onChange={(e) =>
                              setCell(channel, category, e.target.checked)
                            }
                            className="h-4 w-4 rounded border-white/30 bg-space-900 text-rocket-500 focus:ring-rocket-400 disabled:opacity-60"
                          />
                          <span className="text-xs">
                            {isTransactional
                              ? 'Always on'
                              : checked
                                ? 'Opted in'
                                : 'Opted out'}
                          </span>
                        </label>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="text-xs leading-relaxed text-white/50">
        Transactional messages are service notices required to run your
        registration or account (CAN-SPAM). You can opt out of marketing,
        event updates, and community messages on email, SMS, and web push. For
        SMS, you can also reply STOP to any text. Web push is a bonus channel
        (not available on every device — iOS requires the installed Home Screen
        app); keep email or SMS on as a fallback.
      </p>

      <section
        aria-labelledby="push-device-heading"
        className="rounded-xl border border-white/10 bg-white/5 p-4"
      >
        <h2
          id="push-device-heading"
          className="text-base font-semibold text-white"
        >
          This device — web push
        </h2>
        <p className="mt-1 mb-3 text-sm text-white/60">
          After you opt into alerts above, enable push on this browser. We only
          ask for permission when you click the button — never on first load.
        </p>
        <PushEnableButton
          email={email}
          token={token}
          vapidConfigured={vapidConfigured}
        />
      </section>

      {message ? (
        <p
          role="status"
          className="rounded-md border border-green-500/30 bg-green-500/10 px-3 py-2 text-sm text-green-200"
        >
          {message}
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200"
        >
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={pending}
        className="inline-flex items-center rounded-md bg-rocket-500 px-4 py-2 text-sm font-semibold text-white hover:bg-rocket-400 disabled:opacity-60"
      >
        {pending ? 'Saving…' : 'Save preferences'}
      </button>
    </form>
  );
}
