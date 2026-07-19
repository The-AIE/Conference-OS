/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import { BookOpen, ArrowRight } from 'lucide-react';
import { HELP_GUIDES } from '@/lib/help-content';

export const metadata = {
  title: 'Help — ConferenceOS',
  description: 'Version-matched guides for ConferenceOS users and operators.',
};

export default function HelpPage() {
  return (
    <main className="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:px-8">
      <div className="mb-10 flex items-start gap-4">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary">
          <BookOpen className="size-5 text-primary-foreground" aria-hidden="true" />
        </div>
        <div>
          <h1 className="font-heading text-3xl font-bold tracking-tight text-foreground">ConferenceOS help</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
            These guides ship with this version of ConferenceOS. Choose the guide that matches what you are doing.
          </p>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {HELP_GUIDES.map((guide) => (
          <Link
            key={guide.slug}
            href={`/help/${guide.slug}`}
            className="group flex min-h-36 flex-col rounded-xl border bg-card p-5 shadow-sm transition hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{guide.audience}</p>
            <h2 className="mt-2 text-lg font-semibold text-foreground">{guide.title}</h2>
            <p className="mt-2 flex-1 text-sm leading-6 text-muted-foreground">{guide.summary}</p>
            <span className="mt-4 flex items-center gap-1 text-sm font-medium text-primary">
              Read guide <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
            </span>
          </Link>
        ))}
      </div>
    </main>
  );
}
