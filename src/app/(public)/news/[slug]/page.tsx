/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { cache } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { format } from 'date-fns';
import sanitizeHtml from 'sanitize-html';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';

interface NewsPostPageProps {
  params: Promise<{ slug: string }>;
}

const loadPublishedPost = cache((slug: string) =>
  prisma.post.findFirst({
    where: {
      slug,
      status: 'PUBLISHED',
      publishedAt: { not: null },
    },
    select: {
      title: true,
      excerpt: true,
      body: true,
      category: true,
      authorName: true,
      publishedAt: true,
    },
  }),
);

export async function generateMetadata({
  params,
}: NewsPostPageProps): Promise<Metadata> {
  const { slug } = await params;
  const post = await loadPublishedPost(slug);

  if (!post) {
    return { title: 'News post not found — ConferenceOS' };
  }

  return {
    title: `${post.title} — ConferenceOS`,
    description: post.excerpt || undefined,
  };
}

export default async function NewsPostPage({ params }: NewsPostPageProps) {
  const { slug } = await params;
  const post = await loadPublishedPost(slug);
  if (!post) notFound();

  // Post bodies are sanitized when saved. Re-sanitize at the public boundary
  // as defense in depth for legacy/imported rows.
  const safeBody = sanitizeHtml(post.body, {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, 'img'],
    allowedAttributes: {
      a: ['href', 'name'],
      img: ['src', 'alt', 'title', 'width', 'height', 'loading'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
  });

  return (
    <div className="ata-theme min-h-full bg-space-900 text-white">
      <article className="mx-auto max-w-[72ch] px-4 py-12 sm:px-6 sm:py-16 lg:py-20">
        <Link
          href="/news"
          className="text-sm font-medium text-[#66aaff] hover:text-white"
        >
          ← All news
        </Link>
        <header className="mt-8 border-b border-white/10 pb-8">
          {post.category ? (
            <p className="font-mono-stat text-[10px] font-bold uppercase tracking-[0.14em] text-rocket-400">
              {post.category}
            </p>
          ) : null}
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-white sm:text-5xl">
            {post.title}
          </h1>
          {post.excerpt ? (
            <p className="mt-4 text-lg leading-relaxed text-white/65">
              {post.excerpt}
            </p>
          ) : null}
          <p className="mt-5 text-sm text-white/50">
            <time dateTime={post.publishedAt!.toISOString()}>
              {format(post.publishedAt!, 'MMMM d, yyyy')}
            </time>
            {post.authorName ? ` · ${post.authorName}` : null}
          </p>
        </header>

        <div
          className={[
            'mt-10 space-y-6 text-base leading-relaxed text-white/75',
            '[&_h2]:mt-10 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:text-white',
            '[&_h3]:mt-8 [&_h3]:text-xl [&_h3]:font-semibold [&_h3]:text-white',
            '[&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-6',
            '[&_ol]:list-decimal [&_ol]:space-y-2 [&_ol]:pl-6',
            '[&_a]:text-[#66aaff] [&_a]:underline-offset-2 hover:[&_a]:underline',
            '[&_strong]:font-semibold [&_strong]:text-white/90',
            '[&_img]:my-8 [&_img]:h-auto [&_img]:max-w-full [&_img]:rounded-xl',
          ].join(' ')}
          dangerouslySetInnerHTML={{ __html: safeBody }}
        />
      </article>
    </div>
  );
}
