/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createLogger } from "@/lib/logger";
import type { QueueRoutingMatchKind, SupportCasePriority } from '@prisma/client';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';

export const log = createLogger("slug-support-actions");

export type SupportActionResult =
  | { success: true; id?: string; message?: string }
  | { success: false; error: string; code?: string };

export const ROUTING_MATCH_KINDS: readonly QueueRoutingMatchKind[] = [
  'TO_ADDRESS',
  'FROM_DOMAIN',
  'FROM_EMAIL',
  'SUBJECT_KEYWORD',
];

export const PRIORITIES: readonly SupportCasePriority[] = [
  'LOW',
  'NORMAL',
  'HIGH',
  'URGENT',
];

export function isSupportCasePriority(
  value: unknown,
): value is SupportCasePriority {
  return (
    typeof value === 'string' &&
    (PRIORITIES as readonly string[]).includes(value)
  );
}

export function refreshSupport(slug: string, caseId?: string) {
  revalidatePath(`/organizer/events/${slug}/support`);
  revalidatePath(`/organizer/events/${slug}/support/settings`);
  revalidatePath('/organizer/support/sponsors');
  if (caseId) {
    revalidatePath(`/organizer/events/${slug}/support/cases/${caseId}`);
  }
}

export async function resolveEvent(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
}
