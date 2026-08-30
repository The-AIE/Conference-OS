/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getCurrentSubject, requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { resolveCrmSubject } from '@/lib/crm/subject';
import { CRM_ROLE_LABELS, isCrmSubjectKind } from '@/lib/crm/local-core';
import {
  SUPPORT_CASE_STATUS_LABELS,
  isSupportCaseStatus,
  type SupportCaseStatusValue,
} from '@/lib/support/status';
import { formatCaseSubjectToken } from '@/lib/support/thread';
import CaseDetailClient from './case-detail-client';

interface CasePageProps {
  params: Promise<{ slug: string; caseId: string }>;
}

export default async function SupportCaseDetailPage({ params }: CasePageProps) {
  const { slug, caseId } = await params;
  const gate = await requireAdminOrDemoEvent(slug);
  const canTransfer = gate.mode === 'admin';

  let currentClerkId: string | null = null;
  try {
    currentClerkId = await getCurrentSubject();
  } catch {
    currentClerkId = null;
  }

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) notFound();

  const supportCase = await prisma.supportCase.findFirst({
    where: { id: caseId, eventId: event.id },
    select: {
      id: true,
      number: true,
      subject: true,
      status: true,
      priority: true,
      fromEmail: true,
      fromName: true,
      assigneeClerkId: true,
      subjectKind: true,
      subjectId: true,
      firstResponseAt: true,
      resolvedAt: true,
      tags: true,
      snoozedUntil: true,
      createdAt: true,
      updatedAt: true,
      queueId: true,
      queue: {
        select: {
          id: true,
          name: true,
          slug: true,
          slaMinutes: true,
          inboundAddress: true,
        },
      },
      messages: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          direction: true,
          fromEmail: true,
          toEmails: true,
          subject: true,
          bodyText: true,
          bodyHtmlSanitized: true,
          createdAt: true,
          messageId: true,
        },
      },
      notes: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          authorClerkId: true,
          bodyMarkdown: true,
          mentionedClerkIds: true,
          createdAt: true,
        },
      },
      participants: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          email: true,
          name: true,
          source: true,
        },
      },
    },
  });
  if (!supportCase) notFound();

  const [members, queues, crmDetail, transferEventRows] = await Promise.all([
    prisma.eventMember.findMany({
      where: { eventId: event.id, status: 'ACTIVE', userId: { not: null } },
      orderBy: { email: 'asc' },
      select: { userId: true, email: true, role: true },
    }),
    prisma.supportQueue.findMany({
      where: { eventId: event.id },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true },
    }),
    supportCase.subjectKind &&
    supportCase.subjectId &&
    isCrmSubjectKind(supportCase.subjectKind)
      ? resolveCrmSubject(
          event.id,
          supportCase.subjectKind,
          supportCase.subjectId
        )
      : Promise.resolve(null),
    canTransfer
      ? prisma.event.findMany({
          where: { id: { not: event.id } },
          select: {
            id: true,
            slug: true,
            name: true,
            supportQueues: {
              where: { slug: 'sponsors' },
              select: { name: true },
              take: 1,
            },
          },
          orderBy: { startDate: 'desc' },
        })
      : Promise.resolve(
          [] as Array<{
            id: string;
            slug: string;
            name: string;
            supportQueues: Array<{ name: string }>;
          }>,
        ),
  ]);
  const transferEvents = transferEventRows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    sponsorsQueueName: row.supportQueues[0]?.name ?? 'Sponsors',
  }));

  const status: SupportCaseStatusValue = isSupportCaseStatus(
    supportCase.status
  )
    ? supportCase.status
    : 'OPEN';

  const crmHref =
    crmDetail && supportCase.subjectKind
      ? `/organizer/events/${event.slug}/crm/people/${supportCase.subjectKind}/${supportCase.subjectId}`
      : null;

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-7xl">
        <div className="mb-4">
          <Link
            href={`/organizer/events/${event.slug}/support`}
            className="text-sm text-blue-400 hover:text-blue-300"
          >
            ← Back to support desk
          </Link>
        </div>

        <header className="mb-6">
          <p className="text-sm text-gray-400">
            {event.name} · {supportCase.queue.name} ·{' '}
            <span className="font-mono">
              {formatCaseSubjectToken(supportCase.number)}
            </span>
          </p>
          <h1 className="mt-1 text-3xl font-bold">{supportCase.subject}</h1>
          <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm text-gray-400">
            <div>
              <dt className="inline text-gray-500">From: </dt>
              <dd className="inline text-gray-200">
                {supportCase.fromName
                  ? `${supportCase.fromName} <${supportCase.fromEmail}>`
                  : supportCase.fromEmail}
              </dd>
            </div>
            <div>
              <dt className="inline text-gray-500">Status: </dt>
              <dd className="inline text-gray-200">
                {SUPPORT_CASE_STATUS_LABELS[status]}
              </dd>
            </div>
            {supportCase.firstResponseAt ? (
              <div>
                <dt className="inline text-gray-500">First response: </dt>
                <dd className="inline text-gray-200">
                  {supportCase.firstResponseAt.toLocaleString()}
                </dd>
              </div>
            ) : (
              <div>
                <dt className="inline text-gray-500">First response: </dt>
                <dd className="inline text-amber-300">Not yet</dd>
              </div>
            )}
            {supportCase.queue.slaMinutes != null ? (
              <div>
                <dt className="inline text-gray-500">Queue SLA: </dt>
                <dd className="inline text-gray-200">
                  {supportCase.queue.slaMinutes} min
                </dd>
              </div>
            ) : null}
          </dl>
        </header>

        <div className="grid gap-8 lg:grid-cols-[1fr_280px]">
          <CaseDetailClient
            slug={event.slug}
            caseId={supportCase.id}
            status={status}
            priority={supportCase.priority}
            assigneeClerkId={supportCase.assigneeClerkId}
            queueId={supportCase.queueId}
            messages={supportCase.messages.map((m) => ({
              id: m.id,
              direction: m.direction,
              fromEmail: m.fromEmail,
              toEmails: m.toEmails,
              subject: m.subject,
              bodyText: m.bodyText,
              bodyHtmlSanitized: m.bodyHtmlSanitized,
              createdAt: m.createdAt.toISOString(),
              messageId: m.messageId,
            }))}
            notes={supportCase.notes.map((n) => ({
              id: n.id,
              authorClerkId: n.authorClerkId,
              bodyMarkdown: n.bodyMarkdown,
              mentionedClerkIds: n.mentionedClerkIds,
              createdAt: n.createdAt.toISOString(),
            }))}
            participants={supportCase.participants.map((p) => ({
              id: p.id,
              email: p.email,
              name: p.name,
              source: p.source,
            }))}
            members={members
              .filter(
                (m): m is typeof m & { userId: string } => Boolean(m.userId)
              )
              .map((m) => ({
                userId: m.userId,
                email: m.email,
                role: m.role,
              }))}
            queues={queues}
            transferEvents={transferEvents}
            canTransfer={canTransfer}
            currentClerkId={currentClerkId}
            tags={supportCase.tags}
            snoozedUntil={
              supportCase.snoozedUntil
                ? supportCase.snoozedUntil.toISOString()
                : null
            }
          />

          <aside
            className="space-y-4"
            aria-labelledby="crm-sidebar-heading"
          >
            <h2 id="crm-sidebar-heading" className="text-lg font-semibold">
              CRM context
            </h2>
            {crmDetail ? (
              <div className="rounded-lg border border-gray-700 bg-gray-950/40 p-4 text-sm">
                <p className="font-medium text-white">{crmDetail.name}</p>
                <p className="mt-1 text-gray-400">
                  {crmDetail.roles.join(' · ')}
                </p>
                {crmDetail.email ? (
                  <p className="mt-2 text-gray-300">{crmDetail.email}</p>
                ) : null}
                {crmDetail.organization ? (
                  <p className="text-gray-400">{crmDetail.organization}</p>
                ) : null}
                <dl className="mt-3 space-y-1 text-xs text-gray-400">
                  {Object.entries(crmDetail.extra)
                    .filter(([, v]) => v != null && v !== '')
                    .map(([key, value]) => (
                      <div key={key} className="flex justify-between gap-2">
                        <dt className="text-gray-500">{key}</dt>
                        <dd className="text-right text-gray-200">
                          {String(value)}
                        </dd>
                      </div>
                    ))}
                </dl>
                {crmHref ? (
                  <Link
                    href={crmHref}
                    className="mt-3 inline-block text-sm font-medium text-blue-400 hover:text-blue-300"
                  >
                    Open in CRM →
                  </Link>
                ) : null}
              </div>
            ) : (
              <div className="rounded-lg border border-gray-700 bg-gray-950/40 p-4 text-sm text-gray-400">
                <p>No linked CRM subject for this sender.</p>
                <p className="mt-2 text-xs">
                  Linkage runs on inbound when the from-address matches a
                  CrmContact with an event-scoped role (sponsor, registration,
                  CFP, etc.).
                </p>
                {supportCase.subjectKind ? (
                  <p className="mt-2 text-xs text-gray-500">
                    Stored kind:{' '}
                    {isCrmSubjectKind(supportCase.subjectKind)
                      ? CRM_ROLE_LABELS[supportCase.subjectKind]
                      : supportCase.subjectKind}
                  </p>
                ) : null}
              </div>
            )}

            <div className="rounded-lg border border-gray-700 bg-gray-950/40 p-4 text-xs text-gray-500">
              <p>
                Created {supportCase.createdAt.toLocaleString()}
                {supportCase.resolvedAt
                  ? ` · Resolved ${supportCase.resolvedAt.toLocaleString()}`
                  : ''}
              </p>
              {supportCase.queue.inboundAddress ? (
                <p className="mt-1 font-mono">
                  Queue: {supportCase.queue.inboundAddress}
                </p>
              ) : null}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
