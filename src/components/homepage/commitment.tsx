/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { useId, type ReactNode } from 'react';
import type { HomeRenderContext } from '@/components/homepage-renderers';

export interface CommitmentColumn {
  eyebrow: string;
  title: string;
  body: string;
}

export interface CommitmentStat {
  value: string;
  label: string;
  source: string | null;
}

export interface CommitmentCta {
  label: string;
  href: string;
}

export interface CommitmentConfig {
  eyebrow: string;
  title: string;
  intro: string;
  columns: CommitmentColumn[];
  stats: CommitmentStat[];
  cta: CommitmentCta | null;
}

const DEFAULT_COMMITMENT = Object.freeze({
  eyebrow: 'Our commitment',
  title: 'A region doesn’t get good at AI one company at a time.',
  intro:
    'So we build the room for all three at once — government, education and business, hearing the same talks on the same day.',
  columns: Object.freeze([
    Object.freeze({
      eyebrow: 'Government',
      title: 'The people writing the rules',
      body:
        'Economic development, state and municipal teams. If policy is going to keep up with the technology, the people setting it need to hear the same sessions as the people shipping it — not a summary six months later.',
    }),
    Object.freeze({
      eyebrow: 'Education',
      title: 'Faculty on stage, students in the seats',
      body:
        'NC State, Duke, and the community colleges that quietly do most of the region’s retraining. Scholarship seats go to students and career-changers, and faculty belong on the program rather than in the audience.',
    }),
    Object.freeze({
      eyebrow: 'Business',
      title: 'Two-person shops and the Fortune 50',
      body:
        'In the same hallway, on purpose. The startup learns what enterprise procurement actually needs, and the enterprise finds out what is possible this quarter instead of next year.',
    }),
  ]),
  stats: Object.freeze([]),
  cta: null,
});

const MAX_COLUMNS = 6;
const MAX_STATS = 6;
const MAX_CTA_HREF_LENGTH = 2_048;
const MISSING = Symbol('missing-commitment-property');
const INVISIBLE_OR_CONTROL =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
const NUMERIC_CLAIM = /\p{Number}/u;

function isArray(value: unknown): value is unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function isPlainRecord(value: unknown): value is Record<PropertyKey, unknown> {
  try {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === null || prototype === Object.prototype;
  } catch {
    return false;
  }
}

/** Read only own data properties; organizer-supplied accessors never run. */
function ownValue(value: unknown, key: PropertyKey): unknown | typeof MISSING {
  if (!isPlainRecord(value) && !isArray(value)) return MISSING;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, 'value')
      ? descriptor.value
      : MISSING;
  } catch {
    return MISSING;
  }
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function safeVisibleSource(value: unknown): string | null {
  const source = nonEmptyString(value);
  if (!source || INVISIBLE_OR_CONTROL.test(source)) return null;
  return source;
}

function boundedItems(value: unknown, maximum: number): unknown[] | null {
  if (!isArray(value)) return null;
  const length = ownValue(value, 'length');
  if (
    typeof length !== 'number' ||
    !Number.isSafeInteger(length) ||
    length < 0 ||
    length > maximum
  ) {
    return null;
  }

  const items: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    items.push(ownValue(value, String(index)));
  }
  return items;
}

function parseColumn(value: unknown): CommitmentColumn | null {
  if (!isPlainRecord(value)) return null;
  const eyebrow = nonEmptyString(ownValue(value, 'eyebrow'));
  const title = nonEmptyString(ownValue(value, 'title'));
  const body = nonEmptyString(ownValue(value, 'body'));
  return eyebrow && title && body ? { eyebrow, title, body } : null;
}

function parseColumns(value: unknown): CommitmentColumn[] | null {
  const items = boundedItems(value, MAX_COLUMNS);
  if (!items) return null;
  const columns = items
    .map(parseColumn)
    .filter((column): column is CommitmentColumn => column !== null);
  return columns.length > 0 ? columns : null;
}

function parseStat(value: unknown): CommitmentStat | null {
  if (!isPlainRecord(value)) return null;
  const statValue = nonEmptyString(ownValue(value, 'value'));
  const label = nonEmptyString(ownValue(value, 'label'));
  const source = safeVisibleSource(ownValue(value, 'source'));
  if (
    !statValue ||
    !label ||
    ((NUMERIC_CLAIM.test(statValue) || NUMERIC_CLAIM.test(label)) && !source)
  ) {
    return null;
  }
  return { value: statValue, label, source };
}

function parseStats(value: unknown): CommitmentStat[] {
  const items = boundedItems(value, MAX_STATS);
  if (!items) return [];
  return items
    .map(parseStat)
    .filter((stat): stat is CommitmentStat => stat !== null);
}

function safeSameSitePath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_CTA_HREF_LENGTH) {
    return null;
  }
  const href = value.trim();
  if (
    !href ||
    !href.startsWith('/') ||
    href.startsWith('//') ||
    /[\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\\]/u.test(
      href,
    )
  ) {
    return null;
  }

  try {
    const base = new URL('https://conferenceos.invalid');
    return new URL(href, base).origin === base.origin ? href : null;
  } catch {
    return null;
  }
}

function parseCta(value: unknown): CommitmentCta | null {
  if (!isPlainRecord(value)) return null;
  const label = nonEmptyString(ownValue(value, 'label'));
  const href = safeSameSitePath(ownValue(value, 'href'));
  return label && href ? { label, href } : null;
}

function freshDefaults(): CommitmentConfig {
  return {
    eyebrow: DEFAULT_COMMITMENT.eyebrow,
    title: DEFAULT_COMMITMENT.title,
    intro: DEFAULT_COMMITMENT.intro,
    columns: DEFAULT_COMMITMENT.columns.map((column) => ({ ...column })),
    stats: [],
    cta: null,
  };
}

export function parseCommitmentConfig(config: unknown): CommitmentConfig {
  try {
    if (!isPlainRecord(config)) return freshDefaults();
    const defaults = freshDefaults();
    return {
      eyebrow:
        nonEmptyString(ownValue(config, 'eyebrow')) ?? defaults.eyebrow,
      title: nonEmptyString(ownValue(config, 'title')) ?? defaults.title,
      intro: nonEmptyString(ownValue(config, 'intro')) ?? defaults.intro,
      columns: parseColumns(ownValue(config, 'columns')) ?? defaults.columns,
      stats: parseStats(ownValue(config, 'stats')),
      cta: parseCta(ownValue(config, 'cta')),
    };
  } catch {
    return freshDefaults();
  }
}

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
                  <p className="mt-4 text-xs leading-relaxed text-white/45">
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
