/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { listCrmPipelineDeals } from '@/lib/crm/pipeline-read';
import { groupSponsorPipelineDeals } from '@/lib/crm/sponsor-pipeline';
import CrmNav from '../crm-nav';
import PipelineBoard from './pipeline-board';

interface CrmPipelinePageProps {
  params: Promise<{ slug: string }>;
}

export default async function CrmPipelinePage({ params }: CrmPipelinePageProps) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) notFound();

  const pipeline = await listCrmPipelineDeals(event.id, event.slug);
  const groupedDeals = groupSponsorPipelineDeals(
    pipeline.stages,
    pipeline.deals,
  );
  const boardStages = pipeline.stages.map(({ id, key, name }) => ({
    id,
    key,
    name,
  }));

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-7xl">
        <header className="mb-2">
          <h1 className="text-4xl font-bold">{event.name}</h1>
          <p className="text-gray-400">
            Sponsor pipeline — Prospect → Committed → Paid. Moves update the
            deal stage (and paid flag when set to Paid).
          </p>
        </header>
        <CrmNav slug={event.slug} active="pipeline" />

        <div className="mb-4 flex flex-wrap gap-4 text-sm text-gray-400">
          {pipeline.stages.map((stage) => (
            <span key={stage.id}>
              <span className="font-medium text-gray-200">{stage.name}</span>:{' '}
              {groupedDeals.columns[stage.key].length}
            </span>
          ))}
        </div>

        <PipelineBoard
          slug={event.slug}
          stages={boardStages}
          columns={groupedDeals.columns}
          unmatched={groupedDeals.unmatched}
        />
      </div>
    </div>
  );
}
