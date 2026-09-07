/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { revalidateTag } from 'next/cache';
import { createLogger } from '@/lib/logger';

const log = createLogger('public-ticket-remaining-cache');

export const PUBLIC_TICKET_REMAINING_CACHE_TAG =
  'public-ticket-remaining-counts';

/**
 * Expire every cached public inventory projection after a committed write.
 *
 * Some inventory writers also run from local import/rehearsal tooling, where
 * Next has no request cache store. The 60-second TTL remains the hard ceiling
 * there, and a missing cache context must never roll back a committed seat.
 */
export function invalidatePublicTicketRemainingCounts(): void {
  try {
    revalidateTag(PUBLIC_TICKET_REMAINING_CACHE_TAG, { expire: 0 });
  } catch {
    log.warn(
      '[ticket-remaining] cache invalidation unavailable outside a Next server context; 60-second TTL remains active.',
    );
  }
}
