/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { TicketRoleKind } from '@/lib/ticket-role';

export interface MessagingTicketType {
  id: string;
  name: string;
  isVendor: boolean;
  isVirtual: boolean;
  roleKind?: TicketRoleKind | string;
  /** Carry the active registration count computed by the server's grouped query. */
  activeCount?: number;
}

export interface MessagingSavedSegment {
  id: string;
  name: string;
  recipientCount: number;
  smsEligibleCount: number;
  compileError: string | null;
}

/** Provide sponsor-tier filters with contact counts from the server aggregate. */
export interface MessagingSponsorTier {
  id: string;
  name: string;
  contactCount: number;
}

/** Pass aggregate group counts for audience toggles instead of full contact tables. */
export interface MessagingAudienceGroupCounts {
  attendees: number;
  sponsors: number;
  volunteers: number;
}

export interface MessagingBroadcast {
  id: string;
  channel: string;
  subject: string | null;
  audienceLabel: string;
  recipientCount: number;
  emailSent: number;
  smsSent: number;
  failedCount: number;
  status: string;
  createdBy: string;
  sentAt: string | null;
  createdAt: string;
}

export interface MessagingClientProps {
  event: { id: string; name: string; slug: string };
  ticketTypes: MessagingTicketType[];
  /** Provide tier choices for narrowing sponsor audiences. */
  sponsorTiers: MessagingSponsorTier[];
  /** Use live server aggregates for recipient-group totals. */
  groupCounts: MessagingAudienceGroupCounts;
  savedSegments: MessagingSavedSegment[];
  broadcasts: MessagingBroadcast[];
  emailEnabled: boolean;
  smsEnabled: boolean;
}
