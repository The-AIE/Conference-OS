/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Curated Production Hub Playbook templates (#973).
 *
 * Stable string ids so `ensureDefaultProjectTemplates` can upsert without
 * duplicates across deploys. itemsJson matches {@link ProjectTemplateItem}.
 */

import type { FigureBinding } from './event-plan-figure-core';
import type { PlanSectionPayload } from './event-plan-core';
import type { ProjectTemplateItem } from './project-template-core';
import samplePlaybook from './sample-playbook.json';
import type { PlaybookSupersededPair } from './sample-playbook';
import { parseProjectTemplateItems } from './project-template-core';
import { parsePlanSectionsJson } from './event-plan-core';
import { parseFigureBinding } from './event-plan-figure-core';

export type DefaultProjectTemplate = {
  id: string;
  name: string;
  description: string;
  items: ProjectTemplateItem[];
  sections?: PlanSectionPayload[];
  figures?: Array<{
    key: string;
    label: string;
    binding: FigureBinding;
    sectionNumbers: string[];
  }>;
  sourceKey?: string;
  derivedFromAnchorDate?: string;
};

/** Single-track conference · ~200 attendees — classic CFP → show → recap arc. */
export const PLAYBOOK_SINGLE_TRACK_200: DefaultProjectTemplate = {
  id: 'playbook-single-track-200',
  name: 'Single-track conference · 200 attendees',
  description:
    'CFP, venue, speakers, registration, show week, and recap for a one-room event.',
  items: [
    {
      title: 'Lock venue contract',
      milestone: 'Venue & ops',
      dueOffsetDays: -180,
      priority: 'HIGH',
      description: 'Signed contract, deposit, room block hold.',
    },
    {
      title: 'Publish CFP',
      milestone: 'Program',
      dueOffsetDays: -150,
      priority: 'HIGH',
    },
    {
      title: 'Close CFP',
      milestone: 'Program',
      dueOffsetDays: -120,
      priority: 'HIGH',
    },
    {
      title: 'Notify accepted speakers',
      milestone: 'Program',
      dueOffsetDays: -100,
      priority: 'HIGH',
    },
    {
      title: 'Open early-bird registration',
      milestone: 'Registration',
      dueOffsetDays: -90,
      priority: 'HIGH',
    },
    {
      title: 'Confirm AV / livestream vendor',
      milestone: 'Venue & ops',
      dueOffsetDays: -60,
      priority: 'MEDIUM',
    },
    {
      title: 'Close early-bird; regular pricing',
      milestone: 'Registration',
      dueOffsetDays: -45,
      priority: 'MEDIUM',
    },
    {
      title: 'Collect speaker decks + bios',
      milestone: 'Program',
      dueOffsetDays: -21,
      priority: 'HIGH',
    },
    {
      title: 'Final run-of-show + room diagram',
      milestone: 'Show week',
      dueOffsetDays: -7,
      priority: 'HIGH',
    },
    {
      title: 'Print badges + check-in kit',
      milestone: 'Show week',
      dueOffsetDays: -3,
      priority: 'MEDIUM',
    },
    {
      title: 'On-site check-in dry run',
      milestone: 'Show week',
      dueOffsetDays: -1,
      priority: 'MEDIUM',
    },
    {
      title: 'Event day — doors',
      milestone: 'Show week',
      dueOffsetDays: 0,
      priority: 'HIGH',
    },
    {
      title: 'Send attendee recap + survey',
      milestone: 'Post-event',
      dueOffsetDays: 7,
      priority: 'HIGH',
    },
    {
      title: 'Sponsor fulfillment report',
      milestone: 'Post-event',
      dueOffsetDays: 14,
      priority: 'MEDIUM',
    },
  ],
};

/** Multi-day conference with tracks, sponsors, and a longer runway. */
const PLAYBOOK_MULTI_DAY: DefaultProjectTemplate = {
  id: 'playbook-multi-day-conference',
  name: 'Multi-day conference · tracks + sponsors',
  description:
    'Longer runway for multi-track programs, sponsorships, and multi-day ops.',
  items: [
    {
      title: 'Form organizing committee',
      milestone: 'Kickoff',
      dueOffsetDays: -270,
      priority: 'HIGH',
    },
    {
      title: 'Secure primary venue + overflow',
      milestone: 'Kickoff',
      dueOffsetDays: -240,
      priority: 'HIGH',
    },
    {
      title: 'Open sponsorship prospectus',
      milestone: 'Sponsorship',
      dueOffsetDays: -210,
      priority: 'HIGH',
    },
    {
      title: 'Publish multi-track CFP',
      milestone: 'Program',
      dueOffsetDays: -180,
      priority: 'HIGH',
    },
    {
      title: 'Close CFP / begin reviews',
      milestone: 'Program',
      dueOffsetDays: -150,
      priority: 'HIGH',
    },
    {
      title: 'Accept talks + assign tracks',
      milestone: 'Program',
      dueOffsetDays: -120,
      priority: 'HIGH',
    },
    {
      title: 'Open general registration',
      milestone: 'Registration',
      dueOffsetDays: -100,
      priority: 'HIGH',
    },
    {
      title: 'Confirm keynote contracts',
      milestone: 'Program',
      dueOffsetDays: -90,
      priority: 'HIGH',
    },
    {
      title: 'Sponsor booth layout locked',
      milestone: 'Sponsorship',
      dueOffsetDays: -60,
      priority: 'MEDIUM',
    },
    {
      title: 'Hotel block final rooming list',
      milestone: 'Ops',
      dueOffsetDays: -30,
      priority: 'MEDIUM',
    },
    {
      title: 'Volunteer schedule published',
      milestone: 'Ops',
      dueOffsetDays: -14,
      priority: 'MEDIUM',
    },
    {
      title: 'Full tech dress rehearsal',
      milestone: 'Show week',
      dueOffsetDays: -2,
      priority: 'HIGH',
    },
    {
      title: 'Day 1 doors',
      milestone: 'Show week',
      dueOffsetDays: 0,
      priority: 'HIGH',
    },
    {
      title: 'Day 2 ops + social',
      milestone: 'Show week',
      dueOffsetDays: 1,
      priority: 'MEDIUM',
    },
    {
      title: 'Post-event survey + content recap',
      milestone: 'Post-event',
      dueOffsetDays: 7,
      priority: 'HIGH',
    },
    {
      title: 'Financial close + sponsor report',
      milestone: 'Post-event',
      dueOffsetDays: 30,
      priority: 'MEDIUM',
    },
  ],
};

export type PlaybookFigureSpec = NonNullable<DefaultProjectTemplate['figures']>[number];

/**
 * Fail-closed parser for Playbook figure specs (catalog JSON or
 * `ProjectTemplate.figuresJson`). Null / empty array is "nothing declared"
 * and succeeds with no figures; any declared entry that cannot parse fails.
 */
export function parsePlaybookFigures(
  value: unknown
): { ok: true; figures: PlaybookFigureSpec[] } | { ok: false; error: string } {
  if (value == null) return { ok: true, figures: [] };
  if (!Array.isArray(value)) {
    return { ok: false, error: 'Plan figures must be an array' };
  }
  const figures: PlaybookFigureSpec[] = [];
  for (let i = 0; i < value.length; i++) {
    const raw = value[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `Figure ${i + 1}: expected an object` };
    }
    const row = raw as Record<string, unknown>;
    const key = typeof row.key === 'string' ? row.key.trim() : '';
    const label = typeof row.label === 'string' ? row.label.trim() : key;
    if (!key) {
      return { ok: false, error: `Figure ${i + 1}: key is required` };
    }
    const parsed = parseFigureBinding(row.binding);
    if (!parsed.ok) {
      return { ok: false, error: `Figure ${i + 1}: ${parsed.error}` };
    }
    const sectionNumbers = Array.isArray(row.sectionNumbers)
      ? row.sectionNumbers
          .filter((n): n is string => typeof n === 'string')
          .map((n) => n.trim())
          .filter(Boolean)
      : [];
    figures.push({
      key,
      label,
      binding: parsed.binding,
      sectionNumbers,
    });
  }
  return { ok: true, figures };
}

