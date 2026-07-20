/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { HelpDocument } from '@/components/help-document';
import { HELP_GUIDES, getHelpGuideMetadata, readHelpGuide } from '@/lib/help-content';

interface Props {
  params: Promise<{ guide: string }>;
}

export const dynamicParams = false;

export function generateStaticParams() {
  return HELP_GUIDES.map(({ slug }) => ({ guide: slug }));
}

export async function generateMetadata({ params }: Props) {
  const { guide: slug } = await params;
  const guide = getHelpGuideMetadata(slug);
  return guide
    ? { title: `${guide.title} — ConferenceOS`, description: guide.summary }
    : { title: 'Guide not found — ConferenceOS' };
}

export default async function HelpGuidePage({ params }: Props) {
  const { guide: slug } = await params;
  const guide = await readHelpGuide(slug);
  if (!guide) notFound();

  return (
    <main className="mx-auto max-w-3xl px-4 py-12 sm:px-6 lg:px-8">
      <Link href="/help" className="mb-8 inline-flex min-h-11 items-center gap-2 text-sm font-medium text-primary hover:underline">
        <ArrowLeft className="size-4" aria-hidden="true" />
        All help guides
      </Link>
      <HelpDocument content={guide.content} />
    </main>
  );
}
