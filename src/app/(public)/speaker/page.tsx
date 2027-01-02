/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from 'next/link';
import { requirePageActor } from '@/lib/auth';
import { SuccessChecklistPanel } from '@/components/success-checklist-panel';
import { logError } from '@/lib/logger';
import { loadSpeakerPortalTalks } from '@/lib/speaker-portal';
import { loadSpeakerSessionEditLinks } from '@/lib/speaker-session-edit';
import { loadSpeakerSubmissions } from '@/lib/speaker-submissions';
import { SubmissionList, statusLabel } from './submission-list';
import { SpeakerHeadshotUploader } from './headshot-uploader';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Speaker Portal',
  robots: { index: false, follow: false },
};

function invitationCopy(
  status: string,
  invitation: { state: string; deadline?: Date },
): string | null {
  if (status === 'CONFIRMED') return 'Your participation is confirmed.';
  if (invitation.state === 'pending' && invitation.deadline) {
    return `Please respond by ${invitation.deadline.toUTCString()}.`;
  }
  if (invitation.state === 'overdue') {
    return invitation.deadline
      ? `The response deadline of ${invitation.deadline.toUTCString()} has passed. Please contact the organizer.`
      : 'The response deadline has passed. Please contact the organizer.';
  }
  if (status === 'ACCEPTED') {
    return 'Please contact the organizer about this invitation.';
  }
  return null;
}

export default async function SpeakerPage() {
  const actor = await requirePageActor('/speaker');
  const [talks, submissions, sessionEdits] = await Promise.all([
    loadSpeakerPortalTalks(actor),
    loadSpeakerSubmissions(actor).catch(error => {
      logError('Speaker portal submission list unavailable', error);
      return null;
    }),
    loadSpeakerSessionEditLinks(actor).catch(error => {
      logError('Speaker portal session edit list unavailable', error);
      return [];
    }),
  ]);
  const sessionEditById = new Map(sessionEdits.map(link => [link.id, link]));
  const coPresenterEdits = sessionEdits.filter(link => !link.ownedTalk);

  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-10 sm:px-6">
      <p className="text-xs font-semibold uppercase tracking-widest text-[#0055FF]">
        Speaker portal
      </p>
      <h1 className="mt-2 text-3xl font-bold tracking-tight text-gray-900">
        Your submissions
      </h1>
      <p className="mt-3 text-gray-600">
        Opening this page does not claim a submission.{' '}
        {talks.length > 0 && (
          <a href="#your-talks" className="font-medium text-[#0055FF] underline underline-offset-2">
            Go to invitations and checklists
          </a>
        )}
      </p>
      {!submissions && (
        <p role="status" className="mt-6 text-sm text-gray-700">
          Could not load your submissions. Reload the page to try again.
        </p>
      )}
      {submissions?.partial && (
        <p role="status" className="mt-6 text-sm text-gray-700">
          Could not check for unclaimed submissions. Only proposals and talks linked to your
          account are shown. Reload the page to try again.
        </p>
      )}
      {submissions && (!submissions.partial || submissions.rows.length > 0) && (
        <SubmissionList submissions={submissions.rows} />
      )}
      <h2 id="your-talks" className="mt-10 scroll-mt-24 text-2xl font-bold tracking-tight text-gray-900">
        Your talks
      </h2>
      {talks.length > 0 && (
        <p className="mt-2 text-gray-600">
          Check your response deadlines and prepare each talk. Public share kits
          appear once a confirmed talk is on a released public schedule.
        </p>
      )}
      {talks.length === 0 ? (
        <p className="mt-8 text-sm text-gray-600">
          {submissions?.partial
            ? 'No accepted or confirmed talks are linked to this account.'
            : 'No accepted or confirmed talks are available for this account.'}
        </p>
      ) : (
        <ul className="mt-8 space-y-10">
          {talks.map((talk) => {
            const deadline = invitationCopy(talk.status, talk.invitation);
            return (
              <li
                key={talk.id}
                className="space-y-5 rounded-xl border border-gray-200 bg-white p-5"
              >
                <div>
                  <p className="text-sm font-medium text-gray-600">
                    {talk.event.name}
                  </p>
                  <h3 className="mt-1 text-xl font-semibold text-gray-900 [overflow-wrap:anywhere]">
                    {talk.talkTitle}
                  </h3>
                  <p className="mt-2 text-sm text-gray-700">
                    Status: {statusLabel(talk.status)}
                  </p>
                  {deadline ? (
                    <p className="mt-1 text-sm text-gray-700">{deadline}</p>
                  ) : null}
                  {sessionEditById.get(talk.id)?.canEdit ? (
                    <p className="mt-2">
                      <Link
                        href={`/speaker/sessions/${encodeURIComponent(talk.id)}/edit`}
                        className="text-sm font-medium text-[#0055FF] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0055FF] focus-visible:ring-offset-2"
                      >
                        Edit session<span className="sr-only"> for {talk.talkTitle}</span>
                      </Link>
                    </p>
                  ) : null}
                  {talk.canRespond ? (
                    <p className="mt-2">
                      <Link
                        href={talk.responsePath}
                        className="text-sm font-medium text-[#0055FF] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0055FF] focus-visible:ring-offset-2"
                      >
                        Review invitation
                      </Link>
                    </p>
                  ) : talk.responseBlockedReason === 'demo' ? (
                    <p className="mt-2 text-sm text-gray-700">
                      Demo events do not accept invitation responses.
                    </p>
                  ) : talk.responseBlockedReason === 'unverified-email' ? (
                    <p className="mt-2 text-sm text-gray-700">
                      Verify the invited email on this account to respond to
                      this invitation.
                    </p>
                  ) : talk.responseBlockedReason === 'organizer' ? (
                    <p className="mt-2 text-sm text-gray-700">
                      Please contact the organizer about this invitation.
                    </p>
                  ) : null}
                </div>
                <SuccessChecklistPanel
                  checklist={talk.checklist}
                  headingId={`speaker-checklist-${talk.id}`}
                />
                <SpeakerHeadshotUploader
                  submissionId={talk.id}
                  talkTitle={talk.talkTitle}
                  photoUrl={talk.photoUrl}
                />
              </li>
            );
          })}
        </ul>
      )}
      {coPresenterEdits.length > 0 && (
        <>
          <h2 className="mt-10 text-2xl font-bold tracking-tight text-gray-900">
            Sessions you co-present
          </h2>
          <ul className="mt-6 space-y-4">
            {coPresenterEdits.map(link => (
              <li key={link.id} className="rounded-xl border border-gray-200 bg-white p-5">
                <p className="text-sm font-medium text-gray-600">{link.eventName}</p>
                <h3 className="mt-1 text-lg font-semibold text-gray-900 [overflow-wrap:anywhere]">
                  {link.talkTitle}
                </h3>
                <p className="mt-2 text-sm text-gray-700">Status: {statusLabel(link.status)}</p>
                {link.canEdit ? (
                  <p className="mt-2">
                    <Link
                      href={`/speaker/sessions/${encodeURIComponent(link.id)}/edit`}
                      className="text-sm font-medium text-[#0055FF] hover:underline"
                    >
                      Edit session<span className="sr-only"> for {link.talkTitle}</span>
                    </Link>
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
