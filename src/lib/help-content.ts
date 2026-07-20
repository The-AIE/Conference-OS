/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

import { readFile } from 'node:fs/promises';
import path from 'node:path';

export interface HelpGuideMetadata {
  slug: string;
  title: string;
  audience: string;
  summary: string;
  file: string;
}

export interface HelpGuide extends HelpGuideMetadata {
  content: string;
}

export const HELP_GUIDES = [
  {
    slug: 'organizer',
    title: 'Organizer guide',
    audience: 'Event organizers',
    summary: 'Create an event, publish its schedule, manage registrations, and operate event day.',
    file: 'organizer.md',
  },
  {
    slug: 'attendee',
    title: 'Attendee guide',
    audience: 'Attendees',
    summary: 'Register, read event information, use the published schedule, and check in.',
    file: 'attendee.md',
  },
  {
    slug: 'speaker',
    title: 'Speaker guide',
    audience: 'Speakers and CFP submitters',
    summary: 'Submit a proposal and understand the current speaker workflow.',
    file: 'speaker.md',
  },
  {
    slug: 'sponsor',
    title: 'Sponsor guide',
    audience: 'Sponsors',
    summary: 'Review public sponsor information and use an organizer-provisioned sponsor portal.',
    file: 'sponsor.md',
  },
  {
    slug: 'reviewer',
    title: 'Reviewer guide',
    audience: 'CFP reviewers',
    summary: 'Use the current reviewer entry point and score proposals without overstating the portal.',
    file: 'reviewer.md',
  },
  {
    slug: 'promoter',
    title: 'Promoter guide',
    audience: 'Event promoters',
    summary: 'Use the current promoter entry point and handle shared event reports safely.',
    file: 'promoter.md',
  },
  {
    slug: 'self-hosting',
    title: 'Self-hosting guide',
    audience: 'Deployment operators',
    summary: 'Configure a safe installation and understand the current database and integration gates.',
    file: 'self-hosting.md',
  },
  {
    slug: 'using-agents',
    title: 'Using AI agents',
    audience: 'Event operators',
    summary: 'Connect a read-only, event-scoped agent without overstating its permissions.',
    file: 'using-agents.md',
  },
] as const satisfies readonly HelpGuideMetadata[];

export type HelpGuideSlug = (typeof HELP_GUIDES)[number]['slug'];

export function getHelpGuideMetadata(slug: string): HelpGuideMetadata | null {
  return HELP_GUIDES.find((guide) => guide.slug === slug) ?? null;
}

export async function readHelpGuide(slug: string): Promise<HelpGuide | null> {
  const guide = getHelpGuideMetadata(slug);
  if (!guide) return null;

  const content = await readFile(path.join(process.cwd(), 'docs', 'user', guide.file), 'utf8');
  return { ...guide, content };
}
