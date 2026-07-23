/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = "force-dynamic";

import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { loadPublicCommunitySurface } from "@/lib/esp/beehiiv-community-surface";

interface CommunityPageProps {
  params: Promise<{ eventSlug: string }>;
}

export async function generateMetadata({ params }: CommunityPageProps) {
  const { eventSlug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { name: true },
  });
  return {
    title: event ? `Community · ${event.name}` : "Community",
    description: event
      ? `Join the ${event.name} community — discussions, announcements, and fellow attendees.`
      : "Event community",
  };
}

export default async function EventCommunityPage({
  params,
}: CommunityPageProps) {
  const { eventSlug } = await params;

  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true, slug: true },
  });
  if (!event) notFound();

  const surface = await loadPublicCommunitySurface(eventSlug);
  if (!surface || !surface.enabled) {
    notFound();
  }

  const externalUrl = surface.communityUrl;

  return (
    <main className="min-h-screen bg-gradient-to-br from-nebula-50 via-white to-rocket-50">
      <div className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
        <nav className="mb-6 text-sm text-gray-500">
          <Link
            href={`/events/${event.slug}`}
            className="hover:text-nebula-700 hover:underline"
          >
            {event.name}
          </Link>
          <span className="mx-2" aria-hidden="true">
            /
          </span>
          <span className="text-gray-800">Community</span>
        </nav>

        <header className="mb-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-nebula-700">
            Community
          </p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight text-gray-900 sm:text-4xl">
            {event.name} community
          </h1>
          <p className="mt-2 max-w-2xl text-base text-gray-600 sm:text-lg">
            Connect with other attendees in the Beehiiv community. Conference
            floor incidents stay on our Code of Conduct rails; Beehiiv
            moderates the community space itself.
          </p>
          {externalUrl && (
            <p className="mt-4">
              <a
                href={externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center rounded-lg bg-nebula-700 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-nebula-800"
              >
                Open full community
              </a>
            </p>
          )}
        </header>

        <section
          aria-labelledby="latest-posts-heading"
          className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm"
        >
          <h2
            id="latest-posts-heading"
            className="text-lg font-semibold text-gray-900"
          >
            Latest posts
          </h2>

          {surface.postsStatus === "ok" && surface.posts.length > 0 ? (
            <ul className="mt-4 divide-y divide-gray-100">
              {surface.posts.map((post) => (
                <li key={post.id} className="py-4 first:pt-0 last:pb-0">
                  {post.title && (
                    <p className="font-medium text-gray-900">{post.title}</p>
                  )}
                  {post.body && (
                    <p className="mt-1 line-clamp-3 text-sm text-gray-600">
                      {post.body}
                    </p>
                  )}
                  <p className="mt-2 text-xs text-gray-400">
                    {[post.authorName, post.createdAt]
                      .filter(Boolean)
                      .join(" · ")}
                    {post.url && (
                      <>
                        {" · "}
                        <a
                          href={post.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-nebula-700 hover:underline"
                        >
                          View
                        </a>
                      </>
                    )}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <div className="mt-4 rounded-lg border border-dashed border-gray-200 bg-gray-50 px-4 py-6 text-sm text-gray-600">
              {externalUrl ? (
                <p>
                  Latest posts will appear here when the Beehiiv Community API
                  is available. Until then,{" "}
                  <a
                    href={externalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-nebula-700 hover:underline"
                  >
                    open the community
                  </a>{" "}
                  for the live feed, channels, and DMs.
                </p>
              ) : (
                <p>
                  Community is enabled for this event. Configure a community URL
                  in organizer Integrations to deep-link attendees into Beehiiv.
                </p>
              )}
              {surface.postsMessage && (
                <p className="mt-2 text-xs text-gray-400">
                  {surface.postsMessage}
                </p>
              )}
            </div>
          )}
        </section>

        {surface.eventsTabMode === "luma" && surface.lumaCalendarUrl ? (
          <section className="mt-6 rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
            <h2 className="text-lg font-semibold text-gray-900">Events</h2>
            <p className="mt-2 text-sm text-gray-600">
              Side events may appear in the community Events tab via Luma. This
              site remains the canonical registration source.
            </p>
            <a
              href={surface.lumaCalendarUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-3 inline-flex text-sm font-semibold text-nebula-700 hover:underline"
            >
              Open Luma calendar
            </a>
          </section>
        ) : (
          <section className="mt-6 rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
            <h2 className="text-lg font-semibold text-gray-900">Events</h2>
            <p className="mt-2 text-sm text-gray-600">
              Schedule and registration live on this site (deep-link mode). The
              community Events tab should point here — we do not double-manage
              events.
            </p>
            <Link
              href={`/events/${event.slug}/schedule`}
              className="mt-3 inline-flex text-sm font-semibold text-nebula-700 hover:underline"
            >
              View schedule
            </Link>
          </section>
        )}

        {surface.config.codeOfConductUrl && (
          <p className="mt-8 text-center text-xs text-gray-500">
            By participating, you agree to the{" "}
            <a
              href={surface.config.codeOfConductUrl}
              className="text-nebula-700 hover:underline"
              target="_blank"
              rel="noopener noreferrer"
            >
              Code of Conduct
            </a>
            .
          </p>
        )}
      </div>
    </main>
  );
}
