/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { isClerkConfigured, requirePageActor } from '@/lib/auth';
import { loadSpeakerProposalEditor } from '@/lib/speaker-proposal-editor';
import { statusLabel } from '../../../submission-list';
import { ProposalEditor } from './proposal-editor';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Edit proposal', robots: { index: false, follow: false } };

export default async function EditProposalPage({ params }: { params: Promise<{ id: string }> }) {
  if (!isClerkConfigured) notFound();
  const actor = await requirePageActor('/speaker');
  const { id } = await params;
  const proposal = await loadSpeakerProposalEditor(actor, id);
  if (!proposal) notFound();

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10 text-gray-900 sm:px-6">
      <Link href="/speaker" className="text-sm font-medium text-[#0055FF] underline underline-offset-2">
        Back to submissions
      </Link>
      <div className="mt-6 flex flex-wrap items-center gap-3 text-sm text-gray-700">
        <p className="[overflow-wrap:anywhere]">{proposal.eventName}</p>
        <span className="rounded-md bg-gray-100 px-2 py-1 font-medium">{statusLabel(proposal.status)}</span>
      </div>
      <h1 className="mt-2 text-3xl font-bold tracking-tight [overflow-wrap:anywhere]">
        {proposal.editor ? 'Edit proposal' : proposal.title}
      </h1>
      {proposal.editor ? (
        <ProposalEditor key={id} editor={proposal.editor} />
      ) : (
        <p className="mt-4"><strong>Read-only</strong> · {proposal.reason}</p>
      )}
    </main>
  );
}
