/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure campaign-phase resolution (#1868).
 *
 * The resolver deliberately selects a whole phase. A newer phase whose
 * primary CTA is incomplete or not locally ready is skipped instead of
 * borrowing an older CTA while applying newer copy or visibility overrides.
 * That keeps one dated campaign decision atomic and fail-closed.
 */

import { resolvePublicTicketCta } from '@/lib/external-ticket';
import { isSchedulePublished } from '@/lib/schedule-visibility';
import { normalizeOptionalHttpUrl } from '@/lib/url-validation';

export interface CampaignPhaseCandidate {
  key: string;
  label: string;
  startsAt: Date | string;
  ctaText: string | null;
  ctaHref: string | null;
  altText: string | null;
  altHref: string | null;
  showKeys: readonly string[];
  hideKeys: readonly string[];
}

export interface CampaignEventState {
  slug: string;
  status: string;
  endDate: Date | string;
  ticketSaleOpen: boolean;
  externalTicketUrl: string | null;
  allSellableTicketsSoldOut: boolean;
  scheduleStatus: 'DRAFT' | 'PUBLISHED' | null;
  cfpOpen: boolean;
}

export interface ResolvedCampaignCta {
  readonly text: string;
  readonly href: string;
  readonly external: boolean;
}

export interface ResolvedCampaignPhase {
  readonly key: string;
  readonly label: string;
  /** ISO instant: no Date or ORM value escapes the resolver. */
  readonly startsAt: string;
  readonly primaryCta: ResolvedCampaignCta;
  readonly secondaryCta: ResolvedCampaignCta | null;
  readonly showKeys: readonly string[];
  readonly hideKeys: readonly string[];
}

export interface ResolveCampaignPhaseInput {
  phases: readonly CampaignPhaseCandidate[];
  now: Date;
  event: CampaignEventState;
  /** Section types in the effective homepage plan after all visibility rules. */
  effectiveHomepageSections: Iterable<string>;
}

const HOMEPAGE_ANCHOR_SECTION = new Map<string, string>([
  ['/#events', 'EVENTS_DIRECTORY'],
  ['#events', 'EVENTS_DIRECTORY'],
  ['/#past', 'EVENTS_DIRECTORY'],
  ['#past', 'EVENTS_DIRECTORY'],
  ['/#news', 'NEWS'],
  ['#news', 'NEWS'],
  ['/#subscribe', 'NEWSLETTER'],
  ['#subscribe', 'NEWSLETTER'],
  ['/#contact', 'CONTACT'],
  ['#contact', 'CONTACT'],
]);

type ReadyDestination = Readonly<{ href: string; external: boolean }>;

function readyDestination(
  hrefInput: string,
  event: CampaignEventState,
  now: Date,
  effectiveHomepageSections: ReadonlySet<string>,
): ReadyDestination | null {
  const href = hrefInput.trim();
  if (!href) return null;

  const registerPath = `/events/${event.slug}/register`;
  if (href === registerPath) {
    const cta = resolvePublicTicketCta({
      eventSlug: event.slug,
      ticketSaleOpen: event.ticketSaleOpen,
      externalTicketUrl: event.externalTicketUrl,
      status: event.status,
      endDate: event.endDate,
      now,
      allSellableTicketsSoldOut: event.allSellableTicketsSoldOut,
    });
    return cta.kind === 'native' && cta.href === href
      ? { href, external: false }
      : null;
  }

  if (href === `/events/${event.slug}/schedule`) {
    return isSchedulePublished(event.scheduleStatus)
      ? { href, external: false }
      : null;
  }

  if (href === `/events/${event.slug}/cfp`) {
    return event.cfpOpen ? { href, external: false } : null;
  }

  const requiredSection = HOMEPAGE_ANCHOR_SECTION.get(href);
  if (requiredSection) {
    return effectiveHomepageSections.has(requiredSection)
      ? { href, external: false }
      : null;
  }

  // An organizer-supplied public HTTPS URL is an explicit readiness
  // attestation. Validate locally; never probe it over the network.
  try {
    const normalized = normalizeOptionalHttpUrl(href, {
      label: 'Campaign CTA URL',
    });
    return normalized?.startsWith('https://')
      ? { href: normalized, external: true }
      : null;
  } catch {
    return null;
  }
}

function resolveCta(
  textInput: string | null,
  hrefInput: string | null,
  event: CampaignEventState,
  now: Date,
  effectiveHomepageSections: ReadonlySet<string>,
): ResolvedCampaignCta | null {
  const text = textInput?.trim();
  const href = hrefInput?.trim();
  if (!text || !href) return null;

  const destination = readyDestination(
    href,
    event,
    now,
    effectiveHomepageSections,
  );
  if (!destination) return null;

  return Object.freeze({
    text,
    href: destination.href,
    external: destination.external,
  });
}

function candidateDate(candidate: CampaignPhaseCandidate): Date | null {
  const date =
    candidate.startsAt instanceof Date
      ? candidate.startsAt
      : new Date(candidate.startsAt);
  return Number.isNaN(date.getTime()) ? null : date;
}

function compareCandidate(
  left: CampaignPhaseCandidate,
  right: CampaignPhaseCandidate,
): number {
  const leftTime = candidateDate(left)?.getTime() ?? Number.NEGATIVE_INFINITY;
  const rightTime = candidateDate(right)?.getTime() ?? Number.NEGATIVE_INFINITY;
  if (leftTime !== rightTime) return rightTime - leftTime;
  if (left.key < right.key) return -1;
  if (left.key > right.key) return 1;
  return 0;
}

/**
 * Latest eligible, destination-ready campaign phase, or null.
 * Input arrays and ORM-like rows are never mutated or returned.
 */
export function resolveCampaignPhase(
  input: ResolveCampaignPhaseInput,
): ResolvedCampaignPhase | null {
  const nowTime = input.now.getTime();
  if (Number.isNaN(nowTime)) return null;

  const effectiveHomepageSections = new Set(
    input.effectiveHomepageSections,
  );
  const eligible = input.phases
    .filter((candidate) => {
      const startsAt = candidateDate(candidate);
      return startsAt !== null && startsAt.getTime() <= nowTime;
    })
    .slice()
    .sort(compareCandidate);

  for (const candidate of eligible) {
    const primaryCta = resolveCta(
      candidate.ctaText,
      candidate.ctaHref,
      input.event,
      input.now,
      effectiveHomepageSections,
    );
    if (!primaryCta) continue;

    const secondaryCta = resolveCta(
      candidate.altText,
      candidate.altHref,
      input.event,
      input.now,
      effectiveHomepageSections,
    );
    const startsAt = candidateDate(candidate);
    if (!startsAt) continue;

    const showKeys = Object.freeze([...candidate.showKeys]);
    const hideKeys = Object.freeze([...candidate.hideKeys]);
    return Object.freeze({
      key: candidate.key,
      label: candidate.label,
      startsAt: startsAt.toISOString(),
      primaryCta,
      secondaryCta,
      showKeys,
      hideKeys,
    });
  }

  return null;
}
