/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The sample plan-of-record Playbook.
 *
 * Source: `docs/examples/sample-organizer-plan.html`, a fictional organizer
 * plan for an invented event. It replaces a real event's private plan so the
 * open source repository can ship a working plan-of-record Playbook.
 *
 * Pure: builds the catalog object from an HTML string. No Prisma / fs.
 * `scripts/gen-sample-playbook.ts` writes the result to
 * `src/lib/sample-playbook.json`, and the catalog test fails if the two drift.
 */

import {
  LEGACY_ORGANIZER_PLAN_EVENT_START,
  importedTasksToTemplateItems,
  parseOrganizerPlan,
  type ImportedOrganizerPlan,
} from './organizer-plan-import-core';
import type { FigureBinding } from './event-plan-figure-core';
import type { ProjectTemplateItem } from './project-template-core';
import type { ProjectTaskPriorityValue } from './project-task-core';

export const SAMPLE_PLAYBOOK_ID = 'playbook-sample-plan-of-record';
export const SAMPLE_PLAYBOOK_SOURCE_KEY = 'sample-organizer-plan';
export const SAMPLE_PLAYBOOK_NAME = 'Sample plan of record · two-day conference';
export const SAMPLE_PLAYBOOK_DESCRIPTION =
  'A fictional two-day conference plan: narrative sections, live figures, and a master task list to adapt for your own event.';

/**
 * Live figures for the sample plan, keyed to its own sections
 * (01 summary, 02 shape, 04 venue, 06 tickets, 09 community, 10 budget).
 * The ATA defaults name Monday/Tuesday rooms and ATA's section numbers.
 */
export const SAMPLE_PLAYBOOK_FIGURES: Array<{
  key: string;
  label: string;
  binding: FigureBinding;
  sectionNumbers: string[];
}> = [
  {
    key: 'event_capacity',
    label: 'Event capacity',
    binding: { kind: 'event_capacity' },
    sectionNumbers: ['01', '04'],
  },
  {
    key: 'room_capacity',
    label: 'Total room capacity',
    binding: { kind: 'capacity', day: 'all' },
    sectionNumbers: ['02', '04'],
  },
  {
    key: 'keynote_headroom',
    label: 'Keynote room headroom',
    binding: { kind: 'headroom' },
    sectionNumbers: ['04'],
  },
  {
    key: 'ticket_revenue',
    label: 'Planned ticket revenue',
    binding: { kind: 'ticket_revenue' },
    sectionNumbers: ['06', '10'],
  },
  {
    key: 'comped_bodies',
    label: 'Comped and scholarship passes',
    binding: { kind: 'comped_bodies' },
    sectionNumbers: ['09'],
  },
];

/** An earlier row that a later row with the same source number replaced. */
export type PlaybookSupersededPair = {
  sourceNumber: number;
  title: string;
  description: string;
  owner: string;
  gate: string;
  milestone: string;
  dueOffsetDays: number;
  priority: ProjectTaskPriorityValue;
  taskStatus: 'TODO' | 'BLOCKED' | 'DONE';
  sectionNumber: string | null;
};

export type SamplePlaybookCatalog = {
  id: string;
  sourceKey: string;
  name: string;
  description: string;
  derivedFromAnchorDate: string;
  items: ProjectTemplateItem[];
  sections: ImportedOrganizerPlan['sections'];
  figures: typeof SAMPLE_PLAYBOOK_FIGURES;
  supersededPairs: PlaybookSupersededPair[];
};

/** "205 days before the event", "the day of the event", "30 days after the event". */
export function relativeDue(dueOffsetDays: number): string {
  if (dueOffsetDays === 0) return 'the day of the event';
  const n = Math.abs(dueOffsetDays);
  const days = n === 1 ? '1 day' : `${n} days`;
  return dueOffsetDays < 0 ? `${days} before the event` : `${days} after the event`;
}

/**
 * The plan's gate column holds calendar dates for the fictional event. A
 * project created from the Playbook re-anchors due dates to its own event,
 * so the description says when the task is due relative to the event instead
 * of repeating a date that would not move with it.
 */
function relativeGateDescription(description: string, dueOffsetDays: number): string {
  return description
    .split('\n')
    .map((line) => (line.startsWith('Gate: ') ? `Due: ${relativeDue(dueOffsetDays)}` : line))
    .join('\n');
}

export function buildSamplePlaybookCatalog(
  html: string
): { ok: true; catalog: SamplePlaybookCatalog } | { ok: false; error: string } {
  const parsed = parseOrganizerPlan(html);
  if (!parsed.ok) return parsed;
  const { plan } = parsed;
  const supersededPairs: PlaybookSupersededPair[] = plan.tasks
    .filter((t) => t.supersededBySourceNumber != null)
    .map((t) => ({
      sourceNumber: t.sourceNumber,
      title: t.title,
      description: relativeGateDescription(t.description, t.dueOffsetDays),
      owner: t.owner,
      gate: t.gate,
      milestone: t.milestone,
      dueOffsetDays: t.dueOffsetDays,
      priority: t.priority,
      taskStatus: t.taskStatus,
      sectionNumber: t.sectionNumber,
    }));
  return {
    ok: true,
    catalog: {
      id: SAMPLE_PLAYBOOK_ID,
      sourceKey: SAMPLE_PLAYBOOK_SOURCE_KEY,
      name: SAMPLE_PLAYBOOK_NAME,
      description: SAMPLE_PLAYBOOK_DESCRIPTION,
      derivedFromAnchorDate: LEGACY_ORGANIZER_PLAN_EVENT_START,
      items: importedTasksToTemplateItems(plan.tasks).map((item) =>
        item.description
          ? {
              ...item,
              description: relativeGateDescription(item.description, item.dueOffsetDays),
            }
          : item
      ),
      sections: plan.sections,
      figures: SAMPLE_PLAYBOOK_FIGURES,
      supersededPairs,
    },
  };
}
