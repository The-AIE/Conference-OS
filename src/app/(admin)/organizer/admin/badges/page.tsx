/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { requireAuthorized } from '@/lib/authz';
import { prisma } from '@/lib/db';
import { BadgesAdminClient, type BadgeRow } from './badges-admin-client';

export const metadata = {
  title: 'Achievement badges',
  robots: { index: false, follow: false },
};

/** POC (#419): read-only list page gated via authorize() badges:manage. */
export default async function BadgesAdminPage() {
  await requireAuthorized('badges:manage');

  const rows = await prisma.badge.findMany({
    orderBy: [{ isActive: 'desc' }, { key: 'asc' }],
    include: { _count: { select: { awards: true } } },
  });

  const badges: BadgeRow[] = rows.map((row) => ({
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    iconUrl: row.iconUrl,
    criteria:
      row.criteria == null ? null : JSON.stringify(row.criteria, null, 0),
    isActive: row.isActive,
    awardCount: row._count.awards,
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
        <h1 className="mt-1 text-3xl font-bold text-white">
          Achievement badges
        </h1>
        <p className="mt-2 max-w-2xl text-gray-400">
          Auto-awarded when criteria are met after karma awards or on profile
          view. Criteria JSON supports{' '}
          <code className="text-gray-300">{'{"minKarma":100}'}</code> and{' '}
          <code className="text-gray-300">{'{"role":"speaker"}'}</code>.
          Deactivating a badge stops new awards; existing awards stay.
        </p>
      </div>
      <BadgesAdminClient badges={badges} />
    </div>
  );
}
