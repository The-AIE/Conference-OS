/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { useId, type ReactNode } from 'react';
import {
  parseCommitmentConfig,
  type CommitmentConfig,
} from '@/components/homepage/commitment-config';
import type { HomeRenderContext } from '@/components/homepage-renderers';

export {
  parseCommitmentConfig,
  type CommitmentColumn,
  type CommitmentConfig,
  type CommitmentCta,
  type CommitmentStat,
} from '@/components/homepage/commitment-config';

function CommitmentSection({ config }: { config: CommitmentConfig }) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="bg-space-900 py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <p className="text-xs uppercase tracking-[0.18em] text-[#66AAFF]">
          {config.eyebrow}
        </p>
        <h2
          id={headingId}
          className="mt-4 max-w-4xl text-balance text-4xl font-medium leading-tight text-white sm:text-6xl"
        >
          {config.title}
        </h2>
        <p className="mt-6 max-w-prose text-lg leading-relaxed text-white/60">
          {config.intro}
        </p>

        <ul className="mt-12 grid gap-4 md:grid-cols-3">
          {config.columns.map((column, index) => (
            <li
              key={`${index}:${column.eyebrow}:${column.title}`}
              className="rounded-[18px] bg-white/[0.04] p-6 sm:p-8"
            >
              <p className="text-xs uppercase tracking-[0.18em] text-[#66AAFF]">
                {column.eyebrow}
              </p>
              <h3 className="mt-4 text-xl font-medium text-white">
                {column.title}
              </h3>
              <p className="mt-4 max-w-prose leading-relaxed text-white/60">
                {column.body}
              </p>
            </li>
          ))}
        </ul>

        {config.stats.length > 0 && (
          <ul
            aria-label="Commitment statistics"
            className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
          >
            {config.stats.map((stat, index) => (
              <li
                key={`${index}:${stat.value}:${stat.label}`}
                className="rounded-[18px] bg-white/[0.04] p-6"
              >
                <p className="font-mono-stat text-3xl font-medium text-[#66AAFF]">
                  {stat.value}
                </p>
                <p className="mt-2 text-base font-medium text-white">
                  {stat.label}
                </p>
                {stat.source && (
                  <p className="mt-4 text-xs leading-relaxed text-white/50">
                    <span className="font-medium text-white/60">Source:</span>{' '}
                    {stat.source}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}

        {config.cta && (
          <div className="mt-10">
            <Link
              href={config.cta.href}
              className="inline-flex rounded-full bg-[#b93700] px-7 py-3.5 text-sm font-medium text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              {config.cta.label}
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}

export function renderCommitment(
  _ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  return <CommitmentSection config={parseCommitmentConfig(config)} />;
}
