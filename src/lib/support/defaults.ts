/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { SupportCasePriorityName } from '@/lib/support/workflow-config';

/**
 * Define the stable default support queues created for each event; these contain SupportCase
 * records, never ticket records.
 */

export type DefaultSupportQueueDef = {
  /** Stable slug within the event. */
  slug: string;
  name: string;
  /** True only for the fallback General queue. */
  isDefault: boolean;
  sortOrder: number;
  /** Suggested first-response SLA (minutes); null = unset. */
  slaMinutes: number | null;
  /**
   * Use the queue default only for a case's initial priority, falling back to NORMAL when absent;
   * later organizer changes to the case remain authoritative.
   */
  defaultPriority?: SupportCasePriorityName;
};

/**
 * Default queues: Sponsors, Tickets, Partners, General, Speakers.
 * "Tickets" is the human label for registration/ticket-purchase support —
 * the case model remains SupportCase, not Ticket.
 */
export const DEFAULT_SUPPORT_QUEUES: readonly DefaultSupportQueueDef[] = [
  {
    slug: 'sponsors',
    name: 'Sponsors',
    isDefault: false,
    sortOrder: 10,
    slaMinutes: 240,
    // Start inbound cases routed to the Sponsors queue at HIGH priority.
    defaultPriority: 'HIGH',
  },
  {
    slug: 'tickets',
    name: 'Tickets',
    isDefault: false,
    sortOrder: 20,
    slaMinutes: 120,
  },
  {
    slug: 'partners',
    name: 'Partners',
    isDefault: false,
    sortOrder: 30,
    slaMinutes: 240,
  },
  {
    slug: 'general',
    name: 'General',
    isDefault: true,
    sortOrder: 40,
    slaMinutes: 480,
  },
  {
    slug: 'speakers',
    name: 'Speakers',
    isDefault: false,
    sortOrder: 50,
    slaMinutes: 240,
  },
] as const;

export const DEFAULT_SUPPORT_QUEUE_SLUG = 'general';

/** Use a stable per-event slug for the Sponsors queue. */
export const SPONSORS_QUEUE_SLUG = 'sponsors';
