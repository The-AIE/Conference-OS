/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { ensureDefaultSupportQueues } from '@/lib/support/queues';
import { loadWorkflowConfig } from '@/lib/support/workflows';
import {
  applyQueueDefaultPriority,
  resolveQueueWorkflowConfig,
} from '@/lib/support/workflow-config';
import SupportNav from '../support-nav';
import SupportSettingsClient from './settings-client';

interface SettingsPageProps {
  params: Promise<{ slug: string }>;
}

export default async function SupportSettingsPage({
  params,
}: SettingsPageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) notFound();

  await ensureDefaultSupportQueues(event.id, { eventSlug: event.slug });

  const [queues, rules, workflowConfig] = await Promise.all([
    prisma.supportQueue.findMany({
      where: { eventId: event.id },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        slug: true,
        inboundAddress: true,
        slaMinutes: true,
        defaultPriority: true,
        isDefault: true,
        sortOrder: true,
        _count: { select: { cases: true } },
      },
    }),
    prisma.queueRoutingRule.findMany({
      where: { eventId: event.id },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        queueId: true,
        matchKind: true,
        matchValue: true,
        priority: true,
        enabled: true,
        queue: { select: { name: true } },
      },
    }),
    loadWorkflowConfig(event.id),
  ]);

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-5xl">
        <header className="mb-2">
          <h1 className="text-4xl font-bold">Support settings</h1>
          <p className="text-gray-400">
            {event.name} — queues, routing rules, and first-response SLA
            targets. Cases are SupportCase (not tickets).
          </p>
        </header>
        <SupportNav slug={event.slug} active="settings" />
        <SupportSettingsClient
          slug={event.slug}
          queues={queues.map((q) => ({
            id: q.id,
            name: q.name,
            slug: q.slug,
            csatEnabled: resolveQueueWorkflowConfig({
              config: workflowConfig,
              queueSlug: q.slug,
            }).csatEnabled,
            autoAckEnabled: resolveQueueWorkflowConfig({
              config: workflowConfig,
              queueSlug: q.slug,
            }).autoAckEnabled,
            autoAckTemplate: resolveQueueWorkflowConfig({
              config: workflowConfig,
              queueSlug: q.slug,
            }).autoAckTemplate,
            inboundAddress: q.inboundAddress,
            slaMinutes: q.slaMinutes,
            defaultPriority: applyQueueDefaultPriority(q.defaultPriority),
            isDefault: q.isDefault,
            sortOrder: q.sortOrder,
            caseCount: q._count.cases,
          }))}
          rules={rules.map((r) => ({
            id: r.id,
            queueId: r.queueId,
            queueName: r.queue.name,
            matchKind: r.matchKind,
            matchValue: r.matchValue,
            priority: r.priority,
            enabled: r.enabled,
          }))}
        />
      </div>
    </div>
  );
}
