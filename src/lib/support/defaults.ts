/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { SupportCasePriorityName } from '@/lib/support/workflow-config';

/**
 * Default support-desk queues seeded per event (#877).
 * Naming: these feed SupportCase (never "ticket").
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
   * #1601 owner decision: initial SupportCase.priority for new cases landing
   * in this queue. Undefined = no queue-level default (falls back to NORMAL
   * at read time, see getNewCasePriorityForQueue in queues.ts). Mutable per
   * case afterward — this only seeds the INITIAL value.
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
    // #1601 owner decision: all inbound Sponsors-queue cases start HIGH.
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

/** Stable slug for the per-event Sponsors queue (#1601 / #1745). */
export const SPONSORS_QUEUE_SLUG = 'sponsors';
