/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { httpUrlOrEmptySchema } from '@/lib/url-validation';

const name = z.string().trim().min(1).max(180).regex(/^[^\p{Cc}]+$/u);
const organizer = z.object({
  name,
  email: z.string().trim().max(254).email().toLowerCase(),
}).strict();

export const applicationSchema = z.object({
  retryKey: z.string().uuid(),
  groupName: name,
  website: httpUrlOrEmptySchema('Website').optional(),
  description: z.string().trim().max(2000).refine(s => !s.includes('\0')).optional(),
  organizers: z.array(organizer).min(1).max(20).refine(
    rows => new Set(rows.map(row => row.email)).size === rows.length,
    'Enter each organizer only once.'
  ),
}).strict();

export class ApplicationClosedError extends Error {
  constructor() {
    super('Applications are closed for this event.');
    this.name = 'ApplicationClosedError';
  }
}

type Application = z.infer<typeof applicationSchema>;
type Receipt = (email: string, applicationId: string, eventName: string) => Promise<unknown>;

function eventAcceptsApplications(
  event: { slug: string; status: string; visibility: string | null; demoMode: boolean | null },
  slug: string
) {
  return event.slug === slug
    && event.status === 'PUBLISHED'
    && event.visibility !== 'PRIVATE'
    && event.demoMode !== true;
}

// One database winner per event and retry key. Never read applicant data back
// to the caller, even when a replay supplies a different list of organizers.
export async function recordApplication(
  db: Pick<PrismaClient, '$transaction'>,
  event: { id: string; slug: string },
  input: Application,
  receipt: Receipt
) {
  const { retryKey, groupName, website, description, organizers } = input;
  const eventId = event.id;

  const result = await db.$transaction(async tx => {
    // Concurrent applicants may share this lock. A concurrent event edit waits
    // until this transaction commits, then the re-check sees the new row.
    await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${eventId} FOR SHARE`;
    const current = await tx.event.findUnique({
      where: { id: eventId },
      select: { name: true, slug: true, status: true, visibility: true, demoMode: true },
    });
    if (!current || !eventAcceptsApplications(current, event.slug)) {
      throw new ApplicationClosedError();
    }
    const [inserted] = await tx.communityPartnerApplication.createManyAndReturn({
      select: { id: true },
      data: [{ id: randomUUID(), eventId, retryKey, groupName, website: website || null, description: description || null }],
      skipDuplicates: true,
    });
    if (!inserted) {
      const existing = await tx.communityPartnerApplication.findUniqueOrThrow({
        where: { eventId_retryKey: { eventId, retryKey } },
        select: { id: true },
      });
      return { id: existing.id, created: false as const };
    }
    await tx.communityPartnerOrganizer.createMany({
      data: organizers.map(({ name, email }) => ({ name, email, applicationId: inserted.id })),
    });
    return { id: inserted.id, created: true as const, eventName: current.name };
  });
  if (result.created) {
    try {
      await receipt(organizers[0].email, result.id, result.eventName);
    } catch {
      // The application is committed. A failed receipt must not prompt another submission.
    }
  }
  return result.id;
}
