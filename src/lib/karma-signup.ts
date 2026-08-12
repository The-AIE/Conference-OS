/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Post-registration "Grow your karma" step helpers (#1066).
 *
 * Renders active CLICK_OUT / IN_APP catalog rows (sortOrder). Newsletter
 * rows require explicit consent + a successful Beehiiv call before award.
 * Follows award on click-out with no verification. Meetup reuses the
 * existing meetup_member key + MeetupLinkCard.
 */

import type { KarmaFulfillment, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  awardKarma,
  type AwardKarmaResult,
} from '@/lib/karma';
import {
  pushEmailToBeehiiv,
  resolveBeehiivSubscribeTarget,
  type EventEspConfig,
} from '@/lib/esp/newsletter-subscribe';
import { MEETUP_MEMBER_KARMA_KEY } from '@/lib/meetup-member-link';
import { normalizeKarmaTargetUrl } from '@/lib/karma-url';

/** AttendeeConsent.purpose prefix for newsletter karma opt-ins. */
export const NEWSLETTER_KARMA_CONSENT_PURPOSE_PREFIX =
  'newsletter_karma:' as const;

export const NEWSLETTER_KARMA_CONSENT_VERSION = '2026-08-11.1';

export type SignupKarmaActivity = {
  id: string;
  key: string;
  label: string;
  points: number;
  description: string | null;
  eventDescription: string | null;
  isOneTime: boolean;
  fulfillment: KarmaFulfillment;
  targetUrl: string | null;
  providerKey: string | null;
  providerConfig: Prisma.JsonValue | null;
  incentiveCopy: string | null;
  category: string | null;
  iconUrl: string | null;
  sortOrder: number;
  /** Exact server-authored disclosure shown and persisted for newsletters. */
  consentText: string | null;
  /** True when this user already has a ledger row for the key. */
  completed: boolean;
};

const SIGNUP_FULFILLMENTS: KarmaFulfillment[] = ['CLICK_OUT', 'IN_APP'];

function publicationIdFromConfig(
  config: Prisma.JsonValue | null | undefined
): string | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return null;
  }
  const raw = (config as Record<string, unknown>).publicationId;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  return null;
}

/**
 * Whether a CLICK_OUT / IN_APP row is ready to show on the signup step.
 * Incomplete organizer config (missing follow URL) is skipped so the step
 * never offers a dead click.
 */
export function isSignupActionReady(activity: {
  fulfillment: KarmaFulfillment | null;
  targetUrl?: string | null;
  providerKey?: string | null;
  key: string;
}): boolean {
  if (
    !activity.fulfillment ||
    !SIGNUP_FULFILLMENTS.includes(activity.fulfillment)
  ) {
    return false;
  }
  if (activity.fulfillment === 'CLICK_OUT') {
    return normalizeKarmaTargetUrl(activity.targetUrl) !== null;
  }
  // IN_APP: meetup is always ready when active; newsletters are ready when
  // provider is beehiiv (publication may come from row config or env).
  if (activity.key === MEETUP_MEMBER_KARMA_KEY) return true;
  if ((activity.providerKey ?? '').trim().toLowerCase() === 'beehiiv') {
    return true;
  }
  return false;
}

export type ListSignupKarmaActivitiesOptions = {
  clerkUserId?: string | null;
  /** Restrict to site-wide + this organization (null = site-wide only). */
  organizationId?: string | null;
  client?: Prisma.TransactionClient | typeof prisma;
};

/**
 * Active signup-step rows for a tenant, ordered by sortOrder.
 * Empty array ⇒ caller should skip the step entirely.
 */
export async function listSignupKarmaActivities(
  options: ListSignupKarmaActivitiesOptions = {}
): Promise<SignupKarmaActivity[]> {
  const client = options.client ?? prisma;
  const orgId = options.organizationId?.trim() || null;

  const rows = await client.karmaActivity.findMany({
    where: {
      isActive: true,
      fulfillment: { in: SIGNUP_FULFILLMENTS },
      OR: orgId
        ? [{ organizationId: null }, { organizationId: orgId }]
        : [{ organizationId: null }],
    },
    orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
    select: {
      id: true,
      key: true,
      label: true,
      points: true,
      description: true,
      eventDescription: true,
      isOneTime: true,
      fulfillment: true,
      targetUrl: true,
      providerKey: true,
      providerConfig: true,
      incentiveCopy: true,
      category: true,
      iconUrl: true,
      sortOrder: true,
    },
  });

  const ready = rows.filter(
    (r): r is typeof r & { fulfillment: KarmaFulfillment } =>
      r.fulfillment != null && isSignupActionReady(r)
  );

  const uid = options.clerkUserId?.trim() || null;
  let completedKeys = new Set<string>();
  if (uid && ready.length > 0) {
    const ledger = await client.karmaLedgerEntry.findMany({
      where: {
        clerkUserId: uid,
        activityKey: { in: ready.map((r) => r.key) },
      },
      select: { activityKey: true },
    });
    completedKeys = new Set(ledger.map((e) => e.activityKey));
  }

  return ready.map((r) => ({
    id: r.id,
    key: r.key,
    label: r.label,
    points: r.points,
    description: r.description,
    eventDescription: r.eventDescription,
    isOneTime: r.isOneTime,
    fulfillment: r.fulfillment,
    targetUrl: r.targetUrl,
    providerKey: r.providerKey,
    providerConfig: r.providerConfig,
    incentiveCopy: r.incentiveCopy,
    category: r.category,
    iconUrl: r.iconUrl,
    sortOrder: r.sortOrder,
    consentText:
      r.fulfillment === 'IN_APP' &&
      (r.providerKey ?? '').trim().toLowerCase() === 'beehiiv'
        ? buildNewsletterKarmaConsentText(r)
        : null,
    completed: completedKeys.has(r.key),
  }));
}

