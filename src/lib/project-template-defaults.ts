/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
import ata2027Playbook from './ata-2027-playbook.json';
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

function loadAta2027Playbook(): DefaultProjectTemplate {
  const items = parseProjectTemplateItems(ata2027Playbook.items);
  const sections = parsePlanSectionsJson(ata2027Playbook.sections);
  const figures: DefaultProjectTemplate['figures'] = [];
  if (Array.isArray(ata2027Playbook.figures)) {
    for (const spec of ata2027Playbook.figures) {
      const parsed = parseFigureBinding(spec.binding);
      if (!parsed.ok) continue;
      figures.push({
        key: spec.key,
        label: spec.label,
        binding: parsed.binding,
        sectionNumbers: spec.sectionNumbers,
      });
    }
  }
  return {
    id: ata2027Playbook.id,
    name: ata2027Playbook.name,
    description: ata2027Playbook.description,
    items: items.ok ? items.items : [],
    sections: sections.ok ? sections.sections : [],
    figures,
    sourceKey: ata2027Playbook.sourceKey,
    derivedFromAnchorDate: ata2027Playbook.derivedFromAnchorDate,
  };
}

/** First live Playbook (#1363): ATA 2027 organizer plan, T-offsets from 18 April 2027. */
export const PLAYBOOK_ATA_2027: DefaultProjectTemplate = loadAta2027Playbook();

export const DEFAULT_PROJECT_TEMPLATES: readonly DefaultProjectTemplate[] = [
  PLAYBOOK_SINGLE_TRACK_200,
  PLAYBOOK_MULTI_DAY,
];

/** Plan-of-record Playbooks (narrative sections + live-data figures). */
export const PLAN_OF_RECORD_TEMPLATES: readonly DefaultProjectTemplate[] = [
  PLAYBOOK_ATA_2027,
];

export const ALL_CURATED_PROJECT_TEMPLATES: readonly DefaultProjectTemplate[] = [
  ...DEFAULT_PROJECT_TEMPLATES,
  ...PLAN_OF_RECORD_TEMPLATES,
];
