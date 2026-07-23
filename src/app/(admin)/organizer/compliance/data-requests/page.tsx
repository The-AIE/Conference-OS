/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import {
  DataRequestsClient,
  type DataSubjectRequestRow,
} from './data-requests-client';

export default async function DataSubjectRequestsPage() {
  await requireAdmin();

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
