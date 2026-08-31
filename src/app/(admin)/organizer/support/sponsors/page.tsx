/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireAdminOrDemoSessionForOrganizerHome } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { SPONSORS_QUEUE_SLUG } from '@/lib/support/defaults';
import { formatCaseSubjectToken } from '@/lib/support/thread';
import {
  SUPPORT_CASE_STATUS_LABELS,
  isSupportCaseStatus,
} from '@/lib/support/status';
import {
  suggestEventIdFromSubject,
} from '@/lib/support/cross-event-routing';
import {
  allEventsSponsorsCaseWhere,
  sponsorsInboxEventAccessWhere,
} from '@/lib/support/unrouted-inbound';
import { SupportPriorityBadge } from '@/app/(admin)/organizer/events/[slug]/support/support-ui';
import NeedsEventClient from './needs-event-client';

export default async function AllEventsSponsorsInboxPage() {
  const access = await requireAdminOrDemoSessionForOrganizerHome();
  const demoOnly = access.mode === 'demo';
  const readOnly = access.readOnly;

  const [cases, unrouted, events] = await Promise.all([
    prisma.supportCase.findMany({
      where: allEventsSponsorsCaseWhere(demoOnly),
      orderBy: { updatedAt: 'desc' },
      take: 100,
      select: {
        id: true,
        number: true,
        subject: true,
        status: true,
        priority: true,
        fromEmail: true,
        updatedAt: true,
        event: { select: { name: true, slug: true, demoMode: true } },
        queue: { select: { name: true, slug: true } },
      },
    }),
    demoOnly
      ? Promise.resolve([])
      : prisma.unroutedInboundEmail.findMany({
          where: { resolvedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 50,
          select: {
            id: true,
            fromEmail: true,
            toEmail: true,
            subject: true,
            reason: true,
            createdAt: true,
          },
        }),
    prisma.event.findMany({
      where: sponsorsInboxEventAccessWhere(demoOnly),
      select: { id: true, name: true, slug: true, status: true },
      orderBy: { startDate: 'desc' },
    }),
  ]);

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-7xl">
        <header className="mb-6">
          <h1 className="text-3xl font-bold">All events — Sponsors</h1>
          <p className="mt-2 text-gray-400">
            {demoOnly
              ? 'Demo Mode — Sponsors-queue cases from demo events only (read-only).'
              : 'Sponsors-queue cases across events. Event assignment is authoritative; labels never replace it.'}
          </p>
          <p className="mt-2 text-sm">
            <Link
              href="/organizer/events"
              className="text-blue-400 hover:text-blue-300"
            >
              ← Events
            </Link>
            {!demoOnly ? (
              <>
                {' · '}
                <Link
                  href="/organizer/organization"
                  className="text-blue-400 hover:text-blue-300"
                >
                  Sponsors inbox default event
                </Link>
              </>
            ) : null}
          </p>
        </header>

        {!readOnly ? (
          <NeedsEventClient
            rows={unrouted.map((row) => ({
              id: row.id,
              fromEmail: row.fromEmail,
              toEmail: row.toEmail,
              subject: row.subject,
              reason: row.reason,
              createdAt: row.createdAt.toISOString(),
              suggestedEventId: suggestEventIdFromSubject(row.subject, events),
            }))}
            events={events.map((e) => ({
              id: e.id,
              name: e.name,
              slug: e.slug,
            }))}
          />
        ) : null}

        {cases.length === 0 ? (
          <div className="rounded-lg border border-gray-700 bg-gray-800 px-6 py-12 text-center text-gray-400">
            No Sponsors-queue cases
            {demoOnly ? ' on demo events' : ''}.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-gray-700">
            <table className="w-full">
              <thead className="border-b border-gray-700 bg-gray-800">
                <tr>
                  <th className="px-4 py-3 text-left text-sm font-semibold text-gray-300">
                    Case
                  </th>
                  <th className="px-4 py-3 text-left text-sm font-semibold text-gray-300">
                    Event
                  </th>
                  <th className="px-4 py-3 text-left text-sm font-semibold text-gray-300">
                    Subject
                  </th>
                  <th className="px-4 py-3 text-left text-sm font-semibold text-gray-300">
                    From
                  </th>
                  <th className="px-4 py-3 text-left text-sm font-semibold text-gray-300">
                    Status
                  </th>
                  <th className="px-4 py-3 text-left text-sm font-semibold text-gray-300">
                    Priority
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-700">
                {cases.map((c) => (
                  <tr key={c.id} className="hover:bg-gray-800/80">
                    <td className="px-4 py-3 font-mono text-sm">
                      <Link
                        href={`/organizer/events/${c.event.slug}/support/cases/${c.id}`}
                        className="text-blue-400 hover:text-blue-300"
                      >
                        {formatCaseSubjectToken(c.number)}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-200">
                      <Link
                        href={`/organizer/events/${c.event.slug}/support?queue=${SPONSORS_QUEUE_SLUG}`}
                        className="hover:text-white"
                      >
                        {c.event.name}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-sm text-white">{c.subject}</td>
                    <td className="px-4 py-3 text-sm text-gray-400">
                      {c.fromEmail}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-300">
                      {isSupportCaseStatus(c.status)
                        ? SUPPORT_CASE_STATUS_LABELS[c.status]
                        : c.status}
                    </td>
                    <td className="px-4 py-3 text-sm">
                      <SupportPriorityBadge priority={c.priority} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
