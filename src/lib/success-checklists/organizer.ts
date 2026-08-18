/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  evaluateRequiredLegalDocumentsReadiness,
  type LegalDocumentStateInput,
} from '@/lib/legal-documents';
import {
  finalizeChecklist,
  hasTimestamp,
  type SuccessChecklist,
  type SuccessChecklistItem,
} from './types';

export type OrganizerSuccessInput = {
  eventSlug: string;
  event: {
    status: string;
    scheduleStatus?: string | null;
    cfpOpen?: boolean | null;
    cfpCloseDate?: Date | string | null;
  };
  ticketTypeCount: number;
  /** CFP reviewers assigned to this event. */
  cfpReviewerCount: number;
  /** Optional: submissions as extra signal that CFP was used. */
  cfpSubmissionCount?: number;
  broadcastCount: number;
  /** Registrations with checkInAt set (or CHECKED_IN status). */
  checkInCount: number;
  eventReviewCount: number;
  /**
   * Organization-scoped legal documents (#1131). Omitted or empty means the
   * organizer has never published overrides — the item stays incomplete.
   */
  legalDocuments?: readonly LegalDocumentStateInput[];
};

/**
 * Build organizer event readiness checklist from Event counters.
 * "Check-in staffed" via EventMember is omitted — roles are OWNER/ADMIN/REVIEWER
 * only; we use has_checkins (any check-in activity) as the during signal.
 */
export function buildOrganizerSuccessChecklist(
  input: OrganizerSuccessInput
): SuccessChecklist {
  const base = `/organizer/events/${input.eventSlug}`;
  const items: SuccessChecklistItem[] = [];

  items.push({
    id: 'configure_tickets',
    title: 'Configure ticket types',
    description:
      'Add at least one ticket type so attendees can register.',
    href: `${base}/tickets`,
    phase: 'before',
    done: input.ticketTypeCount >= 1,
    optional: false,
  });

  const legal = evaluateRequiredLegalDocumentsReadiness(
    input.legalDocuments ?? []
  );
  items.push({
    id: 'legal_documents_ready',
    title: 'Publish legal documents',
    description: legal.description,
    href: '/organizer/legal',
    phase: 'before',
    done: legal.done,
    optional: false,
  });

  items.push({
    id: 'publish_event',
    title: 'Publish the event',
    description: 'Set the event status to published so the public site is live.',
    href: `${base}/settings`,
    phase: 'before',
    done: input.event.status === 'PUBLISHED',
    optional: false,
  });

  const cfpConfigured =
    input.event.cfpOpen === true ||
    hasTimestamp(input.event.cfpCloseDate) ||
    input.cfpReviewerCount > 0 ||
    (input.cfpSubmissionCount ?? 0) > 0;
  items.push({
    id: 'cfp_configured',
    title: 'Configure the CFP',
    description: cfpConfigured
      ? 'Call for proposals is open, closed with a date, or has reviewers/submissions.'
      : 'Open the CFP, set a close date, or assign reviewers to accept talks.',
    href: `${base}/cfp`,
    phase: 'before',
    done: cfpConfigured,
    optional: false,
  });

  items.push({
    id: 'schedule_published',
    title: 'Publish the schedule',
    description: 'Publish the session grid so attendees can plan their day.',
    href: `${base}/schedule`,
    phase: 'before',
    done: input.event.scheduleStatus === 'PUBLISHED',
    optional: false,
  });

  items.push({
    id: 'has_broadcast',
    title: 'Send a broadcast',
    description:
      'At least one broadcast prepared or sent — messaging channel is ready.',
    href: `${base}/messaging`,
    phase: 'before',
    done: input.broadcastCount > 0,
    optional: false,
  });

  items.push({
    id: 'has_checkins',
    title: 'Check-in activity started',
    description:
      input.checkInCount > 0
        ? `${input.checkInCount} attendee(s) have checked in.`
        : 'No check-ins yet — open check-in when doors open.',
    href: `${base}/checkin`,
    phase: 'during',
    done: input.checkInCount > 0,
    optional: false,
  });

  items.push({
    id: 'has_event_reviews',
    title: 'Collect event reviews',
    description:
      input.eventReviewCount > 0
        ? `${input.eventReviewCount} review(s) submitted.`
        : 'Encourage attendees to leave post-event feedback.',
    href: `${base}/reviews`,
    phase: 'after',
    done: input.eventReviewCount > 0,
    optional: false,
  });

  return finalizeChecklist('organizer', items);
}
