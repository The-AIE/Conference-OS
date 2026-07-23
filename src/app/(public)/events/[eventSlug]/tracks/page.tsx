/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { ScheduleComingSoon } from '@/components/schedule-coming-soon';
import { Layers, ArrowRight } from 'lucide-react';

interface Props {
  params: Promise<{ eventSlug: string }>;
}

export async function generateMetadata({ params }: Props) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({ where: { slug: eventSlug } });
  return { title: event ? `Tracks — ${event.name}` : 'Tracks' };
}

export default async function TracksIndexPage({ params }: Props) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    include: {
      tracks: {
        orderBy: { name: 'asc' },
        include: {
          sessions: {
            where: { isPublished: true },
            select: { id: true, sessionType: true },
          },
        },
      },
    },
  });

  if (!event) notFound();

  if (!isSchedulePublished(event.scheduleStatus)) {
    return <ScheduleComingSoon eventName={event.name} eventSlug={eventSlug} />;
  }

  const tracks = event.tracks.filter((t) => t.sessions.length > 0);

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="mb-10 flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-xl bg-nebula-500">
            <Layers className="size-5 text-white" />
          </div>
          <div>
            <h1 className="text-3xl font-bold text-gray-900">Tracks</h1>
            <p className="text-sm text-gray-500 mt-1">
              Browse sessions by topic area
            </p>
          </div>
        </div>

        {tracks.length === 0 ? (
          <div className="rounded-lg border border-gray-200 bg-white p-12 text-center">
            <p className="text-gray-500">No tracks have been published yet.</p>
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {tracks.map((track) => {
              const keynotesCount = track.sessions.filter(
                (s) => s.sessionType === 'KEYNOTE'
              ).length;
              const totalCount = track.sessions.length;

              return (
                <Link
                  key={track.id}
                  href={`/events/${eventSlug}/tracks/${track.id}`}
                  className="group flex flex-col gap-3 rounded-xl border border-gray-200 bg-white p-6 shadow-sm transition-all hover:shadow-md hover:-translate-y-0.5"
                >
                  {/* Color accent */}
                  <div
                    className="h-1 w-12 rounded-full"
                    style={{ backgroundColor: track.color ?? '#6366f1' }}
                  />

                  <h2 className="text-lg font-semibold text-gray-900 group-hover:text-nebula-600 transition-colors">
                    {track.name}
                  </h2>

                  {track.description && (
                    <p className="text-sm text-gray-500 line-clamp-2">{track.description}</p>
                  )}

                  <div className="mt-auto flex items-center justify-between pt-2 border-t border-gray-100">
                    <div className="flex items-center gap-3 text-xs text-gray-500">
                      <span>
                        {totalCount} session{totalCount !== 1 ? 's' : ''} total
                      </span>
                      {keynotesCount > 0 && (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-700 font-medium border border-amber-100">
                          {keynotesCount} keynote{keynotesCount !== 1 ? 's' : ''}
                        </span>
                      )}
                    </div>
                    <ArrowRight className="size-4 text-gray-400 group-hover:text-nebula-500 transition-colors" />
                  </div>
                </Link>
              );
            })}
          </div>
        )}

        {/* Back to schedule */}
        <div className="mt-8">
          <Link
            href={`/events/${eventSlug}/schedule`}
            className="text-sm font-medium text-nebula-600 hover:text-nebula-800 hover:underline"
          >
            ← Back to full schedule
          </Link>
        </div>
      </div>
    </div>
  );
}
