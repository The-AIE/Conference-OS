/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

import { prisma } from '@/lib/db';

export type PastTalkExample = {
  id: string;
  title: string;
  abstractSnippet: string;
  format: string;
  level: string;
  eventName: string;
  speakerName: string;
};

const ABSTRACT_SNIPPET_LEN = 180;
const DEFAULT_LIMIT = 5;

function snippet(abstract: string, max = ABSTRACT_SNIPPET_LEN): string {
  const cleaned = abstract.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= max) return cleaned;
  const cut = cleaned.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

/**
 * Load inspiration examples for the public CFP form (#24).
 * Prefers ACCEPTED/CONFIRMED submissions for other events (or this one),
 * newest first, de-duplicated by talk title.
 */
export async function loadPastTalkExamples(options: {
  eventId: string;
  limit?: number;
}): Promise<PastTalkExample[]> {
  const limit = options.limit ?? DEFAULT_LIMIT;

  const rows = await prisma.cfpSubmission.findMany({
    where: {
      status: { in: ['ACCEPTED', 'CONFIRMED'] },
      talkAbstract: { not: '' },
    },
    select: {
      id: true,
      talkTitle: true,
      talkAbstract: true,
      talkFormat: true,
      talkLevel: true,
      firstName: true,
      lastName: true,
      eventId: true,
      event: { select: { name: true } },
      createdAt: true,
    },
    orderBy: { createdAt: 'desc' },
    take: limit * 4,
  });

  // Prefer other events first so current open CFP isn't spoiling peers,
  // then fill from this event if needed.
  const preferred = [
    ...rows.filter((r) => r.eventId !== options.eventId),
    ...rows.filter((r) => r.eventId === options.eventId),
  ];

  const seenTitles = new Set<string>();
  const examples: PastTalkExample[] = [];

  for (const row of preferred) {
    const titleKey = row.talkTitle.trim().toLowerCase();
    if (!titleKey || seenTitles.has(titleKey)) continue;
    seenTitles.add(titleKey);
    examples.push({
      id: row.id,
      title: row.talkTitle,
      abstractSnippet: snippet(row.talkAbstract),
      format: row.talkFormat,
      level: row.talkLevel,
      eventName: row.event.name,
      speakerName: `${row.firstName} ${row.lastName}`.trim(),
    });
    if (examples.length >= limit) break;
  }

  return examples;
}
