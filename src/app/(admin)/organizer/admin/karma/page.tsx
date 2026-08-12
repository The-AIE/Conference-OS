/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireAdmin } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { KarmaAdminClient, type KarmaActivityRow } from './karma-admin-client';

export const metadata = {
  title: 'Karma activities',
  robots: { index: false, follow: false },
};

export default async function KarmaAdminPage() {
  await requireAdmin();

  const rows = await prisma.karmaActivity.findMany({
    orderBy: [{ sortOrder: 'asc' }, { isActive: 'desc' }, { key: 'asc' }],
  });

  const activities: KarmaActivityRow[] = rows.map((row) => ({
    id: row.id,
    key: row.key,
    label: row.label,
    points: row.points,
    description: row.description,
    isActive: row.isActive,
    isOneTime: row.isOneTime,
    fulfillment: row.fulfillment,
    category: row.category,
    targetUrl: row.targetUrl,
    sortOrder: row.sortOrder,
    updatedAt: row.updatedAt.toISOString(),
  }));

  return (
    <div>
      <div className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-blue-400">
          <Link
            href="/organizer/admin"
            className="hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            Site administration
          </Link>
          {' · '}
          Gamification
        </p>
        <h1 className="mt-1 text-3xl font-bold text-white">Karma activities</h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Catalog of point-earning actions. Editing points affects future awards
          only — ledger rows keep the snapshot at award time. One-time is marked
          beneath each row&apos;s key (#1066) — community signup actions use
          fulfillment CLICK_OUT / IN_APP. Inactive or unconfigured rows do not
          appear on the post-registration step.
        </p>
      </div>
      <KarmaAdminClient activities={activities} />
    </div>
  );
}