type CuratedPlaybookCatalog = {
  id: string;
  name: string;
  description: string;
  items: unknown;
  sections?: unknown;
  figures?: unknown;
  sourceKey?: string;
  derivedFromAnchorDate?: string;
};

/**
 * Build a curated Playbook from catalog JSON. Throws when declared items,
 * sections, or figures fail to parse — callers must not persist a partial
 * template. Absent sections/figures (null / omitted / empty) are fine.
 */
export function parseCuratedPlaybookCatalog(
  raw: CuratedPlaybookCatalog
): DefaultProjectTemplate {
  const items = parseProjectTemplateItems(raw.items);
  if (!items.ok) {
    throw new Error(`Playbook catalog items are invalid: ${items.error}`);
  }
  const sectionsDeclared =
    raw.sections != null &&
    !(Array.isArray(raw.sections) && raw.sections.length === 0);
  const sections = parsePlanSectionsJson(raw.sections);
  if (sectionsDeclared && !sections.ok) {
    throw new Error(`Playbook catalog sections are invalid: ${sections.error}`);
  }
  const figures = parsePlaybookFigures(raw.figures);
  if (!figures.ok) {
    throw new Error(`Playbook catalog figures are invalid: ${figures.error}`);
  }
  return {
    id: raw.id,
    name: raw.name,
    description: raw.description,
    items: items.items,
    sections: sections.ok ? sections.sections : [],
    figures: figures.figures,
    sourceKey: raw.sourceKey,
    derivedFromAnchorDate: raw.derivedFromAnchorDate,
  };
}

