/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * homepage-compose (#1846 / #1823): the homepage page-walk, lifted out of
 * page.tsx so "the page renders from the registry" is a tested property.
 *
 * planHomepage keeps the resolver's order and drops types this build cannot
 * draw. renderHomepage calls the matching renderer and wraps each result in a
 * Fragment keyed by the resolver key — never a DOM node (event-landing wraps
 * in <div key>, which would change the homepage's DOM and break parity).
 *
 * A missing renderer is skipped: no throw, no placeholder, no fallback to
 * another renderer, no log. "Cannot evaluate" must not equal "is correct".
 */

import { createElement, Fragment } from 'react';
import type { ReactNode } from 'react';
import type { ResolvedSection } from '@/lib/homepage-sections';

/** Every type this build can draw. The renderer map is total over this list. */
export const RENDERABLE_SECTION_TYPES = [
  'HERO',
  'EVENTS_DIRECTORY',
  'SIZZLE_REEL',
  'SPONSOR_MARQUEE',
  'SPEAKERS',
  'NEWS',
  'NEWSLETTER',
  'CONTACT',
  'SITE_DIRECTORY',
  'MANIFESTO',
  'TRACKS',
  'PROGRAM_DAYS',
  'AUDIENCE_BAND',
  'SESSION_LIBRARY',
  'PLACE',
  'TESTIMONIALS',
  'TICKETS',
  'COMMITMENT',
  'HOME_HERO',
  'TRACK_RECORD',
  'NEXT_UP',
] as const;

export type RenderableSectionType = (typeof RENDERABLE_SECTION_TYPES)[number];

/**
 * Section types the page will actually show, for decisions one section makes
 * about another (NEXT_UP steps aside when a hero already leads with the
 * featured event). `accepts` names types whose renderer can still return
 * nothing for a bad config: such a row only counts when its config passes.
 */
export function shownSectionTypes(
  plan: ReadonlyArray<{ readonly type: string; readonly config: unknown }>,
  accepts: Readonly<Partial<Record<string, (config: unknown) => boolean>>> = {},
): Set<string> {
  const shown = new Set<string>();
  for (const section of plan) {
    const accept = accepts[section.type];
    if (accept && !accept(section.config)) continue;
    shown.add(section.type);
  }
  return shown;
}

export function planHomepage(
  sections: readonly ResolvedSection[],
  renderable: ReadonlySet<string>,
): ReadonlyArray<Pick<ResolvedSection, 'key' | 'type' | 'config'>> {
  const plan: Array<Pick<ResolvedSection, 'key' | 'type' | 'config'>> = [];
  for (const section of sections) {
    if (!renderable.has(section.type)) continue;
    plan.push({
      key: section.key,
      type: section.type,
      config: section.config,
    });
  }
  return plan;
}

export function renderHomepage<Ctx>(
  plan: ReadonlyArray<Pick<ResolvedSection, 'key' | 'type' | 'config'>>,
  renderers: Readonly<
    Partial<Record<string, (ctx: Ctx, config: Record<string, unknown>) => ReactNode>>
  >,
  ctx: Ctx,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  for (const entry of plan) {
    const render = renderers[entry.type];
    if (!render) continue;
    nodes.push(createElement(Fragment, { key: entry.key }, render(ctx, entry.config)));
  }
  return nodes;
}
