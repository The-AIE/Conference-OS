/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Plus,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { InviteFunnelCounts } from '@/lib/invite-lists';
import { statusLabel } from '@/lib/invite-lists';
import {
  addInviteeAction,
  importInviteesCsvAction,
  removeInviteeAction,
  sendInviteListAction,
} from '../actions';

type InviteeRow = {
  id: string;
  email: string;
  name: string | null;
  status: string;
  suppressed: boolean;
  invitedAt: string | null;
  openedAt: string | null;
  registeredAt: string | null;
  registrationId: string | null;
  claimTokenExpiresAt: string | null;
};

type ListDetail = {
  id: string;
  name: string;
  source: string | null;
  createdAt: string;
  funnel: InviteFunnelCounts;
  invitees: InviteeRow[];
};

const fieldClass =
  'mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-gray-100 focus:border-blue-500 focus:outline-none';

function FunnelStat({
  label,
  value,
  accent,
}: {
  label: string;
  value: number;
  accent?: string;
}) {
  return (
    <div className="rounded-lg border border-gray-700 bg-gray-800/50 px-4 py-3">
      <p className="text-xs uppercase tracking-wide text-gray-500">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums ${accent ?? 'text-white'}`}>
        {value}
      </p>
    </div>
  );
}

export default function InviteListDetail({
  slug,
  eventName,
  list,
}: {
  slug: string;
  eventName: string;
  list: ListDetail;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [csvText, setCsvText] = useState('');
  const [showCsv, setShowCsv] = useState(false);

  const run = (
    fn: () => Promise<{
      success: boolean;
      error?: string;
      message?: string;
    }>
  ) => {
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.success) {
        setError(result.error || 'Something went wrong');
      } else {
        setMessage(result.message || 'Done');
        setEmail('');
        setName('');
        setCsvText('');
        setShowCsv(false);
        router.refresh();
      }
    });
  };

  return (
    <div className="p-6 space-y-6">
      <div>
        <Link
          href={`/organizer/events/${slug}/invites`}
          className="inline-flex items-center gap-1 text-sm text-gray-400 hover:text-gray-200"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden={true} />
          All lists
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-white">{list.name}</h1>
            <p className="text-sm text-gray-400 mt-1">
              Funnel for {eventName}
              {list.source ? ` · source: ${list.source}` : ''}
            </p>
          </div>
          <button
            type="button"
            disabled={isPending || list.funnel.pendingSend === 0}
            onClick={() => {
              if (
                !window.confirm(
                  `Send invites to ${list.funnel.pendingSend} not-yet-invited contact(s)? Opted-out emails will be suppressed instead of emailed.`
                )
              ) {
                return;
              }
              run(() => sendInviteListAction(slug, list.id));
            }}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            <Send className="h-4 w-4" aria-hidden={true} />
            Send invites
            {list.funnel.pendingSend > 0
              ? ` (${list.funnel.pendingSend})`
              : ''}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <FunnelStat label="Total" value={list.funnel.total} />
        <FunnelStat label="Pending send" value={list.funnel.pendingSend} />
        <FunnelStat label="Invited" value={list.funnel.invited} accent="text-blue-300" />
        <FunnelStat label="Opened" value={list.funnel.opened} accent="text-amber-300" />
        <FunnelStat
          label="Registered"
          value={list.funnel.registered}
          accent="text-emerald-300"
        />
        <FunnelStat
          label="Suppressed"
          value={list.funnel.suppressed}
          accent="text-gray-400"
        />
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300"
        >
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss">
            <X className="h-4 w-4" aria-hidden={true} />
          </button>
        </div>
      )}
      {message && (
        <div
          role="status"
          className="flex items-center justify-between rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200"
        >
          <span>{message}</span>
          <button type="button" onClick={() => setMessage(null)} aria-label="Dismiss">
            <X className="h-4 w-4" aria-hidden={true} />
          </button>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <form
          className="rounded-xl border border-gray-700 bg-gray-800/40 p-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(() =>
              addInviteeAction(slug, list.id, {
                email,
                name: name || null,
              })
            );
          }}
        >
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <Plus className="h-4 w-4 text-blue-400" aria-hidden={true} />
            Add invitee manually
          </h2>
          <label className="block text-xs text-gray-400">
            Email *
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={fieldClass}
              autoComplete="email"
            />
          </label>
          <label className="block text-xs text-gray-400">
            Name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={fieldClass}
              maxLength={200}
            />
          </label>
          <button
            type="submit"
            disabled={isPending || !email.trim()}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            Add
          </button>
        </form>

        <div className="rounded-xl border border-gray-700 bg-gray-800/40 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Upload className="h-4 w-4 text-blue-400" aria-hidden={true} />
              CSV import
            </h2>
            <button
              type="button"
              onClick={() => setShowCsv((v) => !v)}
              className="text-xs text-blue-400 hover:text-blue-300"
            >
              {showCsv ? 'Hide' : 'Show'}
            </button>
          </div>
          <p className="text-xs text-gray-500">
            Columns: <code className="text-gray-400">email</code>, optional{' '}
            <code className="text-gray-400">name</code>. Duplicates within the
            file and already on the list are skipped.
          </p>
          {showCsv && (
            <form
              className="space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                run(() => importInviteesCsvAction(slug, list.id, csvText));
              }}
            >
              <label className="block text-xs text-gray-400">
                Paste CSV
                <textarea
                  value={csvText}
                  onChange={(e) => setCsvText(e.target.value)}
                  rows={6}
                  className={`${fieldClass} font-mono text-xs`}
                  placeholder={'email,name\nalice@example.com,Alice\nbob@example.com,Bob'}
                />
              </label>
              <label className="block text-xs text-gray-400">
                Or choose a file
                <input
                  type="file"
                  accept=".csv,text/csv,text/plain"
                  className="mt-1 block w-full text-sm text-gray-400 file:mr-3 file:rounded file:border-0 file:bg-gray-700 file:px-3 file:py-1.5 file:text-gray-100"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const text = await file.text();
                    setCsvText(text);
                  }}
                />
              </label>
              <button
                type="submit"
                disabled={isPending || !csvText.trim()}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
              >
                Import CSV
              </button>
            </form>
          )}
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-gray-700">
        <table className="min-w-full text-sm text-left">
          <thead className="bg-gray-800/80 text-gray-400 text-xs uppercase tracking-wide">
            <tr>
              <th className="px-4 py-3 font-medium">Email</th>
              <th className="px-4 py-3 font-medium">Name</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Invited</th>
              <th className="px-4 py-3 font-medium">Opened</th>
              <th className="px-4 py-3 font-medium">Registered</th>
              <th className="px-4 py-3 font-medium sr-only">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-800">
            {list.invitees.length === 0 ? (
              <tr>
                <td
                  colSpan={7}
                  className="px-4 py-8 text-center text-gray-500"
                >
                  No invitees yet. Add manually or import a CSV.
                </td>
              </tr>
            ) : (
              list.invitees.map((inv) => (
                <tr key={inv.id} className="bg-gray-900/40">
                  <td className="px-4 py-2.5 text-gray-200">{inv.email}</td>
                  <td className="px-4 py-2.5 text-gray-400">
                    {inv.name || '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    <span
                      className={
                        inv.suppressed || inv.status === 'SUPPRESSED'
                          ? 'text-gray-500'
                          : inv.status === 'REGISTERED'
                            ? 'text-emerald-400'
                            : inv.status === 'OPENED'
                              ? 'text-amber-300'
                              : 'text-blue-300'
                      }
                    >
                      {statusLabel(inv.status)}
                      {inv.suppressed && inv.status !== 'SUPPRESSED'
                        ? ' (suppressed)'
                        : ''}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-gray-500 text-xs tabular-nums">
                    {inv.invitedAt
                      ? new Date(inv.invitedAt).toLocaleString()
                      : '—'}
                  </td>
                  <td className="px-4 py-2.5 text-gray-500 text-xs tabular-nums">
                    {inv.openedAt
                      ? new Date(inv.openedAt).toLocaleString()
                      : '—'}
                  </td>
                  <td className="px-4 py-2.5 text-gray-500 text-xs tabular-nums">
                    {inv.registeredAt
                      ? new Date(inv.registeredAt).toLocaleString()
                      : '—'}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      disabled={isPending}
                      onClick={() => {
                        if (!window.confirm(`Remove ${inv.email}?`)) return;
                        run(() =>
                          removeInviteeAction(slug, list.id, inv.id)
                        );
                      }}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-red-300 hover:bg-red-500/10 disabled:opacity-50"
                      aria-label={`Remove ${inv.email}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden={true} />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
