/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, type ReactNode } from 'react';
import {
  parseManifestoConfig,
  type ManifestoConfig,
} from '@/components/homepage/manifesto-config';
import type { HomeRenderContext } from '@/components/homepage-renderers';

export {
  parseManifestoConfig,
  type ManifestoConfig,
} from '@/components/homepage/manifesto-config';

function ManifestoSection({ config }: { config: ManifestoConfig }) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="bg-space-900 py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        <div className="grid gap-12 lg:grid-cols-2 lg:gap-16">
          <div>
            <p className="text-xs uppercase tracking-[0.18em] text-[#66AAFF]">
              {config.eyebrow}
            </p>
            <h2
              id={headingId}
              className="mt-4 text-balance text-4xl font-medium leading-tight text-white sm:text-6xl"
            >
              {config.title}
            </h2>
            <p className="mt-8 max-w-prose text-balance text-xl font-medium leading-relaxed text-white sm:text-2xl">
              {config.question}
            </p>
          </div>

          <div className="max-w-prose space-y-5 rounded-[18px] bg-white/[0.04] p-6 sm:p-8">
            {config.body.map((paragraph, index) => (
              <p
                key={`${index}:${paragraph}`}
                className={
                  index === 0
                    ? 'leading-relaxed text-white/60'
                    : 'leading-relaxed text-white/45'
                }
              >
                {paragraph}
              </p>
            ))}
          </div>
        </div>

        {config.figure && (
          <figure className="mt-12 overflow-hidden rounded-[18px] bg-white/[0.04] p-2 sm:mt-16">
            {/* The config contract allows organizer-supplied paths and remote
                image URLs; using a native image avoids an unbounded host list. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={config.figure.imageUrl}
              alt={config.figure.alt}
              className="aspect-[16/9] w-full rounded-[14px] object-cover"
              loading="lazy"
              decoding="async"
            />
          </figure>
        )}
      </div>
    </section>
  );
}

export function renderManifesto(
  _ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  return <ManifestoSection config={parseManifestoConfig(config)} />;
}
