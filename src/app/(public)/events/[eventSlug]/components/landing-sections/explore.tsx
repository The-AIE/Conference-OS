/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import Link from "next/link";
import { MIN_EXPLORE_CARDS } from "@/lib/event-page-config";
import type { ExploreCard } from "@/lib/event-explore";

export function ExploreSection({
  cards = [],
}: {
  cards?: readonly ExploreCard[];
}) {
  if (cards.length < MIN_EXPLORE_CARDS) return null;
  return (
    <section aria-labelledby="explore-heading" className="bg-white py-16">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <h2
          id="explore-heading"
          className="mb-8 text-3xl font-bold text-gray-900"
        >
          Explore the event
        </h2>
        <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {cards.map((card) => (
            <li
              key={card.key}
              className="rounded-xl border border-gray-200 p-6"
            >
              <h3 className="text-xl font-semibold text-gray-900">
                <Link
                  href={card.href}
                  className="inline-flex min-h-11 items-center underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-nebula-600"
                >
                  {card.title}
                </Link>
              </h3>
              <p className="mt-3 text-gray-600">{card.body}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
