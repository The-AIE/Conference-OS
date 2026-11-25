/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { requireSiteAdmin } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import {
  DataRequestsClient,
  type DataSubjectRequestRow,
} from './data-requests-client';

export default async function DataSubjectRequestsPage() {
  await requireSiteAdmin();

  const rows = await prisma.dataSubjectRequest.findMany({
    orderBy: { requestedAt: 'desc' },
    take: 200,
  });

  const requests: DataSubjectRequestRow[] = rows.map((row) => ({
    id: row.id,
    type: row.type,
    subjectEmail: row.subjectEmail,
    status: row.status,
    requestedByClerkId: row.requestedByClerkId,
    notes: row.notes,
    requestedAt: row.requestedAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  }));

  return <DataRequestsClient requests={requests} />;
}
