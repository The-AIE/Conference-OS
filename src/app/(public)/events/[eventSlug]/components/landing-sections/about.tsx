/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { aboutBodyToSafeHtml, type ResolvedEventPageConfig } from "@/lib/event-page-config";

export function AboutSection({ resolved }: { resolved: ResolvedEventPageConfig }) {
  if (!resolved.aboutBody) return null;
  const html = aboutBodyToSafeHtml(resolved.aboutBody);
  if (!html) return null;
  return (
    <section className="bg-white py-16" aria-labelledby="about-heading">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
        <h2 id="about-heading" className="mb-6 text-3xl font-bold text-gray-900">
          About
        </h2>
        <div
          className="prose prose-gray max-w-none space-y-4"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </section>
  );
}
