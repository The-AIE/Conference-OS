/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { requireRole, getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { RoleStub } from '@/components/role-stub';
import { SuccessChecklistPanel } from '@/components/success-checklist-panel';
import { logError } from '@/lib/logger';
import { buildSpeakerSuccessChecklist } from '@/lib/success-checklists';
import {
  resolvePublicSpeakerShareKitHref,
  type SpeakerShareKitTalk,
  type SpeakerShareKitViewer,
} from '@/lib/speaker-public-share-kit';
import { SpeakerHeadshotUploader } from './headshot-uploader';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Speaker Portal',
  robots: { index: false, follow: false },
};

/** Optional kit lookup failures omit only that talk's link. */
async function resolveTalkShareKitHref(
  viewer: SpeakerShareKitViewer,
  talk: SpeakerShareKitTalk,
): Promise<string | null> {
  try {
    return await resolvePublicSpeakerShareKitHref(viewer, talk);
  } catch (error) {
    logError('Speaker share-kit lookup failed', error, {
      scope: 'speaker-share-kit',
      sessionId: talk.sessionId ?? undefined,
      eventSlug: talk.eventSlug,
    });
    return null;
  }
}

export default async function SpeakerPage() {
  await requireRole('speaker');
  const user = await getCurrentUser();

  const submissions =
    user != null
      ? await prisma.cfpSubmission.findMany({
          where: {
            status: { in: ['CONFIRMED', 'ACCEPTED'] },
            OR: [
              { clerkUserId: user.id },
              ...(user.email
                ? [
                    {
                      email: {
                        equals: user.email,
                        mode: 'insensitive' as const,
                      },
                    },
                  ]
                : []),
            ],
          },
          orderBy: { updatedAt: 'desc' },
          take: 10,
          select: {
            id: true,
            talkTitle: true,
            status: true,
            bio: true,
            photoUrl: true,
            slidesUrl: true,
            avNeeds: true,
            sessionId: true,
            clerkUserId: true,
            email: true,
            firstName: true,
            lastName: true,
            event: { select: { slug: true } },
            session: {
              select: { startTime: true, slidesUrl: true },
            },
          },
        })
      : [];

  const talks = user
    ? await Promise.all(
        submissions.map(async (submission) => ({
          submission,
          publicShareKitHref: await resolveTalkShareKitHref(user, {
            status: submission.status,
            clerkUserId: submission.clerkUserId,
            email: submission.email,
            firstName: submission.firstName,
            lastName: submission.lastName,
            sessionId: submission.sessionId,
            eventSlug: submission.event.slug,
          }),
        })),
      )
    : [];

  return (
    <>
      {talks.length > 0 ? (
        <div className="mx-auto w-full max-w-2xl space-y-10 px-4 pt-10 sm:px-6">
          {talks.map(({ submission, publicShareKitHref }) => {
            const checklist = buildSpeakerSuccessChecklist({
              eventSlug: submission.event.slug,
              publicShareKitHref,
              cfp: {
                status: submission.status,
                bio: submission.bio,
                photoUrl: submission.photoUrl,
                slidesUrl: submission.slidesUrl,
                avNeeds: submission.avNeeds,
                sessionId: submission.sessionId,
              },
              session: submission.session
                ? {
                    startTime: submission.session.startTime,
                    slidesUrl: submission.session.slidesUrl,
                  }
                : null,
            });
            return (
              <section key={submission.id} className="space-y-4">
                <h2 className="text-lg font-semibold text-gray-900">
                  {submission.talkTitle}
                </h2>
                <SuccessChecklistPanel
                  checklist={checklist}
                  headingId={`speaker-checklist-${submission.id}`}
                />
                <SpeakerHeadshotUploader
                  submissionId={submission.id}
                  talkTitle={submission.talkTitle}
                  photoUrl={submission.photoUrl}
                />
              </section>
            );
          })}
        </div>
      ) : null}
      <RoleStub
        role="Speaker"
        title="Welcome, speaker"
        description="Your speaker dashboard is under construction. Soon you'll manage your talks, travel, and session logistics here. When a confirmed talk is on a released public schedule, the readiness checklist includes a link to your I'm speaking share kit."
        comingSoon={[
          'Your accepted sessions and schedule slots',
          'Slide and recording uploads',
          'Speaker communications and reminders',
          'Bio and headshot management',
        ]}
      />
    </>
  );
}
