/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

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