/** True when the grow-karma step should be shown (any ready active rows). */
export async function hasSignupKarmaStep(options: {
  organizationId?: string | null;
  client?: Prisma.TransactionClient | typeof prisma;
} = {}): Promise<boolean> {
  const rows = await listSignupKarmaActivities({
    organizationId: options.organizationId,
    client: options.client,
  });
  return rows.length > 0;
}

/**
 * Award CLICK_OUT follow karma on the click itself (no verification).
 * Rejects non-CLICK_OUT rows so newsletters cannot be farmed this way.
 */
export async function awardClickOutKarma(input: {
  clerkUserId: string;
  activityKey: string;
  eventId?: string | null;
  organizationId?: string | null;
}): Promise<
  | (AwardKarmaResult & { targetUrl?: string | null })
  | {
      awarded: false;
      reason: 'invalid_fulfillment' | 'invalid_scope' | 'missing_target';
      activityKey: string;
    }
> {
  const key = input.activityKey?.trim() ?? '';
  const activity = await prisma.karmaActivity.findUnique({
    where: { key },
    select: {
      key: true,
      isActive: true,
      fulfillment: true,
      targetUrl: true,
      organizationId: true,
    },
  });

  if (!activity || !activity.isActive) {
    return awardKarma(input.clerkUserId, key, { eventId: input.eventId });
  }
  if (activity.fulfillment !== 'CLICK_OUT') {
    return { awarded: false, reason: 'invalid_fulfillment', activityKey: key };
  }
  const organizationId = input.organizationId?.trim() || null;
  const activityOrganizationId = activity.organizationId?.trim() || null;
  if (
    activityOrganizationId !== null &&
    activityOrganizationId !== organizationId
  ) {
    return { awarded: false, reason: 'invalid_scope', activityKey: key };
  }
  const targetUrl = normalizeKarmaTargetUrl(activity.targetUrl);
  if (!targetUrl) {
    return { awarded: false, reason: 'missing_target', activityKey: key };
  }

  const result = await awardKarma(input.clerkUserId, key, {
    eventId: input.eventId,
    metadata: { fulfillment: 'CLICK_OUT', source: 'signup_step' },
  });
  return { ...result, targetUrl };
}

export type NewsletterSubscribeKarmaResult =
  | {
      ok: true;
      awarded: boolean;
      points: number;
      activityKey: string;
      externalId?: string;
      alreadySubscribed?: boolean;
      confirmationPending?: boolean;
    }
  | {
      ok: false;
      reason:
        | 'consent_required'
        | 'invalid_email'
        | 'invalid_fulfillment'
        | 'invalid_scope'
        | 'missing_activity'
        | 'inactive_activity'
        | 'beehiiv_failed'
        | 'beehiiv_unconfigured'
        | 'invalid_user';
      message: string;
      activityKey: string;
    };

/**
 * Consent-backed newsletter subscribe + karma award (#1066 constraint 3).
 * Consent must be explicitly true; logs AttendeeConsent; awards only after
 * a successful Beehiiv call (or local-only when Beehiiv is unconfigured —
 * unconfigured does NOT award, so points never imply a real subscription).
 */
