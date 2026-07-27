/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ComponentType } from 'react';

/**
 * One organizer sidebar tab, declared by its own feature (issue #254).
 * Drop a `<segment>.nav.ts` file in this folder that default-exports one of
 * these — the tab is auto-discovered by scripts/gen-organizer-nav.mjs into
 * `generated.ts`, so adding a tab never touches the shared layout again.
 */
export interface OrganizerNavRegistration {
  /**
   * URL segment under `/organizer/events/[slug]/`. Empty string = the root
   * Overview tab (href is the event root, no trailing segment).
   */
  segment: string;
  /** Sidebar label. */
  name: string;
  /** lucide-react icon component. */
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  /**
   * Sort position in the sidebar, ascending. Increments of 10 leave room to
   * insert a tab between two others without renumbering.
   */
  order: number;
  /**
   * Extra path fragments that also mark this tab active (e.g. Overview also
   * lights up on `/analytics`). Matched with `pathname.includes(fragment)`.
   */
  matchSegments?: string[];
  /** True only for the Overview tab whose href is the event root. */
  isRoot?: boolean;
  /**
   * Collapsible sidebar section this tab belongs to (issue #655). Omit to pin
   * the tab above every group — Overview is the only one that should.
   *
   * A tab with no group still renders, so a feature that has not been migrated
   * cannot silently vanish from the sidebar.
   */
  group?: OrganizerNavGroupId;
}

/**
 * Sidebar sections, in render order.
 *
 * Thirty flat tabs meant a third of the nav was visible at a typical laptop
 * height and the rest cost a scroll (#655). The ordering already implied this
 * grouping; these ids just make it renderable.
 */
export const ORGANIZER_NAV_GROUPS = [
  { id: 'program', label: 'Program' },
  { id: 'audience', label: 'Audience' },
  { id: 'partners', label: 'Partners' },
  { id: 'money', label: 'Finance' },
  { id: 'outreach', label: 'Outreach' },
  { id: 'operations', label: 'Operations' },
] as const;

export type OrganizerNavGroupId = (typeof ORGANIZER_NAV_GROUPS)[number]['id'];
