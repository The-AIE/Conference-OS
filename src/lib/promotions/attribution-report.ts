/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Map paid-promotion ROI report rows without Prisma so formatting remains independently testable. */

import { REPORT_EXPORT_LIMIT, type ReportRow } from '@/lib/reports/types';
import {
  formatCentsUsd,
  formatRoas,
  type ChannelRoiRow,
} from './attribution';

export function paidPromoRoiReportRows(
  rows: ChannelRoiRow[],
  touchLabel: string,
): { rows: ReportRow[]; truncated: boolean } {
  const sliced = rows.slice(0, REPORT_EXPORT_LIMIT);
  return {
    truncated: rows.length > REPORT_EXPORT_LIMIT,
    rows: sliced.map((row) => ({
      __rowId: `${touchLabel}:${row.key}`,
      __spendCents: row.spendCents,
      __revenueCents: row.revenueCents,
      touch: touchLabel,
      channel: row.channel,
      source: row.source,
      medium: row.medium,
      campaign: row.campaign,
      spend: row.hasSpend ? formatCentsUsd(row.spendCents) : '—',
      impressions: row.impressions,
      clicks: row.clicks,
      registrations: row.registrations,
      costPerRegistration: row.hasSpend
        ? formatCentsUsd(row.costPerRegistrationCents)
        : '—',
      revenue: formatCentsUsd(row.revenueCents),
      roas: row.hasSpend ? formatRoas(row.roas) : '—',
      spendStatus: row.hasSpend ? 'synced' : 'missing',
    })),
  };
}
