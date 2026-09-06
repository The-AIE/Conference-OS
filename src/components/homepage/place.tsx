/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, type ReactNode } from 'react';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import {
  DEFAULT_HTTP_URL_MAX_LENGTH,
  normalizeOptionalHttpUrl,
} from '@/lib/url-validation';

export interface PlaceGraphic {
  src: string;
  alt: string;
  caption: string | null;
}

export interface PlaceFact {
  value: string;
  label: string;
  sourceLabel: string;
  sourceHref: string;
}

export interface PlaceOrganization {
  name: string;
  sourceLabel: string;
  sourceHref: string;
}

export interface PlaceSector {
  label: string;
  organizations: PlaceOrganization[];
}

export interface PlaceConfig {
  eyebrow: string | null;
  title: string;
  intro: string | null;
  graphic: PlaceGraphic | null;
  facts: PlaceFact[];
  sectors: PlaceSector[];
}

const MAX_FACTS = 8;
const MAX_SECTORS = 8;
const MAX_ORGANIZATIONS_PER_SECTOR = 12;
const INVALID_PROPERTY = Symbol('invalid-place-config-property');

function isRecord(value: unknown): value is Record<string, unknown> {
  try {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  } catch {
    return false;
  }
}

/** Read own data properties without invoking organizer-supplied accessors. */
function ownValue(value: unknown, key: string): unknown {
  if (!isRecord(value) && !isArray(value)) return INVALID_PROPERTY;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, 'value')
      ? descriptor.value
      : INVALID_PROPERTY;
  } catch {
    return INVALID_PROPERTY;
  }
}

function isArray(value: unknown): value is unknown[] {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}

function boundedArray(value: unknown, maximum: number): unknown[] | null {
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

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function publicHttpsUrl(value: unknown): string | null {
  try {
    return normalizeOptionalHttpUrl(value, {
      label: 'Source URL',
      maxLength: DEFAULT_HTTP_URL_MAX_LENGTH,
      kind: 'image',
    });
  } catch {
    return null;
  }
}

function graphicSource(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > DEFAULT_HTTP_URL_MAX_LENGTH) {
    return null;
  }
  const trimmed = value.trim();
  if (
    !trimmed ||
    /[\s\u0000-\u001f\u007f-\u009f\\]/u.test(trimmed)
  ) {
    return null;
  }
  if (trimmed.startsWith('/')) {
    return trimmed.startsWith('//') ? null : trimmed;
  }
  return publicHttpsUrl(trimmed);
}

function parseGraphic(value: unknown): PlaceGraphic | null {
  if (!isRecord(value)) return null;
  const src = graphicSource(ownValue(value, 'src'));
  const alt = nonEmptyString(ownValue(value, 'alt'));
  if (!src || !alt) return null;
  return {
    src,
    alt,
    caption: nonEmptyString(ownValue(value, 'caption')),
  };
}

function parseFact(value: unknown): PlaceFact | null {
  if (!isRecord(value)) return null;
  const factValue = nonEmptyString(ownValue(value, 'value'));
  const label = nonEmptyString(ownValue(value, 'label'));
  const sourceLabel = nonEmptyString(ownValue(value, 'sourceLabel'));
  const sourceHref = publicHttpsUrl(ownValue(value, 'sourceHref'));
  if (!factValue || !label || !sourceLabel || !sourceHref) return null;
  return { value: factValue, label, sourceLabel, sourceHref };
}

function parseFacts(value: unknown): PlaceFact[] {
  const items = boundedArray(value, MAX_FACTS);
  if (!items) return [];
  return items
    .map(parseFact)
    .filter((fact): fact is PlaceFact => fact !== null);
}

function parseOrganization(value: unknown): PlaceOrganization | null {
  if (!isRecord(value)) return null;
  const name = nonEmptyString(ownValue(value, 'name'));
  const sourceLabel = nonEmptyString(ownValue(value, 'sourceLabel'));
  const sourceHref = publicHttpsUrl(ownValue(value, 'sourceHref'));
  if (!name || !sourceLabel || !sourceHref) return null;
  return { name, sourceLabel, sourceHref };
}