/**
 * Sample plan-of-record Playbook: a fictional organizer plan
 * (`docs/examples/sample-organizer-plan.html`) with sections, live figures,
 * and a master task list. Replaces the ATA 2027 plan, which was a real
 * event's private plan and has left this repository.
 */
export const PLAYBOOK_SAMPLE_PLAN_OF_RECORD: DefaultProjectTemplate =
  parseCuratedPlaybookCatalog(samplePlaybook);

export const DEFAULT_PROJECT_TEMPLATES: readonly DefaultProjectTemplate[] = [
  PLAYBOOK_SINGLE_TRACK_200,
  PLAYBOOK_MULTI_DAY,
];

/** Plan-of-record Playbooks (narrative sections + live-data figures). */
export const PLAN_OF_RECORD_TEMPLATES: readonly DefaultProjectTemplate[] = [
  PLAYBOOK_SAMPLE_PLAN_OF_RECORD,
];

export const ALL_CURATED_PROJECT_TEMPLATES: readonly DefaultProjectTemplate[] = [
  ...DEFAULT_PROJECT_TEMPLATES,
  ...PLAN_OF_RECORD_TEMPLATES,
];

/**
 * Import idempotency key for a curated plan-of-record template, or null when
 * the template is not one. Creating a second project from the same plan of
 * record for one event is refused.
 */
export function curatedPlanSourceKey(templateId: string): string | null {
  return (
    PLAN_OF_RECORD_TEMPLATES.find((tpl) => tpl.id === templateId)?.sourceKey ??
    null
  );
}

const SUPERSEDED_PAIRS_BY_TEMPLATE_ID: ReadonlyMap<
  string,
  readonly PlaybookSupersededPair[]
> = new Map([
  [
    samplePlaybook.id,
    // A JSON import types an empty array as never[]; the generator
    // (scripts/gen-sample-playbook.ts) writes PlaybookSupersededPair rows.
    samplePlaybook.supersededPairs as unknown as PlaybookSupersededPair[],
  ],
]);

/**
 * Earlier task versions a curated plan of record replaced. They are created
 * as `superseded` history rows linked to their successor. Empty for every
 * other template.
 */
export function curatedSupersededPairs(
  templateId: string
): readonly PlaybookSupersededPair[] {
  return SUPERSEDED_PAIRS_BY_TEMPLATE_ID.get(templateId) ?? [];
}
