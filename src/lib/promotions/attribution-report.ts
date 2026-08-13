/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure report-row mapping for the paid-promo ROI report (#441).
 * Kept free of Prisma so unit tests can exercise formatting without a DB.
 */

import { REPORT_EXPORT_LIMIT, type ReportRow } from '@/lib/reports/types';
import { formatCentsUsd } from '@/lib/ticket-price';
import {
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
