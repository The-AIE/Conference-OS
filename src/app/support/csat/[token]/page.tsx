/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import CsatCommentForm from './csat-form';

export const dynamic = 'force-dynamic';

interface PageProps {
  params: Promise<{ token: string }>;
}

export default async function CsatCommentPage({ params }: PageProps) {
  const { token } = await params;
  if (!token || token.length < 20) notFound();

  const supportCase = await prisma.supportCase.findFirst({
    where: { csatToken: token },
    select: {
      number: true,
      subject: true,
      csatRespondedAt: true,
      csatScore: true,
      event: { select: { name: true } },
    },
  });
  if (!supportCase) notFound();

  const already =
    supportCase.csatRespondedAt != null || supportCase.csatScore != null;

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-slate-100">
      <main className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900/80 p-6 shadow-xl">
        <p className="text-sm text-slate-400">{supportCase.event.name}</p>
        <h1 className="mt-1 text-2xl font-semibold">Rate your support</h1>
        <p className="mt-2 text-sm text-slate-400">
          Case [CASE-{supportCase.number}] — {supportCase.subject}
        </p>
        {already ? (
          <p className="mt-6 text-emerald-300">
            Thanks — your rating is already recorded.
          </p>
        ) : (
          <CsatCommentForm token={token} />
        )}
      </main>
    </div>
  );
}
