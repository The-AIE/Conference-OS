/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import 'server-only';

import { prisma } from '@/lib/db';
import { paidPromoRoiReportRows } from '@/lib/promotions/attribution-report';
import { computePaidPromoRoiWithClient } from '@/lib/promotions/attribution-server';
import type { ReportRunner } from '../runner-types';

const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const touch =
    filters.touch === 'First touch' ? ('first' as const) : ('last' as const);
  const touchLabel = touch === 'first' ? 'First touch' : 'Last touch';

  const result = await computePaidPromoRoiWithClient(prisma, {
    eventId,
    timezone,
    filters,
    touch,
    includeLivePull: false,
  });

  return paidPromoRoiReportRows(result.rows, touchLabel);
};

export default runner;
