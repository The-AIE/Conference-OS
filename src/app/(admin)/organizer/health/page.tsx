/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireAdmin } from '@/lib/auth';
import {
  loadRecentNotFoundSpikes,
  loadTopNotFoundHits,
  NOT_FOUND_SPIKE_THRESHOLD,
} from '@/lib/not-found-reporting';
import {
  loadLatestLinkCheckRun,
  loadRecentLinkCheckFailures,
} from '@/lib/link-check';
import { AlertTriangle, ExternalLink, Link2, ShieldAlert } from 'lucide-react';

interface PageProps {
  searchParams?: Promise<{ days?: string | string[] }>;
}

function first(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? '';
  return value ?? '';
}

function resolveDays(raw: string): number {
  const daysRaw = Number.parseInt(raw, 10);
  if (Number.isSafeInteger(daysRaw) && daysRaw > 0) {
    return Math.min(daysRaw, 90);
  }
  return 14;
}

/** Load health aggregates outside the render body (Date.now purity rule). */
async function loadHealthSnapshot(days: number) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const [top404s, spikes, failures, lastRun] = await Promise.all([
    loadTopNotFoundHits({ since, limit: 25 }),
    loadRecentNotFoundSpikes({ since, limit: 10 }),
    loadRecentLinkCheckFailures({ since, limit: 50 }),
    loadLatestLinkCheckRun(),
  ]);
  return { top404s, spikes, failures, lastRun };
}

export default async function OrganizerHealthPage({ searchParams }: PageProps) {
  await requireAdmin();
  const params = await searchParams;
  const days = resolveDays(first(params?.days));
  const { top404s, spikes, failures, lastRun } = await loadHealthSnapshot(days);

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <div className="mb-8">
        <h1 className="text-3xl font-bold text-white">Site health</h1>
        <p className="mt-1 text-gray-400">
          Sampled 404 traffic and outbound link-check failures (last {days}{' '}
          days). Broken inbound newsletter/social links and rotting speaker
          URLs surface here without a dedicated schema table.
        </p>
        <div className="mt-3 flex flex-wrap gap-2 text-sm">
          {[7, 14, 30, 90].map((d) => (
            <Link
              key={d}
              href={`/organizer/health?days=${d}`}
              className={`rounded-md px-3 py-1.5 ${
                d === days
                  ? 'bg-blue-600 text-white'
                  : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
              }`}
            >
              {d}d
            </Link>
          ))}
        </div>
      </div>

      {spikes.length > 0 ? (
        <section className="mb-8 rounded-lg border border-amber-700/60 bg-amber-950/30 p-4">
          <div className="mb-3 flex items-center gap-2 text-amber-200">
            <ShieldAlert className="h-5 w-5" aria-hidden />
            <h2 className="text-lg font-semibold">
              404 spikes (≥{NOT_FOUND_SPIKE_THRESHOLD}/hour sampled)
            </h2>
          </div>
          <ul className="space-y-2 text-sm text-amber-100/90">
            {spikes.map((s) => (
              <li
                key={`${s.path}-${s.at}`}
                className="flex flex-wrap items-baseline justify-between gap-2"
              >
                <code className="rounded bg-black/30 px-1.5 py-0.5">
                  {s.path}
                </code>
                <span>
                  {s.count} hits · {new Date(s.at).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="mb-10">
        <div className="mb-3 flex items-center gap-2 text-white">
          <AlertTriangle className="h-5 w-5 text-rose-400" aria-hidden />
          <h2 className="text-xl font-semibold">Top 404 paths</h2>
        </div>
        {top404s.length === 0 ? (
          <p className="text-sm text-gray-400">
            No sampled 404 hits in this window. Hits are rate-limited and
            sampled (external referrers always kept).
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-gray-700">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-gray-800 text-gray-300">
                <tr>
                  <th className="px-3 py-2 font-medium">Path</th>
                  <th className="px-3 py-2 font-medium">Count</th>
                  <th className="px-3 py-2 font-medium">Top referrers</th>
                  <th className="px-3 py-2 font-medium">Last seen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {top404s.map((row) => (
                  <tr key={row.path} className="text-gray-200">
                    <td className="px-3 py-2 font-mono text-xs sm:text-sm">
                      {row.path}
                    </td>
                    <td className="px-3 py-2 tabular-nums">{row.count}</td>
                    <td className="px-3 py-2 text-gray-400">
                      {row.referrers
                        .map((r) => `${r.referrer} (${r.count})`)
                        .join(', ') || '—'}
                    </td>
                    <td className="px-3 py-2 text-gray-400 whitespace-nowrap">
                      {new Date(row.lastSeenAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-white">
            <Link2 className="h-5 w-5 text-sky-400" aria-hidden />
            <h2 className="text-xl font-semibold">Outbound link failures</h2>
          </div>
          {lastRun ? (
            <p className="text-xs text-gray-400">
              Last run {new Date(lastRun.finishedAt).toLocaleString()}:{' '}
              {lastRun.checked} checked, {lastRun.failures} failed
            </p>
          ) : (
            <p className="text-xs text-gray-500">
              Weekly Inngest job has not recorded a run yet
            </p>
          )}
        </div>
        {failures.length === 0 ? (
          <p className="text-sm text-gray-400">
            No outbound failures recorded. The weekly job probes speaker,
            sponsor, slides, recording, and booth CTA URLs.
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-gray-700">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-gray-800 text-gray-300">
                <tr>
                  <th className="px-3 py-2 font-medium">Label</th>
                  <th className="px-3 py-2 font-medium">URL</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Source</th>
                  <th className="px-3 py-2 font-medium">Edit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {failures.map((f, i) => (
                  <tr key={`${f.url}-${f.entityId}-${i}`} className="text-gray-200">
                    <td className="px-3 py-2">{f.label}</td>
                    <td className="max-w-xs truncate px-3 py-2 font-mono text-xs">
                      <a
                        href={f.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sky-400 hover:underline"
                      >
                        {f.url}
                      </a>
                    </td>
                    <td className="px-3 py-2 tabular-nums text-rose-300">
                      {f.status ?? f.error ?? '—'}
                    </td>
                    <td className="px-3 py-2 text-gray-400">{f.source}</td>
                    <td className="px-3 py-2">
                      {f.editHref ? (
                        <Link
                          href={f.editHref}
                          className="inline-flex items-center gap-1 text-blue-400 hover:underline"
                        >
                          Edit
                          <ExternalLink className="h-3 w-3" aria-hidden />
                        </Link>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
