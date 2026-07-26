/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'About',
  description:
    'Learn how ConferenceOS helps organizers publish events and helps attendees find what matters.',
};

export default function AboutPage() {
  return (
    <section
      aria-labelledby="about-heading"
      className="min-h-screen bg-[#0B1426] px-4 py-20 text-white outline-none sm:px-6 sm:py-24"
    >
      <div className="mx-auto max-w-3xl">
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-[#66AAFF]">
          About ConferenceOS
        </p>
        <h1
          id="about-heading"
          className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl"
        >
          Events organized with clarity
        </h1>
        <p className="mt-6 text-lg leading-8 text-white/75">
          ConferenceOS gives organizers one place to publish event information, coordinate
          programs, and guide attendees from discovery through the event day.
        </p>
        <p className="mt-5 text-lg leading-8 text-white/75">
          Public pages are designed to make schedules, speakers, registration, and event updates
          easy to find without exposing private organizer tools or attendee information.
        </p>
        <div className="mt-10 flex flex-wrap gap-4">
          <Link
            href="/events"
            className="inline-flex min-h-11 items-center rounded-full bg-[#66AAFF] px-6 py-3 font-semibold text-[#07101f] transition hover:bg-[#8bc0ff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#66AAFF]"
          >
            Browse events
          </Link>
          <Link
            href="/news"
            className="inline-flex min-h-11 items-center rounded-full border border-white/25 px-6 py-3 font-semibold text-white transition hover:border-white/50 hover:bg-white/5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
          >
            Read the news
          </Link>
        </div>
      </div>
    </section>
  );
}
