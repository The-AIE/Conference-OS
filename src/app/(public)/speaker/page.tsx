/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { requireRole, getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { RoleStub } from '@/components/role-stub';
import { SuccessChecklistPanel } from '@/components/success-checklist-panel';
import { buildSpeakerSuccessChecklist } from '@/lib/success-checklists';
import { SpeakerHeadshotUploader } from './headshot-uploader';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Speaker Portal',
  robots: { index: false, follow: false },
};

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
            event: { select: { slug: true } },
            session: {
              select: { startTime: true, slidesUrl: true },
            },
          },
        })
      : [];

  // Prefer first CONFIRMED; else most recently updated ACCEPTED.
  const cfp =
    submissions.find((s) => s.status === 'CONFIRMED') ?? submissions[0] ?? null;

  const checklist = cfp
    ? buildSpeakerSuccessChecklist({
        eventSlug: cfp.event.slug,
        cfp: {
          status: cfp.status,
          bio: cfp.bio,
          photoUrl: cfp.photoUrl,
          slidesUrl: cfp.slidesUrl,
          avNeeds: cfp.avNeeds,
          sessionId: cfp.sessionId,
        },
        session: cfp.session
          ? {
              startTime: cfp.session.startTime,
              slidesUrl: cfp.session.slidesUrl,
            }
          : null,
      })
    : null;

  return (
    <>
      {checklist ? (
        <div className="mx-auto w-full max-w-2xl px-4 pt-10 sm:px-6">
          <SuccessChecklistPanel checklist={checklist} />
        </div>
      ) : null}
      {submissions.length > 0 ? (
        <div className="mx-auto w-full max-w-2xl px-4 pt-6 sm:px-6">
          <ul className="space-y-8">
            {submissions.map((submission) => (
              <li key={submission.id}>
                <SpeakerHeadshotUploader
                  submissionId={submission.id}
                  talkTitle={submission.talkTitle}
                  photoUrl={submission.photoUrl}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <RoleStub
        role="Speaker"
        title="Welcome, speaker"
        description="Your speaker dashboard is under construction. Soon you'll manage your talks, travel, and session logistics here. When your session is published, open your public profile and use the I'm speaking kit for social cards and copy."
        comingSoon={[
          'Your accepted sessions and schedule slots',
          'Slide and recording uploads',
          'Speaker communications and reminders',
          'Bio and headshot management',
          "Direct link to your I'm speaking share kit",
        ]}
      />
    </>
  );
}
