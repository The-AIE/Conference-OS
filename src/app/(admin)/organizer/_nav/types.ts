/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { ComponentType } from 'react';

/**
 * Declare each sidebar tab in a default-exported `<segment>.nav.ts` file.
 * scripts/gen-organizer-nav.mjs discovers these registrations so features can add navigation
 * without editing the shared layout.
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
   * Assign a collapsible sidebar group, or omit it to pin the tab above all groups. Ungrouped tabs
   * remain visible, with Overview intentionally pinned.
   */
  group?: OrganizerNavGroupId;
}

/** Group sidebar tabs in display order so the full navigation is usable at typical laptop heights. */
export const ORGANIZER_NAV_GROUPS = [
  { id: 'program', label: 'Program' },
  { id: 'audience', label: 'Audience' },
  { id: 'partners', label: 'Partners' },
  { id: 'money', label: 'Finance' },
  { id: 'outreach', label: 'Outreach' },
  { id: 'operations', label: 'Operations' },
] as const;

export type OrganizerNavGroupId = (typeof ORGANIZER_NAV_GROUPS)[number]['id'];
