'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The Triangle, lit (#1983, #2098): one light per town. Sector chips filter
 * the towns. The town list is the accessible control — native <details>, so
 * every organization is in the server markup and opens without JavaScript.
 * The SVG is a pointer mirror: lights are not tab stops.
 *
 * The first time the map is seen, each town's path draws to the venue, then
 * the venue lands. The server markup is that settled state, so with reduced
 * motion, or without IntersectionObserver or Web Animations, nothing moves.
 * The open town is chosen during render, not in an effect, so the first paint
 * matches the server HTML.
 */

import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';
import { resolvedOrgMark } from '@/lib/site-chrome-marks';
import type { SiteChromeConfig } from '@/lib/site-chrome-config';
import {
  ACROSS_THE_TRIANGLE,
  ACROSS_TOWN_KEY,
  LIGHT_HIT_RADIUS,
  VENUE,
  defaultTown,
  mapViewBox,
  project,
  townGroups,
  townLightRadius,
  townMarks,
  triangleOutline,
  unplacedOrganizations,
  type PlaceTownFilter,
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

/** One scroll per light click, counted so repeat clicks and later toggles never replay it. */
interface ScrollRequest {
  id: string;
  count: number;
}

interface TownPanel {
  townKey: string;
  label: string;
  count: number;
  organizations: readonly PlaceMapOrganization[];
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const EASE = 'cubic-bezier(0.25, 0.1, 0.25, 1)';
const PATH_MS = 900;
const PATH_STAGGER_MS = 28;
const LAND_MS = 420;
const DIMMED_OPACITY = 0.25;
const LINK_CLASS =
  'inline-flex min-h-11 items-center text-sm font-medium text-[#66AAFF] underline decoration-[#66AAFF]/40 underline-offset-4 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#66AAFF]';
const SUMMARY_CLASS =
  'flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#66AAFF] [&::-webkit-details-marker]:hidden';
const ORG_SUMMARY_CLASS =
  'flex min-h-11 min-w-0 cursor-pointer list-none items-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#66AAFF] [&::-webkit-details-marker]:hidden';

function MarkImage({
  src,
  className,
  onError,
}: {
  src: string;
  className: string;
  onError?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    // Decorative: the organization name in this summary is the accessible name.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      aria-hidden="true"
      loading="lazy"
      decoding="async"
      className={className}
      onError={() => {
        setFailed(true);
        onError?.();
      }}
    />
  );
}

/**
 * A wordmark already spells the name, so only the logo is visual and the
 * name stays sr-only while that image renders. A load or decode failure
 * shows the name. A symbol does not spell it, so a 22px slot sits in front
 * of the visible name. An empty catalog, or a host that is not in it, stays text.
 */
function OrganizationSummary({
  organization,
  marks,
}: {
  organization: PlaceMapOrganization;
  marks: Readonly<SiteChromeConfig['marks']>;
}) {
  const mark = resolvedOrgMark(organization.sourceHref, marks);
  const markSrc = mark?.src ?? null;
  const kind = mark?.kind ?? null;
  const name = organization.name;
  const [failedWordmark, setFailedWordmark] = useState<string | null>(null);
  const wordmarkFailed = markSrc !== null && failedWordmark === markSrc;
  return (
    <summary className={ORG_SUMMARY_CLASS}>
      {markSrc && kind === 'wordmark' ? (
        <span title={name} className="flex min-w-0 max-w-full items-center">
          <MarkImage
            src={markSrc}
            className="h-[22px] w-auto max-w-[min(132px,100%)] object-contain object-left brightness-0 invert"
            onError={() => setFailedWordmark(markSrc)}
          />
          <span className={wordmarkFailed ? 'min-w-0 truncate text-base font-medium text-white' : 'sr-only'}>{name}</span>
        </span>
      ) : (
        <span className="flex w-full min-w-0 items-center gap-2">
          {markSrc && kind === 'symbol' ? (
            <span className="inline-flex size-[22px] shrink-0 items-center justify-center">
              <MarkImage
                src={markSrc}
                className="size-[22px] max-w-full object-contain brightness-0 invert"
              />
            </span>
          ) : null}
          <span title={name} className="min-w-0 truncate text-base font-medium text-white">
            {name}
          </span>
        </span>
      )}
    </summary>
  );
}

/** Paths draw from each town to the venue, then the venue lands; paused until seen. */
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

function employerCount(count: number): string {
  return `${count} ${count === 1 ? 'employer' : 'employers'}`;
}

function ExternalLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function closeSiblingTowns(current: HTMLDetailsElement) {
  const list = current.closest('[data-place-town-list]');
  if (!list) return;
  for (const node of list.querySelectorAll<HTMLDetailsElement>('details[name="place-town"]')) {
    if (node !== current && node.open) node.open = false;
  }
}

export function PlaceTriangleMap({
  sectors,
  marks = {},
}: {
  sectors: readonly PlaceMapSector[];
  /** Install catalog. Omitted or empty keeps every organization as text. */
  marks?: Readonly<SiteChromeConfig['marks']>;
}) {
  const sectorLabelId = useId();
  const mapRef = useRef<SVGSVGElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<string, HTMLDetailsElement>());
  const [filter, setFilter] = useState<PlaceTownFilter>('all');
  // Chosen while rendering so the server HTML and the first client paint agree.
  const [openTownKey, setOpenTownKey] = useState<string | null>(() =>
    defaultTown(townGroups(sectors, 'all')),
  );
  const [scrollRequest, setScrollRequest] = useState<ScrollRequest | null>(null);

  const allGroups = townGroups(sectors, 'all');
  const visibleGroups = townGroups(sectors, filter);
  const unplaced = unplacedOrganizations(sectors, filter);
  const visibleCount = new Map(visibleGroups.map((group) => [group.townKey, group.count]));
  const frame = mapViewBox(townMarks(allGroups));
  const venue = project(VENUE.lat, VENUE.lng);
  const lights = townMarks(allGroups).map((mark) => {
    const count = visibleCount.get(mark.key) ?? 0;
    return { ...mark, count, r: townLightRadius(count), active: count > 0 };
  });

  const panels: TownPanel[] = [
    ...visibleGroups.map((group) => ({
      townKey: group.townKey,
      label: group.label,
      count: group.count,
      organizations: group.organizations,
    })),
    ...(unplaced.length > 0
      ? [
          {
            townKey: ACROSS_TOWN_KEY,
            label: ACROSS_THE_TRIANGLE,
            count: unplaced.length,
            organizations: unplaced,
          },
        ]
      : []),
  ];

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

  // Runs once per light click, after that click's town has rendered open.
  useEffect(() => {
    if (!scrollRequest) return;
    const item = itemRefs.current.get(scrollRequest.id);
    if (!item || typeof item.scrollIntoView !== 'function') return;
    const reduced =
      typeof window.matchMedia === 'function' && window.matchMedia(REDUCED_MOTION_QUERY).matches;
    item.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
  }, [scrollRequest]);

  const chooseFilter = (next: PlaceTownFilter) => {
    const nextGroups = townGroups(sectors, next);
    setFilter(next);
    setOpenTownKey((current) => {
      if (current === ACROSS_TOWN_KEY && unplacedOrganizations(sectors, next).length > 0) {
        return current;
      }
      if (current && nextGroups.some((group) => group.townKey === current)) return current;
      return defaultTown(nextGroups);
    });
  };

  const chooseTown = (townKey: string) => {
    setOpenTownKey(townKey);
    setScrollRequest((previous) => ({ id: townKey, count: (previous?.count ?? 0) + 1 }));
  };

  const onTownToggle = (townKey: string) => (event: SyntheticEvent<HTMLDetailsElement>) => {
    const details = event.currentTarget;
    if (details.open) {
      setOpenTownKey(townKey);
      closeSiblingTowns(details);
      return;
    }
    // A sibling opening in the same turn queues its own update. Only clear the
    // selection when this town closed and nothing else is open.
    setOpenTownKey((current) => {
      if (current !== townKey) return current;
      const list = details.closest('[data-place-town-list]');
      const otherOpen = list
        ? [...list.querySelectorAll<HTMLDetailsElement>('details[name="place-town"]')].some(
            (node) => node !== details && node.open,
          )
        : false;
      return otherOpen ? current : null;
    });
  };

  return (
    <div data-place-map className="mt-6">
      <p id={sectorLabelId} className="text-xs uppercase tracking-[0.18em] text-white/50">
        Sector
      </p>
      <div
        role="group"
        aria-labelledby={sectorLabelId}
        className="mt-2 flex flex-wrap gap-2"
      >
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

      <div className="mt-4 grid gap-8 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <figure className="rounded-[18px] bg-white/[0.04] p-2">
          <svg
            ref={mapRef}
            viewBox={frame}
            aria-hidden="true"
            className="mx-auto block h-auto max-h-64 w-auto max-w-full"
          >
            <polygon
              points={triangleOutline()}
              fill="none"
              stroke="#ef8b39"
              strokeOpacity={0.45}
              strokeWidth={1.5}
              strokeLinejoin="round"
            />
            <g>
              {lights.map((light) => (
                <line
                  key={`path:${light.key}`}
                  data-place-path={light.key}
                  x1={light.x}
                  y1={light.y}
                  x2={venue.x}
                  y2={venue.y}
                  pathLength={1}
                  strokeDasharray="1"
                  stroke="#66AAFF"
                  strokeWidth={1}
                  strokeOpacity={light.active ? 0.55 : 0.12}
                  className="motion-safe:transition-[stroke-opacity] motion-safe:duration-300"
                />
              ))}
            </g>
            <g>
              {lights.map((light) => {
                const selected = openTownKey === light.key;
                return (
                  <g
                    key={`light:${light.key}`}
                    data-place-light={light.key}
                    data-selected={selected ? 'true' : 'false'}
                    opacity={light.active ? 1 : DIMMED_OPACITY}
                    pointerEvents={light.active ? 'auto' : 'none'}
                    onClick={light.active ? () => chooseTown(light.key) : undefined}
                    className={light.active ? 'cursor-pointer' : undefined}
                  >
                    <circle cx={light.x} cy={light.y} r={LIGHT_HIT_RADIUS} fill="transparent" />
                    {selected && (
                      <circle
                        cx={light.x}
                        cy={light.y}
                        r={light.r + 4}
                        fill="none"
                        stroke="#66AAFF"
                        strokeWidth={1.5}
                        pointerEvents="none"
                      />
                    )}
                    <circle cx={light.x} cy={light.y} r={light.r} fill="#66AAFF" />
                  </g>
                );
              })}
            </g>
            <g>
              {lights.map((light) => (
                <text
                  key={`label:${light.key}`}
                  x={light.x}
                  y={light.y - light.r - 10}
                  textAnchor="middle"
                  className="fill-white/55 text-[14px] uppercase tracking-[0.14em]"
                >
                  {light.label}
                </text>
              ))}
            </g>
            {/* After the lights, so the Raleigh light (a few units away) cannot cover the diamond. */}
            <g data-place-venue style={{ transformBox: 'fill-box', transformOrigin: 'center' }}>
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
              x={venue.x}
              y={venue.y + 30}
              textAnchor="middle"
              className="fill-[#ef8b39] text-[14px] uppercase tracking-[0.14em]"
            >
              The venue
            </text>
          </svg>
        </figure>

        <div className="relative min-w-0">
          <div
            ref={listRef}
            data-place-town-list
            className="flex flex-col gap-1 lg:absolute lg:inset-0 lg:overflow-y-auto"
          >
            {panels.map((panel) => (
              <details
                key={panel.townKey}
                ref={(element) => {
                  if (element) itemRefs.current.set(panel.townKey, element);
                  else itemRefs.current.delete(panel.townKey);
                }}
                name="place-town"
                data-place-town={panel.townKey}
                open={openTownKey === panel.townKey}
                onToggle={onTownToggle(panel.townKey)}
                className="rounded-[18px] px-3 open:bg-white/[0.04]"
              >
                <summary className={SUMMARY_CLASS}>
                  <span className="text-base font-medium text-white">{panel.label}</span>
                  <span className="shrink-0 text-xs text-white/50">
                    · {employerCount(panel.count)}
                  </span>
                </summary>
                <div data-place-org-grid className="grid min-w-0 grid-cols-1 gap-1 pb-3 lg:grid-cols-2">
                  {panel.organizations.map((organization) => (
                    <details key={organization.id} data-place-organization={organization.id} className="min-w-0 px-2">
                      <OrganizationSummary organization={organization} marks={marks} />
                      <div className="pb-3">
                        {organization.description && (
                          <p className="max-w-prose leading-relaxed text-white/70">{organization.description}</p>
                        )}
                        {organization.aiNote && (
                          <p className="mt-3 max-w-prose leading-relaxed text-white/70">
                            <span className="text-xs uppercase tracking-[0.18em] text-[#66AAFF]">AI at work </span>
                            {organization.aiNote}{' '}
                            {organization.aiSourceHref && (
                              <ExternalLink href={organization.aiSourceHref}>Source</ExternalLink>
                            )}
                          </p>
                        )}
                        <ExternalLink href={organization.sourceHref}>{organization.sourceLabel}</ExternalLink>
                      </div>
                    </details>
                  ))}
                </div>
              </details>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
