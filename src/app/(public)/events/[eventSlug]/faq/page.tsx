/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { HelpCircle } from 'lucide-react';
import { EVENT_METADATA_SELECT, eventSubpageMetadata } from "@/lib/event-metadata";

interface FaqPageProps {
  params: Promise<{
    eventSlug: string;
  }>;
}

/**
 * FaqItem rows are organizer-editable under Event → Settings → Knowledge Base
 * (#662). This page is the attendee view; attendees reach it from Event Info → FAQ
 * in the public event nav (#740), as well as via search and the support agent.
 */
async function loadFaq(eventSlug: string) {
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: { id: true, name: true },
  });
  if (!event) return null;

  const items = await prisma.faqItem.findMany({
    // Unpublished drafts must never reach the public page.
    where: { eventId: event.id, isPublished: true },
    orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, question: true, answer: true, category: true },
  });

  return { event, items };
}

export async function generateMetadata({ params }: FaqPageProps) {
  const { eventSlug } = await params;
  const data = await loadFaq(eventSlug);
  if (!data) return { title: 'Event Not Found' };
  const event = await prisma.event.findUnique({
    where: { slug: eventSlug },
    select: EVENT_METADATA_SELECT,
  });
  if (!event) return { title: 'Event Not Found' };

  return eventSubpageMetadata(
    event,
    'FAQ',
    '/faq',
    `Answers to common questions about ${data.event.name} — tickets, schedule, venue, and getting help on site.`
  );
}

/**
 * Group by category, preserving the organizer's `displayOrder` both between
 * groups (a category sorts by its first item) and within them. Falls back to a
 * single flat list when nobody has set categories, so the page never invents
 * structure that the organizer did not ask for.
 */
function groupByCategory(
  items: Array<{ id: string; question: string; answer: string; category: string | null }>
) {
  const hasCategories = items.some((i) => i.category?.trim());
  if (!hasCategories) return [{ category: null, items }];

  const order: string[] = [];
  const buckets = new Map<string, typeof items>();
  for (const item of items) {
    const key = item.category?.trim() || 'More questions';
    if (!buckets.has(key)) {
      buckets.set(key, []);
      order.push(key);
    }
    buckets.get(key)!.push(item);
  }
  return order.map((category) => ({ category, items: buckets.get(category)! }));
}

export default async function FaqPage({ params }: FaqPageProps) {
  const { eventSlug } = await params;
  const data = await loadFaq(eventSlug);
  if (!data) notFound();

  const { event, items } = data;
  const groups = groupByCategory(items);

  /**
   * FAQPage structured data, per backlog F-10. Only emitted when there is
   * something to describe — an empty FAQPage is a schema.org validation error,
   * not a neutral no-op.
   */
  const jsonLd =
    items.length > 0
      ? {
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          name: `${event.name} FAQ`,
          mainEntity: items.map((item) => ({
            '@type': 'Question',
            name: item.question,
            acceptedAnswer: { '@type': 'Answer', text: item.answer },
          })),
        }
      : null;

  return (
    <div className="bg-white">
      <div className="container mx-auto max-w-3xl px-4 py-12 text-neutral-900">
        {jsonLd && (
          <script
            type="application/ld+json"
            /*
             * JSON.stringify escapes quotes but not `<`, so an answer
             * containing `</script>` would close this tag early and let
             * anything after it execute. Organizers author FAQ answers freely
             * in the knowledge-base editor, so escape it — a trusted author is
             * still not a reason to ship an injection.
             */
            dangerouslySetInnerHTML={{
              __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c'),
            }}
          />
        )}

        <div className="mb-10 text-center">
          <h1 className="mb-2 text-2xl font-bold md:text-3xl">
            Frequently asked questions
          </h1>
          <p className="text-neutral-500">{event.name}</p>
        </div>

        {items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-neutral-200 px-6 py-12 text-center">
            <HelpCircle
              className="mx-auto mb-3 h-8 w-8 text-neutral-300"
              aria-hidden={true}
            />
            <p className="font-medium">No questions published yet</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-neutral-500">
              The organizers are still writing these up. In the meantime, the
              event assistant can answer most questions, or you can{' '}
              <Link
                href={`/events/${eventSlug}`}
                className="font-medium text-primary underline underline-offset-4 hover:no-underline"
              >
                head back to the event page
              </Link>
              .
            </p>
          </div>
        ) : (
          <div className="space-y-10">
            {groups.map((group) => (
              <section
                key={group.category ?? 'all'}
                aria-labelledby={
                  group.category
                    ? `faq-cat-${group.category.toLowerCase().replace(/\W+/g, '-')}`
                    : undefined
                }
              >
                {group.category && (
                  <h2
                    id={`faq-cat-${group.category.toLowerCase().replace(/\W+/g, '-')}`}
                    className="mb-3 text-xs font-semibold tracking-wide text-neutral-500 uppercase"
                  >
                    {group.category}
                  </h2>
                )}
                <div className="divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200">
                  {group.items.map((item) => (
                    /*
                     * <details> rather than a JS disclosure: it is keyboard
                     * operable and announced correctly with no client bundle,
                     * and the answer text stays in the DOM for find-in-page and
                     * for crawlers.
                     */
                    <details key={item.id} className="group">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 font-medium hover:bg-neutral-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-500">
                        <span>{item.question}</span>
                        <span
                          aria-hidden={true}
                          className="shrink-0 text-xl leading-none text-neutral-400 transition-transform group-open:rotate-45"
                        >
                          +
                        </span>
                      </summary>
                      <div className="px-5 pb-5 text-sm whitespace-pre-line text-neutral-600">
                        {item.answer}
                      </div>
                    </details>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
