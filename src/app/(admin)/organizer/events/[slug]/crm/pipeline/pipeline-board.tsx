'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import {
  CRM_PIPELINE_STAGES,
  type CrmPipelineStageValue,
} from '@/lib/crm/local-core';
import { setPipelineStageAction } from '../actions';

export interface PipelineDealCard {
  id: string;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
  tierName: string;
  stage: CrmPipelineStageValue;
  href: string;
  openTaskCount: number;
}

export default function PipelineBoard({
  slug,
  columns,
}: {
  slug: string;
  columns: Record<CrmPipelineStageValue, PipelineDealCard[]>;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const move = (dealId: string, stage: CrmPipelineStageValue) => {
    setError(null);
    startTransition(async () => {
      const result = await setPipelineStageAction(slug, dealId, stage);
      if (!result.success) {
        setError(result.error || 'Failed to update stage');
      } else {
        router.refresh();
      }
    });
  };

  return (
    <div>
      {error ? (
        <div
          className="mb-4 rounded-md border border-red-700 bg-red-950/40 px-3 py-2 text-sm text-red-200"
          role="alert"
        >
          {error}
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-3">
        {CRM_PIPELINE_STAGES.map((stage) => (
          <section
            key={stage}
            className="rounded-lg border border-gray-700 bg-gray-950/40"
            aria-label={`${stage} column`}
          >
            <header className="border-b border-gray-700 px-4 py-3">
              <h2 className="text-sm font-semibold tracking-wide text-gray-200">
                {stage}
                <span className="ml-2 text-gray-500">
                  ({columns[stage].length})
                </span>
              </h2>
            </header>
            <ul className="space-y-3 p-3">
              {columns[stage].length === 0 ? (
                <li className="px-2 py-6 text-center text-sm text-gray-500">
                  No deals
                </li>
              ) : (
                columns[stage].map((deal) => (
                  <li
                    key={deal.id}
                    className="rounded-md border border-gray-700 bg-gray-900 p-3"
                  >
                    <Link
                      href={deal.href}
                      className="font-medium text-blue-400 hover:text-blue-300"
                    >
                      {deal.name}
                    </Link>
                    <p className="mt-1 text-xs text-gray-400">{deal.tierName}</p>
                    {deal.contactName || deal.contactEmail ? (
                      <p className="mt-1 text-xs text-gray-500">
                        {[deal.contactName, deal.contactEmail]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    ) : null}
                    {deal.openTaskCount > 0 ? (
                      <p className="mt-1 text-xs text-amber-300">
                        {deal.openTaskCount} open task
                        {deal.openTaskCount === 1 ? '' : 's'}
                      </p>
                    ) : null}
                    <div className="mt-3 flex flex-wrap gap-1">
                      {CRM_PIPELINE_STAGES.filter((s) => s !== stage).map(
                        (next) => (
                          <button
                            key={next}
                            type="button"
                            disabled={isPending}
                            onClick={() => move(deal.id, next)}
                            className="rounded border border-gray-600 px-2 py-0.5 text-xs text-gray-300 hover:border-blue-500 hover:text-white disabled:opacity-50"
                          >
                            → {next}
                          </button>
                        ),
                      )}
                    </div>
                  </li>
                ))
              )}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