function parseSector(value: unknown): PlaceSector | null {
  if (!isRecord(value)) return null;
  const label = nonEmptyString(ownValue(value, 'label'));
  const organizationItems = boundedArray(
    ownValue(value, 'organizations'),
    MAX_ORGANIZATIONS_PER_SECTOR,
  );
  if (!label || !organizationItems) return null;
  const organizations = organizationItems
    .map(parseOrganization)
    .filter(
      (organization): organization is PlaceOrganization =>
        organization !== null,
    );
  return organizations.length > 0 ? { label, organizations } : null;
}

function parseSectors(value: unknown): PlaceSector[] {
  const items = boundedArray(value, MAX_SECTORS);
  if (!items) return [];
  return items
    .map(parseSector)
    .filter((sector): sector is PlaceSector => sector !== null);
}

export function parsePlaceConfig(config: unknown): PlaceConfig | null {
  try {
    if (!isRecord(config)) return null;
    const title = nonEmptyString(ownValue(config, 'title'));
    if (!title) return null;

    const graphic = parseGraphic(ownValue(config, 'graphic'));
    const facts = parseFacts(ownValue(config, 'facts'));
    const sectors = parseSectors(ownValue(config, 'sectors'));
    if (!graphic && facts.length === 0 && sectors.length === 0) return null;

    return {
      eyebrow: nonEmptyString(ownValue(config, 'eyebrow')),
      title,
      intro: nonEmptyString(ownValue(config, 'intro')),
      graphic,
      facts,
      sectors,
    };
  } catch {
    return null;
  }
}

function SourceLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-2 inline-block text-sm font-medium text-[#66AAFF] underline decoration-[#66AAFF]/40 underline-offset-4 hover:text-white"
    >
      {label}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function PlaceSection({ config }: { config: PlaceConfig }) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="bg-space-900 py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8">
        {config.eyebrow && (
          <p className="text-xs uppercase tracking-[0.18em] text-[#66AAFF]">
            {config.eyebrow}
          </p>
        )}
        <h2
          id={headingId}
          className="mt-4 max-w-4xl text-balance text-4xl font-medium leading-tight text-white sm:text-6xl"
        >
          {config.title}
        </h2>
        {config.intro && (
          <p className="mt-6 max-w-prose text-lg leading-relaxed text-white/60">
            {config.intro}
          </p>
        )}

        {config.graphic && (
          <figure className="mt-12 overflow-hidden rounded-[18px] bg-white/[0.04] p-2">
            {/* Tenant-configured public hosts cannot be enumerated in Next's
                image allowlist; the parser supplies the URL trust boundary. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={config.graphic.src}
              alt={config.graphic.alt}
              width={1200}
              height={675}
              loading="lazy"
              decoding="async"
              className="aspect-[16/9] w-full rounded-[14px] object-cover"
            />
            {config.graphic.caption && (
              <figcaption className="px-3 py-3 text-sm text-white/55">
                {config.graphic.caption}
              </figcaption>
            )}
          </figure>
        )}

        {config.facts.length > 0 && (
          <ul className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {config.facts.map((fact, index) => (
              <li
                key={`${index}:${fact.value}:${fact.label}`}
                className="rounded-[18px] bg-white/[0.04] p-6"
              >
                <p className="font-mono-stat text-3xl font-medium text-white">
                  {fact.value}
                </p>
                <p className="mt-2 leading-relaxed text-white/60">{fact.label}</p>
                <SourceLink href={fact.sourceHref} label={fact.sourceLabel} />
              </li>
            ))}
          </ul>
        )}

        {config.sectors.length > 0 && (
          <ul className="mt-12 grid gap-6 md:grid-cols-2">
            {config.sectors.map((sector, sectorIndex) => (
              <li
                key={`${sectorIndex}:${sector.label}`}
                className="rounded-[18px] bg-white/[0.04] p-6 sm:p-8"
              >
                <h3 className="text-xl font-medium text-white">{sector.label}</h3>
                <ul className="mt-5 space-y-4">
                  {sector.organizations.map((organization, organizationIndex) => (
                    <li
                      key={`${organizationIndex}:${organization.name}`}
                      className="pt-4 first:pt-0"
                    >
                      <p className="font-medium text-white/80">{organization.name}</p>
                      <SourceLink
                        href={organization.sourceHref}
                        label={organization.sourceLabel}
                      />
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function renderPlace(
  _ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  const parsed = parsePlaceConfig(config);
  return parsed ? <PlaceSection config={parsed} /> : null;
}
