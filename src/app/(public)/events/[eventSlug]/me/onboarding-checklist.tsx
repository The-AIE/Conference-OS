/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import {
  CheckCircle2,
  Circle,
  ExternalLink,
  type LucideIcon,
} from 'lucide-react';
import type { OnboardingChecklist, OnboardingItem } from '@/lib/attendee-onboarding';

function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

function ChecklistRow({ item }: { item: OnboardingItem }) {
  const external = isExternalHref(item.href);
  const statusLabel = item.done ? 'Done' : item.optional ? 'Optional' : 'To do';
  const Icon: LucideIcon = item.done ? CheckCircle2 : Circle;

  const content = (
    <>
      <span className="mt-0.5 shrink-0" aria-hidden="true">
        <Icon
          className={
            item.done
              ? 'h-5 w-5 text-green-600'
              : 'h-5 w-5 text-gray-400'
          }
        />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span
            className={
              item.done
                ? 'font-semibold text-gray-700 line-through decoration-gray-400'
                : 'font-semibold text-gray-900'
            }
          >
            {item.title}
          </span>
          <span
            className={
              item.done
                ? 'rounded-full bg-green-50 px-2 py-0.5 text-xs font-medium text-green-800'
                : item.optional
                  ? 'rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600'
                  : 'rounded-full bg-nebula-50 px-2 py-0.5 text-xs font-medium text-nebula-800'
            }
          >
            {statusLabel}
          </span>
        </span>
        <span className="mt-1 block text-sm text-gray-600">
          {item.description}
        </span>
      </span>
      {external ? (
        <ExternalLink
          className="mt-1 h-4 w-4 shrink-0 text-gray-400"
          aria-hidden="true"
        />
      ) : null}
    </>
  );

  const className =
    'flex items-start gap-3 rounded-lg border border-gray-200 bg-white p-4 transition-colors hover:border-nebula-300 hover:bg-nebula-50/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2';

  if (external) {
    return (
      <li>
        <a
          href={item.href}
          target="_blank"
          rel="noopener noreferrer"
          className={className}
          aria-label={`${item.title} — ${statusLabel} (opens in new tab)`}
        >
          {content}
        </a>
      </li>
    );
  }

  return (
    <li>
      <Link
        href={item.href}
        className={className}
        aria-label={`${item.title} — ${statusLabel}`}
      >
        {content}
      </Link>
    </li>
  );
}

export function OnboardingChecklistPanel({
  checklist,
}: {
  checklist: OnboardingChecklist;
}) {
  return (
    <section
      aria-labelledby="onboarding-checklist-heading"
      className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2
            id="onboarding-checklist-heading"
            className="text-lg font-semibold text-gray-900"
          >
            Your onboarding checklist
          </h2>
          <p className="mt-1 text-sm text-gray-600">
            Next steps derived from your ticket, profile, and session
            reservations — nothing extra to track.
          </p>
        </div>
        <div
          className="text-sm font-medium tabular-nums text-gray-700"
          aria-live="polite"
        >
          {checklist.requiredDone} of {checklist.requiredTotal} required done
          <span className="ml-2 text-nebula-700">
            ({checklist.progressPercent}%)
          </span>
        </div>
      </div>

      <div
        className="mt-4 h-2 overflow-hidden rounded-full bg-gray-100"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={checklist.progressPercent}
        aria-label="Onboarding progress"
      >
        <div
          className="h-full rounded-full bg-nebula-500 transition-all"
          style={{ width: `${checklist.progressPercent}%` }}
        />
      </div>

      {checklist.allRequiredDone ? (
        <p
          className="mt-4 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900"
          role="status"
        >
          You&apos;re set for the required steps. Optional discovery items
          below are still worth a look.
        </p>
      ) : null}

      <ul className="mt-6 space-y-3" role="list">
        {checklist.items.map((item) => (
          <ChecklistRow key={item.id} item={item} />
        ))}
      </ul>
    </section>
  );
}
