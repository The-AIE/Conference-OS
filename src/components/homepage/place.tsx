/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useId, type ReactNode } from 'react';
import {
  parsePlaceConfig,
  type PlaceConfig,
} from '@/components/homepage/place-config';
import { triangleTown } from '@/components/homepage/place-map';
import {
  PlaceTriangleMap,
  type PlaceMapSector,
} from '@/components/homepage/place-triangle-map';
import type { HomeRenderContext } from '@/components/homepage-renderers';
import type { SiteChromeConfig } from '@/lib/site-chrome-config';
export {
  parsePlaceConfig,
  type PlaceConfig,
  type PlaceFact,
  type PlaceGraphic,
  type PlaceOrganization,
  type PlaceSector,
} from '@/components/homepage/place-config';

/** Fewer placed organizations than this reads as a sparse map; keep the directory. */
const MIN_MAPPED_ORGANIZATIONS = 3;

function SourceLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-1 inline-flex min-h-11 items-center text-sm font-medium text-[#66AAFF] underline decoration-[#66AAFF]/40 underline-offset-4 hover:text-white"
    >
      {label}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** The map's serializable props, or null when too few organizations have a town. */
function mapSectors(config: PlaceConfig): PlaceMapSector[] | null {
  let placed = 0;
  const sectors = config.sectors.map((sector, sectorIndex) => ({
    label: sector.label,
    organizations: sector.organizations.map((organization, organizationIndex) => {
      const town = triangleTown(organization.town);
      if (town) placed += 1;
      return {
        id: `${sectorIndex}-${organizationIndex}`,
        name: organization.name,
        townKey: town?.key ?? null,
        townLabel: town?.label ?? null,
        description: organization.description ?? null,
        aiNote: organization.aiNote ?? null,
        aiSourceHref: organization.aiSourceHref ?? null,
        sourceLabel: organization.sourceLabel,
        sourceHref: organization.sourceHref,
      };
    }),
  }));
  return placed >= MIN_MAPPED_ORGANIZATIONS ? sectors : null;
}

function PlaceSection({
  config,
  marks = {},
}: {
  config: PlaceConfig;
  marks?: Readonly<SiteChromeConfig['marks']>;
}) {
  const headingId = useId();
  const mapped = mapSectors(config);

  return (
    <section aria-labelledby={headingId} className="bg-space-900 py-16 sm:py-20">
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
          <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {config.facts.map((fact, index) => (
              <li key={`${index}:${fact.value}:${fact.label}`} className="p-4">
                <p className="font-mono-stat text-2xl font-medium text-white">
                  {fact.value}
                </p>
                <p className="mt-1 text-sm leading-snug text-white/60">{fact.label}</p>
                <SourceLink href={fact.sourceHref} label={fact.sourceLabel} />
              </li>
            ))}
          </ul>
        )}

        {mapped ? (
          <PlaceTriangleMap sectors={mapped} marks={marks} />
        ) : (
          config.sectors.length > 0 && (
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
          )
        )}
      </div>
    </section>
  );
}

export function renderPlace(
  ctx: HomeRenderContext,
  config: Record<string, unknown>,
): ReactNode {
  const parsed = parsePlaceConfig(config);
  return parsed ? <PlaceSection config={parsed} marks={ctx.orgMarks} /> : null;
}
