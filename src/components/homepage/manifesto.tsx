/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, type ReactNode } from 'react';
import type { HomeRenderContext } from '@/components/homepage-renderers';

interface ManifestoFigure {
  imageUrl: string;
  alt: string;
}

export interface ManifestoConfig {
  eyebrow: string;
  title: string;
  question: string;
  body: string[];
  figure: ManifestoFigure | null;
}

const DEFAULT_MANIFESTO: Readonly<ManifestoConfig> = {
  eyebrow: 'The 2027 theme',
  title: 'Make AI Work for You',
  question:
    'Every talk has to answer one question. What do you do differently on Monday?',
  body: [
    'It is not a tagline, it is a mission. We help people become the one in the room who knows what to do — and we want everyone to leave able to do something they could not do when they walked in.',
    'The future of AI is only bright if the people using it understand it. That means teaching users and leaders to make AI work for them, rather than the other way around. We want the AI future to look more like the Jetsons than the Terminator.',
    'And the question is the acceptance filter, not a slogan: every submission to the call for speakers is judged against it, and a session that only describes what a model can do gets declined — however good the demo is.',
  ],
  figure: null,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseBody(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 4) {
    return null;
  }
  const paragraphs = value.map(nonEmptyString);
  return paragraphs.every((paragraph): paragraph is string => paragraph !== null)
    ? paragraphs
    : null;
}

function parseFigure(value: unknown): ManifestoFigure | null {
  if (!isRecord(value)) return null;
  const imageUrl = nonEmptyString(value.imageUrl);
  const alt = nonEmptyString(value.alt);
  return imageUrl && alt ? { imageUrl, alt } : null;
}

function freshManifestoDefaults(): ManifestoConfig {
  return {
    eyebrow: DEFAULT_MANIFESTO.eyebrow,
    title: DEFAULT_MANIFESTO.title,
    question: DEFAULT_MANIFESTO.question,
    body: [...DEFAULT_MANIFESTO.body],
    figure: null,
  };
}

export function parseManifestoConfig(config: unknown): ManifestoConfig {
  try {
    const input = isRecord(config) ? config : {};
    const defaults = freshManifestoDefaults();
    return {
      eyebrow: nonEmptyString(input.eyebrow) ?? defaults.eyebrow,
      title: nonEmptyString(input.title) ?? defaults.title,
      question: nonEmptyString(input.question) ?? defaults.question,
      body: parseBody(input.body) ?? defaults.body,
      figure: parseFigure(input.figure),
    };
  } catch {
    return freshManifestoDefaults();
  }
}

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
