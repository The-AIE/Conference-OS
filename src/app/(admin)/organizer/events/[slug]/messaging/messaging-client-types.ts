/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { TicketRoleKind } from '@/lib/ticket-role';

export interface MessagingTicketType {
  id: string;
  name: string;
  isVendor: boolean;
  isVirtual: boolean;
  roleKind?: TicketRoleKind | string;
  /** Active registration count from server groupBy (#450). */
  activeCount?: number;
}

export interface MessagingSavedSegment {
  id: string;
  name: string;
  recipientCount: number;
  smsEligibleCount: number;
  compileError: string | null;
}

/** Sponsor tier option for #178 filters — contactCount from server groupBy. */
export interface MessagingSponsorTier {
  id: string;
  name: string;
  contactCount: number;
}

/** Aggregate group counts for UI toggles (#178) without full contact tables. */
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
  /** #178: tier filters for sponsor audience. */
  sponsorTiers: MessagingSponsorTier[];
  /** #178: live totals for recipient-group toggles (server aggregates). */
  groupCounts: MessagingAudienceGroupCounts;
  savedSegments: MessagingSavedSegment[];
  broadcasts: MessagingBroadcast[];
  emailEnabled: boolean;
  smsEnabled: boolean;
}
