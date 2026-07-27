/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { format } from 'date-fns';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';

/** Site name from the Organization singleton, falling back to the product. */
async function siteName(): Promise<string> {
  try {
    const org = await prisma.organization.findFirst({ select: { name: true } });
    return org?.name ?? 'ConferenceOS';
  } catch {
    return 'ConferenceOS';
  }
}

export async function generateMetadata(): Promise<Metadata> {
  // The newsroom belongs to the organizer, not to us — an AI Space Jam
  // visitor should not read "notes from the ConferenceOS team".
  const name = await siteName();
  return {
    title: `News & Notes — ${name}`,
    description: `News, event recaps, and practical notes from ${name}.`,
  };
}

export default async function NewsIndexPage() {
  const name = await siteName();
  const posts = await prisma.post
    .findMany({
      where: { status: 'PUBLISHED', publishedAt: { not: null } },
      orderBy: { publishedAt: 'desc' },
      // Keep private drafts and the full rich-text body out of the index query.
      select: {
        id: true,
        slug: true,
        title: true,
        excerpt: true,
        category: true,
        authorName: true,
        publishedAt: true,
      },
    })
    .catch(() => []);

  return (
    <div className="ata-theme min-h-full bg-space-900 text-white">
      <header className="starfield relative overflow-hidden border-b border-white/10">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-nebula-900/30 via-transparent to-space-900" />
        <div className="relative mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-20 lg:px-8">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#66aaff]">
            From the flight deck
          </p>
          <h1 className="mt-3 text-4xl font-bold tracking-tight sm:text-5xl">
            News &amp; Notes
          </h1>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-white/65 sm:text-lg">
            Event updates, recaps, and practical notes from the {name} team.
          </p>
        </div>
      </header>

      <section
        aria-labelledby="news-list-heading"
        className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-16 lg:px-8"
      >
        <h2 id="news-list-heading" className="sr-only">
          Published posts
        </h2>
        {posts.length > 0 ? (
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            {posts.map((post) => (
              <Link
                key={post.id}
                href={`/news/${post.slug}`}
                className="group flex min-h-56 flex-col rounded-xl border border-white/10 bg-space-800 p-6 transition hover:-translate-y-0.5 hover:border-nebula-400/60 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-nebula-300"
              >
                {post.category ? (
                  <span className="font-mono-stat text-[10px] font-bold uppercase tracking-[0.14em] text-rocket-400">
                    {post.category}
                  </span>
                ) : null}
                <h3 className="mt-3 text-xl font-semibold leading-snug text-white transition-colors group-hover:text-nebula-300">
                  {post.title}
                </h3>
                {post.excerpt ? (
                  <p className="mt-3 text-sm leading-relaxed text-white/60">
                    {post.excerpt}
                  </p>
                ) : null}
                <p className="mt-auto border-t border-white/10 pt-4 text-xs text-white/50">
                  <time dateTime={post.publishedAt!.toISOString()}>
                    {format(post.publishedAt!, 'MMM d, yyyy')}
                  </time>
                  {post.authorName ? ` · ${post.authorName}` : null}
                </p>
              </Link>
            ))}
          </div>
        ) : (
          <div
            role="status"
            className="rounded-xl border border-white/10 bg-space-800 px-6 py-12 text-center"
          >
            <h2 className="text-xl font-semibold text-white">
              No published posts yet
            </h2>
            <p className="mt-2 text-sm text-white/60">
              Check back soon for event news and updates.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
