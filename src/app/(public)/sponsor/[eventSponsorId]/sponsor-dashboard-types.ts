/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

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
};
