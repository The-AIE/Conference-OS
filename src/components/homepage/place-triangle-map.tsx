'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * The Triangle, lit (#1983): the PLACE section's organizations as lights on a
 * map of the Triangle towns. Sector chips filter; a light or a list item opens
 * that organization's description, its AI note, and the sources for both.
 *
 * The list is native <details>, so every description is in the server markup
 * and opens without JavaScript; the map mirrors it for pointer users. The
 * event page's one narrative moment: the first time the map is seen, each
 * light's path draws to the venue in Raleigh, then the venue lands. The server
 * markup is the final state, so with reduced motion, or without
 * IntersectionObserver or Web Animations, nothing moves.
 */

import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';
import {
  LIGHT_HIT_RADIUS,
  VENUE,
  mapViewBox,
  placeLights,
  project,
  triangleOutline,
} from '@/components/homepage/place-map';

export interface PlaceMapOrganization {
  id: string;
  name: string;
  townKey: string | null;
  townLabel: string | null;
  description: string | null;
  aiNote: string | null;
  aiSourceHref: string | null;
  sourceLabel: string;
  sourceHref: string;
}

export interface PlaceMapSector {
  label: string;
  organizations: PlaceMapOrganization[];
}

type SectorFilter = number | 'all';

/** One scroll per light click, counted so repeat clicks and later toggles never replay it. */
interface ScrollRequest {
  id: string;
  count: number;
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const EASE = 'cubic-bezier(0.25, 0.1, 0.25, 1)';
const PATH_MS = 900;
const PATH_STAGGER_MS = 28;
const LAND_MS = 420;
const LINK_CLASS =
  'inline-flex min-h-11 items-center text-sm font-medium text-[#66AAFF] underline decoration-[#66AAFF]/40 underline-offset-4 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#66AAFF]';

/** Paths draw from each light to the venue, then the venue lands; paused until seen. */
function prepareArrival(map: SVGSVGElement): Animation[] {
  const paths = Array.from(map.querySelectorAll<SVGElement>('[data-place-path]'));
  const venue = map.querySelector<SVGElement>('[data-place-venue]');
  if (paths.length === 0 || typeof paths[0].animate !== 'function') return [];
  const animations: Animation[] = [];
  const add = (element: Element, keyframes: Keyframe[], duration: number, delay: number) => {
    const animation = element.animate(keyframes, { duration, delay, easing: EASE, fill: 'backwards' });
    animation.pause();
    animations.push(animation);
  };
  paths.forEach((path, index) => {
    add(path, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], PATH_MS, index * PATH_STAGGER_MS);
  });
  if (venue) {
    add(
      venue,
      [{ transform: 'scale(1.8)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }],
      LAND_MS,
      paths.length * PATH_STAGGER_MS + PATH_MS * 0.6,
    );
  }
  return animations;
}

function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

export function PlaceTriangleMap({ sectors }: { sectors: readonly PlaceMapSector[] }) {
  const titleId = useId();
  const mapRef = useRef<SVGSVGElement>(null);
  const itemRefs = useRef(new Map<string, HTMLDetailsElement>());
  const firstId = sectors[0]?.organizations[0]?.id ?? null;
  const [filter, setFilter] = useState<SectorFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(firstId);
  const [scrollRequest, setScrollRequest] = useState<ScrollRequest | null>(null);

  const organizations = sectors.flatMap((sector, sectorIndex) =>
    sector.organizations.map((organization) => ({ ...organization, sectorIndex })),
  );
  const { lights, towns } = placeLights(organizations);
  const venue = project(VENUE.lat, VENUE.lng);
  const inFilter = (sectorIndex: number) => filter === 'all' || filter === sectorIndex;
  const townCount = new Set(lights.map((light) => light.townKey)).size;

  useEffect(() => {
    const map = mapRef.current;
    if (!map || typeof IntersectionObserver === 'undefined') return undefined;
    const motion =
      typeof window.matchMedia === 'function' ? window.matchMedia(REDUCED_MOTION_QUERY) : null;
    if (motion?.matches) return undefined;
    const animations = prepareArrival(map);
    if (animations.length === 0) return undefined;

    const settle = () => {
      for (const animation of animations) animation.cancel();
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        for (const animation of animations) animation.play();
      },
      { threshold: 0.3 },
    );
    const onMotionChange = (event: MediaQueryListEvent) => {
      if (!event.matches) return;
      observer.disconnect();
      settle();
    };
    observer.observe(map);
    motion?.addEventListener('change', onMotionChange);
    return () => {
      observer.disconnect();
      motion?.removeEventListener('change', onMotionChange);
      settle();
    };
  }, []);

  // Runs once per light click, after that click's selection has rendered open.
  useEffect(() => {
    if (!scrollRequest) return;
    const item = itemRefs.current.get(scrollRequest.id);
    if (!item || typeof item.scrollIntoView !== 'function') return;
    const reduced =
      typeof window.matchMedia === 'function' && window.matchMedia(REDUCED_MOTION_QUERY).matches;
    item.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
  }, [scrollRequest]);

  const chooseFilter = (next: SectorFilter) => {
    setFilter(next);
    if (next === 'all') return;
    const current = organizations.find((organization) => organization.id === selectedId);
    if (!current || current.sectorIndex !== next) {
      setSelectedId(sectors[next]?.organizations[0]?.id ?? null);
    }
  };

  const chooseLight = (id: string) => {
    setSelectedId(id);
    setScrollRequest((previous) => ({ id, count: (previous?.count ?? 0) + 1 }));
  };

  const onToggle = (id: string) => (event: SyntheticEvent<HTMLDetailsElement>) => {
    const open = event.currentTarget.open;
    if (open && selectedId !== id) setSelectedId(id);
    if (!open && selectedId === id) setSelectedId(null);
  };

  const visibleSectors = sectors
    .map((sector, sectorIndex) => ({ sector, sectorIndex }))
    .filter(({ sectorIndex }) => inFilter(sectorIndex));

  return (
    <div data-place-map className="mt-16">
      <div role="group" aria-label="Show organizations by sector" className="flex flex-wrap gap-2">
        {(['all', ...sectors.map((_, index) => index)] as const).map((option) => (
          <button
            key={String(option)}
            type="button"
            aria-pressed={filter === option}
            onClick={() => chooseFilter(option)}
            className="min-h-11 rounded-full px-5 text-sm font-medium text-white/85 ring-1 ring-white/30 transition-colors hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#66AAFF] aria-pressed:bg-[#66AAFF] aria-pressed:text-[#0B1426] aria-pressed:ring-[#66AAFF]"
          >
            {option === 'all' ? 'All' : sectors[option].label}
          </button>
        ))}
      </div>

      <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-start">
        <figure className="rounded-[18px] bg-white/[0.04] p-2 sm:p-4">
          <svg
            ref={mapRef}
            viewBox={mapViewBox(lights, towns)}
            role="img"
            aria-labelledby={titleId}
            className="h-auto w-full"
          >
            <title id={titleId}>
              {`A map of the Triangle with ${lights.length} organizations in ${townCount} towns, each with a path to the Raleigh Convention Center. Every organization is in the list beside the map.`}
            </title>
            <polygon
              points={triangleOutline()}
              fill="none"
              stroke="#ef8b39"
              strokeOpacity={0.45}
              strokeWidth={1.5}
              strokeLinejoin="round"
            />
            <g aria-hidden="true">
              {lights.map((light) => (
                <line
                  key={`path:${light.id}`}
                  data-place-path
                  x1={light.x}
                  y1={light.y}
                  x2={venue.x}
                  y2={venue.y}
                  pathLength={1}
                  strokeDasharray="1"
                  stroke="#66AAFF"
                  strokeWidth={1}
                  strokeOpacity={inFilter(light.sectorIndex) ? 0.16 : 0}
                  className="motion-safe:transition-[stroke-opacity] motion-safe:duration-300"
                />
              ))}
            </g>
            <g aria-hidden="true">
              {towns.map((town) => (
                <text
                  key={`town:${town.key}`}
                  x={town.x}
                  y={town.y - town.ringRadius - 10}
                  textAnchor="middle"
                  className="fill-white/55 text-[14px] uppercase tracking-[0.14em]"
                >
                  {town.label}
                </text>
              ))}
            </g>
            <g data-place-venue aria-hidden="true" style={{ transformBox: 'fill-box', transformOrigin: 'center' }}>
              <rect
                x={venue.x - 7}
                y={venue.y - 7}
                width={14}
                height={14}
                transform={`rotate(45 ${venue.x} ${venue.y})`}
                fill="#ef8b39"
              />
            </g>
            <text
              aria-hidden="true"
              x={venue.x}
              y={venue.y + 30}
              textAnchor="middle"
              className="fill-[#ef8b39] text-[14px] uppercase tracking-[0.14em]"
            >
              The venue
            </text>
            <g aria-hidden="true">
              {lights.map((light) => {
                const organization = organizations.find((candidate) => candidate.id === light.id);
                const active = inFilter(light.sectorIndex);
                const selected = selectedId === light.id;
                return (
                  <g
                    key={`light:${light.id}`}
                    data-place-light={light.id}
                    onClick={active ? () => chooseLight(light.id) : undefined}
                    className={active ? 'cursor-pointer' : 'pointer-events-none'}
                    opacity={active ? 1 : 0.15}
                  >
                    <title>{organization?.name ?? ''}</title>
                    {/* Half the minimum light spacing, so targets never overlap. */}
                    <circle cx={light.x} cy={light.y} r={LIGHT_HIT_RADIUS} fill="transparent" />
                    {selected && (
                      // Decorative: it must never take a click meant for a neighboring light.
                      <circle cx={light.x} cy={light.y} r={10} fill="none" stroke="#66AAFF" strokeWidth={1.5} pointerEvents="none" />
                    )}
                    <circle cx={light.x} cy={light.y} r={selected ? 6 : 4.5} fill="#66AAFF" />
                  </g>
                );
              })}
            </g>
          </svg>
        </figure>

        <div>
          {visibleSectors.map(({ sector, sectorIndex }) => (
            <div key={`${sectorIndex}:${sector.label}`} className="mb-8 last:mb-0">
              {/* white/50, not /45: on #0B1426 (place section bg-space-900), /45 composites to 4.496:1 — under the 4.5:1 AA floor. */}
              <h3 className="text-xs uppercase tracking-[0.18em] text-white/50">{sector.label}</h3>
              <ul className="mt-3">
                {sector.organizations.map((organization) => (
                  <li key={organization.id}>
                    <details
                      ref={(element) => {
                        if (element) itemRefs.current.set(organization.id, element);
                        else itemRefs.current.delete(organization.id);
                      }}
                      data-place-organization={organization.id}
                      open={selectedId === organization.id}
                      onToggle={onToggle(organization.id)}
                      className="group rounded-[18px] px-4 open:bg-white/[0.04]"
                    >
                      <summary className="flex min-h-11 cursor-pointer list-none items-baseline justify-between gap-4 py-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#66AAFF] [&::-webkit-details-marker]:hidden">
                        <span className="text-base font-medium text-white">{organization.name}</span>
                        {/* white/50, not /45: on open:bg-white/[0.04] over #0B1426, /45 composites to 4.40:1 — under the 4.5:1 AA floor. */}
                        {organization.townLabel && (
                          <span className="shrink-0 text-xs text-white/50">{organization.townLabel}</span>
                        )}
                      </summary>
                      <div className="pb-4">
                        {organization.description && (
                          <p className="max-w-prose leading-relaxed text-white/70">{organization.description}</p>
                        )}
                        {organization.aiNote && organization.aiSourceHref && (
                          <p className="mt-3 max-w-prose leading-relaxed text-white/70">
                            <span className="text-xs uppercase tracking-[0.18em] text-[#66AAFF]">AI at work </span>
                            {organization.aiNote}{' '}
                            <ExternalLink href={organization.aiSourceHref}>Source</ExternalLink>
                          </p>
                        )}
                        <ExternalLink href={organization.sourceHref}>{organization.sourceLabel}</ExternalLink>
                      </div>
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
