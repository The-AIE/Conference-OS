/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import Link from "next/link";
import { BookOpen, ArrowRight } from "lucide-react";
import { HelpTableOfContents } from "@/components/help-toc";
import { extractHelpTableOfContents } from "@/lib/contextual-help";
import { HELP_GUIDES, readHelpGuide } from "@/lib/help-content";

export const metadata = {
  title: "Manual — ConferenceOS",
  description:
    "Version-matched ConferenceOS handbook for organizers, attendees, speakers, reviewers, sponsors, staff, volunteers, promoters, and operators.",
};

export default async function HelpPage() {
  const guides = await Promise.all(
    HELP_GUIDES.map(async (meta) => {
      const guide = await readHelpGuide(meta.slug);
      const toc = guide ? extractHelpTableOfContents(guide.content) : [];
      return { ...meta, toc };
    }),
  );

  return (
    <main className="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:px-8">
      <div className="mb-10 flex items-start gap-4">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary">
          <BookOpen
            className="size-5 text-primary-foreground"
            aria-hidden="true"
          />
        </div>
        <div>
          <h1 className="font-heading text-3xl font-bold tracking-tight text-foreground">
            ConferenceOS manual
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
            These guides ship with this version of ConferenceOS. Pick a guide,
            jump to a section from the table of contents, or open the full page
            for the complete manual chapter.
          </p>
        </div>
      </div>

      <nav aria-label="Manual chapters" className="mb-10">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Chapters
        </p>
        <ol className="mt-3 flex flex-wrap gap-2">
          {guides.map((guide) => (
            <li key={guide.slug}>
              <a
                href={`#guide-${guide.slug}`}
                className="inline-flex min-h-9 items-center rounded-full border bg-card px-3 text-sm text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {guide.title}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <div className="grid gap-6">
        {guides.map((guide) => (
          <section
            key={guide.slug}
            id={`guide-${guide.slug}`}
            className="scroll-mt-6 rounded-xl border bg-card p-5 shadow-sm"
          >
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {guide.audience}
                </p>
                <h2 className="mt-1 font-heading text-xl font-semibold text-foreground">
                  {guide.title}
                </h2>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">
                  {guide.summary}
                </p>
              </div>
              <Link
                href={`/help/${guide.slug}`}
                className="inline-flex min-h-11 shrink-0 items-center gap-1 text-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                Open full guide
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </div>
            <HelpTableOfContents
              entries={guide.toc}
              baseHref={`/help/${guide.slug}`}
              levels={[2, 3]}
              label="In this guide"
              className="mt-4 border-dashed bg-transparent"
            />
          </section>
        ))}
      </div>
    </main>
  );
}
