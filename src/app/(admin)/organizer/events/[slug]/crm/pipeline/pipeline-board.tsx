'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import SponsorInvoiceIndicator from "@/components/organizer/sponsor-invoice-indicator";
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { setPipelineStageAction } from '../actions';

interface PipelineStageDto {
  id: string;
  key: string;
  name: string;
}

export interface PipelineDealCard {
  id: string;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
  tierName: string;
  stage: string;
  href: string;
  openTaskCount: number;
  paid: boolean;
  invoiceSentDate: string | null;
}

interface UnmatchedPipelineDeals {
  key: string;
  name: string;
  deals: PipelineDealCard[];
}

/** Shared card renderer for configured and unmatched pipeline buckets. */
function DealCard({
  deal,
  currentStage,
  stages,
  isPending,
  onMove,
}: {
  deal: PipelineDealCard;
  currentStage: string;
  stages: PipelineStageDto[];
  isPending: boolean;
  onMove: (dealId: string, stage: string) => void;
}) {
  return (
    <li className="rounded-md border border-gray-700 bg-gray-900 p-3">
      <Link
        href={deal.href}
        className="font-medium text-blue-400 hover:text-blue-300"
      >
        {deal.name}
      </Link>
      <p className="mt-1 text-xs text-gray-400">{deal.tierName}</p>
      <SponsorInvoiceIndicator paid={deal.paid} invoiceSentDate={deal.invoiceSentDate} />
      {deal.contactName || deal.contactEmail ? (
        <p className="mt-1 text-xs text-gray-500">
          {[deal.contactName, deal.contactEmail].filter(Boolean).join(' · ')}
        </p>
      ) : null}
      {deal.openTaskCount > 0 ? (
        <p className="mt-1 text-xs text-amber-300">
          {deal.openTaskCount} open task
          {deal.openTaskCount === 1 ? '' : 's'}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-1">
        {stages
          .filter((next) => next.key !== currentStage)
          .map((next) => (
            <button
              key={next.id}
              type="button"
              disabled={isPending}
              onClick={() => onMove(deal.id, next.key)}
              className="rounded border border-gray-600 px-2 py-0.5 text-xs text-gray-300 hover:border-blue-500 hover:text-white disabled:opacity-50"
            >
              → {next.name}
            </button>
          ))}
      </div>
    </li>
  );
}

export default function PipelineBoard({
  slug,
  stages,
  columns,
  unmatched,
}: {
  slug: string;
  stages: PipelineStageDto[];
  columns: Record<string, PipelineDealCard[]>;
  unmatched: UnmatchedPipelineDeals;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const move = (dealId: string, stage: string) => {
    setError(null);
    const transitionRequestId = crypto.randomUUID();
    startTransition(async () => {
      const result = await setPipelineStageAction(
        slug,
        dealId,
        stage,
        undefined,
        undefined,
        transitionRequestId,
      );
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
        {stages.map((stage) => (
          <section
            key={stage.id}
            className="rounded-lg border border-gray-700 bg-gray-950/40"
            aria-label={`${stage.name} column`}
          >
            <header className="border-b border-gray-700 px-4 py-3">
              <h2 className="text-sm font-semibold tracking-wide text-gray-200">
                {stage.name}
                <span className="ml-2 text-gray-500">
                  ({columns[stage.key].length})
                </span>
              </h2>
            </header>
            <ul className="space-y-3 p-3">
              {columns[stage.key].length === 0 ? (
                <li className="px-2 py-6 text-center text-sm text-gray-500">
                  No deals
                </li>
              ) : (
                columns[stage.key].map((deal) => (
                  <DealCard
                    key={deal.id}
                    deal={deal}
                    currentStage={stage.key}
                    stages={stages}
                    isPending={isPending}
                    onMove={move}
                  />
                ))
              )}
            </ul>
          </section>
        ))}

        {unmatched.deals.length > 0 ? (
          <section
            className="rounded-lg border border-amber-700 bg-amber-950/20"
            aria-label={`${unmatched.name} bucket`}
            data-bucket-key={unmatched.key}
          >
            <header className="border-b border-amber-700 px-4 py-3">
              <h2 className="text-sm font-semibold tracking-wide text-amber-200">
                {unmatched.name}
                <span className="ml-2 text-amber-400">
                  ({unmatched.deals.length})
                </span>
              </h2>
            </header>
            <ul className="space-y-3 p-3">
              {unmatched.deals.map((deal) => (
                <DealCard
                  key={deal.id}
                  deal={deal}
                  currentStage={deal.stage}
                  stages={stages}
                  isPending={isPending}
                  onMove={move}
                />
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}
