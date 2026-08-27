/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireAdminOrDemoEvent } from '@/lib/auth';
import { prisma } from '@/lib/db';
import CrmNav from '../crm-nav';
import { listCrmContactCollisionsAction } from '../actions';
import CollisionReviewList from './collision-review';

interface Props {
  params: Promise<{ slug: string }>;
}

/**
 * #1598 Merge/Collision Resolution screen. Same email, materially different
 * name/company on either side — never auto-merged. Every row here needs one
 * of exactly three explicit human decisions: same person (merge the link),
 * different person (keep separate), or skip for now (defer, recorded).
 */
export default async function CrmCollisionsPage({ params }: Props) {
  const { slug } = await params;
  await requireAdminOrDemoEvent(slug);

  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!event) notFound();

  const result = await listCrmContactCollisionsAction(event.slug);

  return (
    <div className="min-h-screen bg-gray-900 p-6 text-white">
      <div className="mx-auto max-w-5xl">
        <header className="mb-2">
          <h1 className="text-4xl font-bold">{event.name}</h1>
          <p className="text-gray-400">
            Same email, different-looking identity — from the contact-spine
            backfill, live registrations, or a CSV import. Nothing here has
            been merged. Pick same person, different person, or skip for
            each row.
          </p>
        </header>
        <CrmNav slug={event.slug} active="people" />
        <p className="mb-4 text-sm">
          <Link
            href={`/organizer/events/${event.slug}/crm`}
            className="text-blue-400 hover:text-blue-300"
          >
            ← Back to people
          </Link>
        </p>

        {result.success ? (
          <>
            {result.truncated ? (
              <div
                role="alert"
                className="mb-4 rounded-md border border-amber-700 bg-amber-950/50 p-3 text-sm text-amber-200"
              >
                There are more unresolved collisions than this screen can show
                at once. Resolve some of the rows below, then reload — the
                queue is not empty even after these clear.
              </div>
            ) : null}
            <CollisionReviewList slug={event.slug} initialRows={result.rows} />
          </>
        ) : (
          <p role="alert" className="text-sm text-red-400">
            {result.error}
          </p>
        )}
      </div>
    </div>
  );
}
