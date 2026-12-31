/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { CompPassPartnerStatus } from '@/lib/sponsor-comp-passes';

export type CompUsageView = {
  allotment: number;
  claimed: number;
  open: number;
  remaining: number;
  summaryLabel: string;
  tierTicketsIncluded: number;
  overrideAllotment?: number | null;
};

export type TicketTypeOption = {
  id: string;
  name: string;
  isComped: boolean;
  remaining?: number;
};

export type DashboardBooth = {
  id: string;
  boothNumber: string;
  sizeLabel: string;
  status: string;
  heldUntil: Date | null;
};

export type PickableBooth = DashboardBooth & {
  price: number | null;
  isFree: boolean;
};

export type PassAssignment = {
  version: number;
  recipient: string | null;
  delivery: 'open' | 'unconfirmed' | 'sent';
  expired: boolean;
};

export type DashboardPassesPanel = {
  issued: number;
  claimed: number;
  checkedIn: number;
  cancelled: number;
  unclaimed: number;
  revoked: number;
  unknown: number;
  summaryLabel: string;
  rows: Array<{
    id: string;
    ticketTypeName: string | null;
    partnerStatus: CompPassPartnerStatus;
    attendeeName: string | null;
    checkInAt: string | null;
    checkInLabel: string | null;
    canRevoke: boolean;
    assignment?: PassAssignment;
  }>;
};

/** Run a portal action, surfacing its error or refreshing on success. */
export type RunPortalAction = (fn: () => Promise<{ success: boolean; error?: string }>) => void;
