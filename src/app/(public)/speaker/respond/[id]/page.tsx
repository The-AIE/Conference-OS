/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { notFound } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { requirePageActor } from '@/lib/auth';
import { loadSpeakerInvitation, respondToSpeakerInvitation } from '@/lib/speaker-response';

export default async function Respond({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const path = `/speaker/respond/${encodeURIComponent(id)}`;
  const actor = await requirePageActor(path);
  const invitation = await loadSpeakerInvitation(id, actor);
  if (!invitation) notFound();
  const { talk, window, available } = invitation;

  async function reply(data: FormData) {
    'use server';
    const responder = await requirePageActor(path);
    await respondToSpeakerInvitation(id, responder, String(data.get('answer')));
    revalidatePath(path);
    revalidatePath('/profile');
    revalidatePath('/speaker');
    revalidatePath(`/organizer/events/${talk.event.slug}/cfp`);
  }

  return (
    <main className="mx-auto max-w-2xl space-y-5 px-6 py-14">
      <p>{talk.event.name} · Speaker invitation</p>
      <h1 className="text-3xl font-semibold">{talk.talkTitle}</h1>
      {talk.status === 'CONFIRMED' ? <p>Your participation is confirmed.</p>
        : talk.status === 'WITHDRAWN' ? <p>Your proposal has been withdrawn.</p>
        : window.state === 'overdue' ? <p>The response deadline has passed. Please contact the organizer.</p>
        : !available || window.state !== 'pending' ? <p>Please contact the organizer about this invitation.</p>
        : <form action={reply} className="space-y-5">
            <p>Please respond by {window.deadline.toUTCString()}.</p>
            <div className="flex gap-3">
              <button className="rounded bg-blue-700 px-5 py-3 text-white" name="answer" value="accept">Accept invitation</button>
              <button className="rounded border px-5 py-3" name="answer" value="decline">Decline invitation</button>
            </div>
          </form>}
    </main>
  );
}
