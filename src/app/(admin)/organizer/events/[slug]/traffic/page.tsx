/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { Eye, Users, Link2, FileText } from 'lucide-react';

interface TrafficPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ days?: string }>;
}

export default async function TrafficPage({ params, searchParams }: TrafficPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);
  const { days: daysParam } = await searchParams;
  const days = Math.min(Math.max(parseInt(daysParam || '30', 10) || 30, 1), 365);

  const event = await prisma.event.findUnique({ where: { slug } });
  if (!event) notFound();

  // A server component renders once per request, so "now" is the request time.
  // eslint-disable-next-line react-hooks/purity -- see above
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const where = { eventId: event.id, createdAt: { gte: since } };

  const [totalViews, uniqueVisitors, topPages, topReferrers, dailyRaw] =
    await Promise.all([
      prisma.pageView.count({ where }),
      prisma.pageView
        .findMany({ where, select: { visitorId: true }, distinct: ['visitorId'] })
        .then((r) => r.length),
      prisma.pageView.groupBy({
        by: ['path'],
        where,
        _count: { path: true },
        orderBy: { _count: { path: 'desc' } },
        take: 10,
      }),
      prisma.pageView.groupBy({
        by: ['referrerHost'],
        where: { ...where, referrerHost: { not: null } },
        _count: { referrerHost: true },
        orderBy: { _count: { referrerHost: 'desc' } },
        take: 10,
      }),
      prisma.$queryRaw<{ day: Date; views: bigint }[]>`
        SELECT date_trunc('day', "createdAt") AS day, COUNT(*) AS views
        FROM "PageView"
        WHERE "eventId" = ${event.id} AND "createdAt" >= ${since}
        GROUP BY 1 ORDER BY 1`,
    ]);

  const daily = dailyRaw.map((d) => ({
    day: new Date(d.day),
    views: Number(d.views),
  }));
  const maxDaily = Math.max(1, ...daily.map((d) => d.views));
  const maxPage = Math.max(1, ...topPages.map((p) => p._count.path));
  const maxRef = Math.max(1, ...topReferrers.map((r) => r._count.referrerHost));

  const stat = [
    { label: `Page views (${days}d)`, value: totalViews, icon: Eye },
    { label: 'Unique visitors', value: uniqueVisitors, icon: Users },
    { label: 'Referring domains', value: topReferrers.length, icon: Link2 },
    { label: 'Pages viewed', value: topPages.length, icon: FileText },
  ];

  return (
    <div>
      <div className="mb-8 flex items-end justify-between">
        <div>
          <h1 className="text-3xl font-bold text-white">Traffic</h1>
          <p className="mt-1 text-gray-400">
            Web analytics for {event.name} — last {days} days
          </p>
        </div>
        <div className="flex gap-2 text-sm">
          {[7, 30, 90].map((d) => (
            <a
              key={d}
              href={`?days=${d}`}
              className={`rounded-md px-3 py-1.5 ${
                d === days
                  ? 'bg-blue-600 text-white'
                  : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
              }`}
            >
              {d}d
            </a>
          ))}
        </div>
      </div>

      {/* Stat cards */}
      <div className="mb-8 grid grid-cols-2 gap-4 lg:grid-cols-4">
        {stat.map((s) => {
          const Icon = s.icon;
          return (
            <div key={s.label} className="rounded-lg border border-gray-700 bg-gray-800/60 p-5">
              <div className="flex items-center gap-2 text-sm text-gray-400">
                <Icon className="h-4 w-4" /> {s.label}
              </div>
              <div className="mt-2 text-3xl font-bold text-white">{s.value}</div>
            </div>
          );
        })}
      </div>

      {/* Daily trend */}
      <div className="mb-8 rounded-lg border border-gray-700 bg-gray-800/60 p-5">
        <h2 className="mb-4 text-lg font-semibold text-white">Views per day</h2>
        {daily.length === 0 ? (
          <p className="text-sm text-gray-500">
            No traffic recorded yet. Views appear here once visitors hit the public pages.
          </p>
        ) : (
          <div className="flex h-40 items-end gap-1">
            {daily.map((d) => (
              <div
                key={d.day.toISOString()}
                className="group relative flex-1 rounded-t bg-blue-500/80 hover:bg-blue-400"
                style={{ height: `${(d.views / maxDaily) * 100}%`, minHeight: '2px' }}
                title={`${d.day.toLocaleDateString()} — ${d.views} views`}
              />
            ))}
          </div>
        )}
      </div>

      <div className="grid gap-8 lg:grid-cols-2">
        {/* Top pages */}
        <div className="rounded-lg border border-gray-700 bg-gray-800/60 p-5">
          <h2 className="mb-4 text-lg font-semibold text-white">Popular pages</h2>
          {topPages.length === 0 ? (
            <p className="text-sm text-gray-500">No data yet.</p>
          ) : (
            <ul className="space-y-3">
              {topPages.map((p) => (
                <li key={p.path}>
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="truncate text-gray-300">{p.path}</span>
                    <span className="ml-4 shrink-0 font-medium text-white">
                      {p._count.path}
                    </span>
                  </div>
                  <div className="h-1.5 rounded bg-gray-700">
                    <div
                      className="h-1.5 rounded bg-blue-500"
                      style={{ width: `${(p._count.path / maxPage) * 100}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Top referrers */}
        <div className="rounded-lg border border-gray-700 bg-gray-800/60 p-5">
          <h2 className="mb-4 text-lg font-semibold text-white">Referring sites</h2>
          {topReferrers.length === 0 ? (
            <p className="text-sm text-gray-500">
              No external referrers yet (direct visits don&apos;t count here).
            </p>
          ) : (
            <ul className="space-y-3">
              {topReferrers.map((r) => (
                <li key={r.referrerHost}>
                  <div className="mb-1 flex items-center justify-between text-sm">
                    <span className="truncate text-gray-300">{r.referrerHost}</span>
                    <span className="ml-4 shrink-0 font-medium text-white">
                      {r._count.referrerHost}
                    </span>
                  </div>
                  <div className="h-1.5 rounded bg-gray-700">
                    <div
                      className="h-1.5 rounded bg-orange-500"
                      style={{ width: `${(r._count.referrerHost / maxRef) * 100}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
