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
import type {
  ChecklistPhase,
  SuccessChecklist,
  SuccessChecklistItem,
} from '@/lib/success-checklists';

const PHASE_ORDER: ChecklistPhase[] = ['before', 'during', 'after'];

const PHASE_LABELS: Record<ChecklistPhase, string> = {
  before: 'Before',
  during: 'During',
  after: 'After',
};

function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

function ChecklistRow({ item }: { item: SuccessChecklistItem }) {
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

const ROLE_TITLES: Record<SuccessChecklist['role'], string> = {
  attendee: 'Event success checklist',
  speaker: 'Speaker readiness checklist',
  sponsor: 'Sponsor success checklist',
  organizer: 'Organizer readiness checklist',
};

const ROLE_BLURBS: Record<SuccessChecklist['role'], string> = {
  attendee:
    'Before, during, and after steps derived from your ticket, profile, and event activity — nothing extra to track.',
  speaker:
    'Participation, materials, and schedule status derived from your CFP submission and session.',
  sponsor:
    'Profile, booth, virtual presence, and benefit fulfillment from your sponsorship record.',
  organizer:
    'Tickets, legal documents, publish state, CFP, schedule, messaging, check-in, and reviews from live event data.',
};

export function SuccessChecklistPanel({
  checklist,
  headingId = 'success-checklist-heading',
  className,
}: {
  checklist: SuccessChecklist;
  headingId?: string;
  /** Optional extra classes on the outer section (e.g. dark organizer shell). */
  className?: string;
}) {
  const phasesWithItems = PHASE_ORDER.filter((phase) =>
    checklist.items.some((i) => i.phase === phase)
  );

  return (
    <section
      aria-labelledby={headingId}
      className={
        className ??
        'rounded-xl border border-gray-200 bg-white p-6 shadow-sm'
      }
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2
            id={headingId}
            className="text-lg font-semibold text-gray-900"
          >
            {ROLE_TITLES[checklist.role]}
          </h2>
          <p className="mt-1 text-sm text-gray-600">
            {ROLE_BLURBS[checklist.role]}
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
        aria-label={`${ROLE_TITLES[checklist.role]} progress`}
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
          All required steps for this role are complete. Optional items below
          are still worth a look if shown.
        </p>
      ) : null}

      <div className="mt-6 space-y-8">
        {phasesWithItems.map((phase) => {
          const phaseItems = checklist.items.filter((i) => i.phase === phase);
          const phaseHeadingId = `${headingId}-${phase}`;
          return (
            <div key={phase}>
              <h3
                id={phaseHeadingId}
                className="text-xs font-semibold uppercase tracking-widest text-gray-500"
              >
                {PHASE_LABELS[phase]}
              </h3>
              <ul
                className="mt-3 space-y-3"
                role="list"
                aria-labelledby={phaseHeadingId}
              >
                {phaseItems.map((item) => (
                  <ChecklistRow key={item.id} item={item} />
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}