export async function subscribeNewsletterForKarma(input: {
  clerkUserId: string;
  activityKey: string;
  email: string;
  /** Explicit unchecked-by-default checkbox — must be true. */
  consent: boolean;
  eventId?: string | null;
  eventSlug?: string | null;
  organizationId?: string | null;
  eventEsp?: EventEspConfig | null;
  sourceIp?: string | null;
}): Promise<NewsletterSubscribeKarmaResult> {
  const key = input.activityKey?.trim() ?? '';
  const uid = input.clerkUserId?.trim() ?? '';
  const email = input.email?.trim().toLowerCase() ?? '';

  if (!uid) {
    return {
      ok: false,
      reason: 'invalid_user',
      message: 'Sign in required to earn newsletter karma.',
      activityKey: key,
    };
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return {
      ok: false,
      reason: 'invalid_email',
      message: 'A valid email is required to subscribe.',
      activityKey: key,
    };
  }
  if (input.consent !== true) {
    return {
      ok: false,
      reason: 'consent_required',
      message: 'Newsletter subscribe requires explicit consent.',
      activityKey: key,
    };
  }

  const activity = await prisma.karmaActivity.findUnique({
    where: { key },
    select: {
      key: true,
      isActive: true,
      fulfillment: true,
      providerKey: true,
      providerConfig: true,
      label: true,
      eventDescription: true,
      organizationId: true,
    },
  });

  if (!activity) {
    return {
      ok: false,
      reason: 'missing_activity',
      message: 'Activity not found.',
      activityKey: key,
    };
  }
  if (!activity.isActive) {
    return {
      ok: false,
      reason: 'inactive_activity',
      message: 'This action is not currently available.',
      activityKey: key,
    };
  }
  if (
    activity.fulfillment !== 'IN_APP' ||
    (activity.providerKey ?? '').trim().toLowerCase() !== 'beehiiv'
  ) {
    return {
      ok: false,
      reason: 'invalid_fulfillment',
      message: 'This activity is not a newsletter subscribe action.',
      activityKey: key,
    };
  }

  const organizationId = input.organizationId?.trim() || null;
  const activityOrganizationId = activity.organizationId?.trim() || null;
  if (
    activityOrganizationId !== null &&
    activityOrganizationId !== organizationId
  ) {
    return {
      ok: false,
      reason: 'invalid_scope',
      message: 'This action is not available for this organization.',
      activityKey: key,
    };
  }

  // The server authors the evidence text from the trusted catalog row. The
  // client sends only the affirmative checkbox boolean and cannot fabricate
  // the legal record.
  const consentText = buildNewsletterKarmaConsentText(activity);

  const rowPublication = publicationIdFromConfig(activity.providerConfig);
  const target =
    rowPublication != null
      ? { publicationId: rowPublication, fromEvent: false }
      : resolveBeehiivSubscribeTarget(input.eventEsp ?? null);

  if (!target) {
    return {
      ok: false,
      reason: 'beehiiv_unconfigured',
      message:
        'Newsletter is not configured yet. Try again later or skip this step.',
      activityKey: key,
    };
  }

  // Resolve a usable destination before recording consent. Once configured,
  // evidence is durable before any fallible provider call.
  await prisma.attendeeConsent.create({
    data: {
      eventId: input.eventId ?? null,
      clerkUserId: uid,
      attendeeEmail: email,
      purpose: `${NEWSLETTER_KARMA_CONSENT_PURPOSE_PREFIX}${key}`,
      consentText,
      consentVersion: NEWSLETTER_KARMA_CONSENT_VERSION,
      granted: true,
      scope: {
        purpose: 'newsletter_subscribe',
        activityKey: key,
        providerKey: 'beehiiv',
        publicationId: target.publicationId,
      } as Prisma.InputJsonValue,
      sourceIp: input.sourceIp ?? null,
    },
  });

  const push = await pushEmailToBeehiiv({
    email,
    eventSlug: input.eventSlug,
    publicationId: target.publicationId,
    tags: input.eventSlug
      ? [`event:${input.eventSlug}`, `karma:${key}`]
      : [`karma:${key}`],
    timeoutMs: 3_000,
  });

  if (!push.ok) {
    return {
      ok: false,
      reason: 'beehiiv_failed',
      message: push.error || 'Subscribe failed. Please try again.',
      activityKey: key,
    };
  }

  // Beehiiv can accept a create request while double opt-in leaves the
  // subscription in "validating". Do not let points imply active consent.
  // After the recipient confirms, retrying this action observes "active" and
  // awards once via the ledger claim.
  if (!push.active) {
    return {
      ok: true,
      awarded: false,
      points: 0,
      activityKey: key,
      externalId: push.externalId,
      confirmationPending: true,
    };
  }

  const award = await awardKarma(uid, key, {
    eventId: input.eventId,
    metadata: {
      fulfillment: 'IN_APP',
      providerKey: 'beehiiv',
      publicationId: target.publicationId,
      source: 'signup_step',
      externalId: push.externalId,
      subscriptionStatus: push.status,
    },
  });

  return {
    ok: true,
    awarded: award.awarded,
    points: award.awarded ? award.points : 0,
    activityKey: key,
    externalId: push.externalId,
    alreadySubscribed: !award.awarded && award.reason === 'already_awarded',
  };
}

/**
 * Disclosure text for a newsletter row — shown next to the unchecked
 * consent checkbox. Names the list/label; never claims verification.
 */
export function buildNewsletterKarmaConsentText(activity: {
  label: string;
  eventDescription?: string | null;
  providerConfig?: Prisma.JsonValue | null;
}): string {
  const listName = activity.label.trim() || 'this newsletter';
  const pub = publicationIdFromConfig(activity.providerConfig);
  const listDetail = pub ? ` (list ${pub})` : '';
  return (
    `I agree to subscribe to ${listName}${listDetail} and receive email from ` +
    `the list operator. This is optional, separate from event registration, ` +
    `and I can unsubscribe via any message. Consent is recorded with a timestamp.`
  );
}
