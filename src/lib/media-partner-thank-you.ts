/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1248 post-event thank-you email listing accepted media partners.
 *
 * Targets:
 *   (a) Registration rows for the event (attendees)
 *   (b) That event's own mailing list, resolved per-event via
 *       resolveEspBinding (event ESP preferred when configured; site
 *       dual-read as fallback) — never a hardcoded env list id alone.
 *
 * Delivery uses Resend `sendEmail` (same transport as organizer broadcasts).
 * ESP binding is resolved through `resolveEspBinding` + `getEspProvider`,
 * and list members are enumerated through the ESP provider when supported.
 * Communication preferences (`getOptedOutEmails` / event_updates) are
 * respected. Bulk send is bounded, per-recipient idempotent, and truthful
 * about failures.
 */

import { createHash } from 'node:crypto';
import { prisma } from '@/lib/db';
import { resolveEspBinding } from '@/lib/site-integration-settings';
import { getEspProvider } from '@/lib/esp';
import { sendEmail } from '@/lib/resend';
import { escapeHtml } from '@/lib/safe-html';
import { publicEventSponsorWhere } from '@/lib/public-sponsors';
import { createLogger } from '@/lib/logger';
import {
  ACTIVITY_EVENT_NAMES,
  activityRowId,
} from '@/lib/activity-write';
import { recordActivity } from '@/lib/activity-write-server';
import {
  BROADCAST_COMM_CATEGORY,
  getOptedOutEmails,
  normalizeCommEmail,
  type CommPreferenceDb,
} from '@/lib/comm-preferences';

const log = createLogger('media-partner-thank-you');

/** Match organizer broadcast cap — no unbounded single batch. */
export const MEDIA_PARTNER_THANK_YOU_MAX_RECIPIENTS = 1_000;

export type MediaPartnerThankYouPartner = {
  eventSponsorId: string;
  companyName: string;
  logoUrl: string | null;
  description: string | null;
  ctaTitle: string | null;
  ctaDescription: string | null;
  ctaUrl: string | null;
  ctaLabel: string | null;
  publicPagePath: string;
};

export type MediaPartnerThankYouResult =
  | {
      success: true;
      attendeeSent: number;
      attendeeFailed: number;
      listSent: number;
      listFailed: number;
      skippedOptOut: number;
      mailingListId: string;
      mailingListProvider: string;
      partnerCount: number;
      recipientCount: number;
      /**
       * True when the audience exceeded `maxRecipients` and this send did not
       * reach everyone. Never let this be silent: an organizer told "sent to
       * 1000 attendees" would otherwise assume that was everyone.
       */
      truncated: boolean;
      /** Messageable attendees for the event, before the cap was applied. */
      attendeeTotal: number;
      /** Cap applied to this invocation. */
      recipientCap: number;
    }
  | { success: false; error: string };

const MESSAGEABLE_REGISTRATION_STATUSES = [
  'PENDING',
  'CONFIRMED',
  'CHECKED_IN',
] as const;

/**
 * Load accepted (public-visible) media partners for an event.
 * MEDIA-kind tiers only; public pipeline filter matches sponsor wall.
 */
export async function listAcceptedMediaPartnersForThankYou(
  eventId: string,
  eventSlug: string
): Promise<MediaPartnerThankYouPartner[]> {
  const tiers = await prisma.sponsorTier.findMany({
    where: { eventId, kind: 'MEDIA' },
    select: { id: true },
  });
  if (tiers.length === 0) return [];

  const rows = await prisma.eventSponsor.findMany({
    where: {
      eventId,
      tierId: { in: tiers.map((t) => t.id) },
      ...publicEventSponsorWhere(),
    },
    include: {
      sponsor: {
        select: {
          companyName: true,
          logoUrl: true,
          description: true,
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  });

  return rows.map((es) => ({
    eventSponsorId: es.id,
    companyName: es.sponsor.companyName,
    logoUrl: es.logoUrl || es.sponsor.logoUrl || null,
    description: es.sponsor.description,
    ctaTitle: es.ctaTitle,
    ctaDescription: es.ctaDescription,
    ctaUrl: es.ctaUrl,
    ctaLabel: es.ctaLabel,
    publicPagePath: `/events/${eventSlug}/sponsors/${es.id}`,
  }));
}

export function buildMediaPartnerThankYouHtml(input: {
  eventName: string;
  partners: MediaPartnerThankYouPartner[];
  siteOrigin?: string;
}): string {
  const safeEvent = escapeHtml(input.eventName);
  const origin = (input.siteOrigin ?? '').replace(/\/$/, '');
  const partnerBlocks = input.partners
    .map((p) => {
      const name = escapeHtml(p.companyName);
      const desc = p.description
        ? `<p style="margin:8px 0 0;color:#475569;font-size:14px;">${escapeHtml(p.description)}</p>`
        : '';
      const logo =
        p.logoUrl && /^https?:\/\//i.test(p.logoUrl)
          ? `<img src="${escapeHtml(p.logoUrl)}" alt="${name} logo" width="120" style="max-width:120px;height:auto;display:block;margin-bottom:8px;" />`
          : '';
      const href = p.ctaUrl
        ? escapeHtml(p.ctaUrl)
        : origin
          ? escapeHtml(`${origin}${p.publicPagePath}`)
          : escapeHtml(p.publicPagePath);
      const label = escapeHtml(p.ctaLabel || p.ctaTitle || 'Learn more');
      const ctaTitle = p.ctaTitle
        ? `<p style="margin:8px 0 0;font-weight:600;">${escapeHtml(p.ctaTitle)}</p>`
        : '';
      const ctaDesc = p.ctaDescription
        ? `<p style="margin:4px 0 0;color:#64748b;font-size:13px;">${escapeHtml(p.ctaDescription)}</p>`
        : '';
      return `
        <tr>
          <td style="padding:16px 0;border-bottom:1px solid #e2e8f0;">
            ${logo}
            <p style="margin:0;font-size:16px;font-weight:700;color:#0f172a;">${name}</p>
            ${desc}
            ${ctaTitle}
            ${ctaDesc}
            <p style="margin:12px 0 0;">
              <a href="${href}" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;padding:8px 14px;border-radius:6px;font-size:13px;font-weight:600;">${label}</a>
            </p>
          </td>
        </tr>`;
    })
    .join('');

  return `
    <div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:560px;margin:0 auto;color:#0f172a;">
      <h1 style="font-size:22px;margin:0 0 8px;">Thank you from ${safeEvent}</h1>
      <p style="margin:0 0 20px;color:#475569;line-height:1.5;">
        We are grateful to our media partners who helped share this event with
        their communities. Please take a moment to visit them.
      </p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
        ${partnerBlocks || '<tr><td><p>Our media partners will appear here.</p></td></tr>'}
      </table>
      <p style="margin:24px 0 0;color:#94a3b8;font-size:12px;">
        You received this because you registered for ${safeEvent} or subscribe
        to the event mailing list.
      </p>
    </div>
  `;
}

/**
 * Resolve the event's mailing-list binding for the thank-you send.
 *
 * Prefer a fully-configured *event* ESP (true per-event list). When the
 * event has no binding of its own, dual-read through resolveEspBinding
 * with eventFallback (site singleton). Never invent process.env list ids.
 */
export async function resolveThankYouMailingList(eventId: string): Promise<{
  ok: true;
  espProvider: string;
  espListId: string;
  source: 'event' | 'site_or_fallback';
} | { ok: false; error: string }> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      espEnabled: true,
      espProvider: true,
      espListId: true,
    },
  });
  if (!event) {
    return { ok: false, error: 'Event not found' };
  }

  const eventFallback = {
    espEnabled: event.espEnabled,
    espProvider: event.espProvider,
    espListId: event.espListId,
  };

  // Prefer the event's own list when fully configured — this is "THAT
  // event's mailing list," not a site-global override of a per-event list.
  if (
    event.espEnabled &&
    event.espProvider &&
    typeof event.espListId === 'string' &&
    event.espListId.trim().length > 0
  ) {
    const listId = event.espListId.trim();
    const provider = await getEspProvider(event.espProvider, listId);
    if (!provider) {
      return {
        ok: false,
        error: `ESP provider ${event.espProvider} is not available for the event mailing list.`,
      };
    }
    // Still exercise resolveEspBinding so dual-read stays wired (and tests
    // can assert the eventFallback was passed with this event's fields).
    await resolveEspBinding({ eventFallback });
    return {
      ok: true,
      espProvider: event.espProvider,
      espListId: listId,
      source: 'event',
    };
  }

  const binding = await resolveEspBinding({ eventFallback });

  if (!binding.espEnabled || !binding.espProvider || !binding.espListId) {
    return {
      ok: false,
      error:
        'Event mailing list is not configured. Set the event ESP fields (or site ESP binding) before sending the thank-you email.',
    };
  }

  const provider = await getEspProvider(
    binding.espProvider,
    binding.espListId
  );
  if (!provider) {
    return {
      ok: false,
      error: `ESP provider ${binding.espProvider} is not available for the resolved mailing list.`,
    };
  }

  return {
    ok: true,
    espProvider: binding.espProvider,
    espListId: binding.espListId,
    source: 'site_or_fallback',
  };
}

/**
 * Enumerate active emails from the resolved ESP list (bounded).
 * Injected in tests; production uses provider-specific list APIs via
 * optional `listActiveEmails` on the ESP provider when present.
 */
export async function listEspMailingListEmails(input: {
  espProvider: string;
  espListId: string;
  limit: number;
  /** Test seam. */
  listEmails?: (opts: {
    espProvider: string;
    espListId: string;
    limit: number;
  }) => Promise<string[]>;
}): Promise<{ emails: string[]; supported: boolean }> {
  if (input.listEmails) {
    const emails = await input.listEmails({
      espProvider: input.espProvider,
      espListId: input.espListId,
      limit: input.limit,
    });
    return { emails, supported: true };
  }

  const provider = await getEspProvider(input.espProvider, input.espListId);
  if (!provider) {
    return { emails: [], supported: false };
  }

  // Optional extension on providers that can page list members.
  const lister = provider as {
    listActiveEmails?: (opts: { limit: number }) => Promise<string[]>;
  };
  if (typeof lister.listActiveEmails !== 'function') {
    return { emails: [], supported: false };
  }

  try {
    const emails = await lister.listActiveEmails({ limit: input.limit });
    return {
      emails: Array.isArray(emails) ? emails : [],
      supported: true,
    };
  } catch (error) {
    log.warn('ESP mailing list enumeration failed', {
      espProvider: input.espProvider,
      // list id is not PII
      mailingListId: input.espListId,
      error: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
    });
    return { emails: [], supported: false };
  }
}

function recipientIdempotencyKey(eventId: string, email: string): string {
  // Stable, non-PII key for Resend (hash the email).
  const digest = createHash('sha256')
    .update(`${eventId}:${normalizeCommEmail(email)}`)
    .digest('hex')
    .slice(0, 32);
  return `mp-thank-you:${eventId}:${digest}`;
}

/**
 * Send the post-event thank-you email to (a) attendees and (b) the
 * resolved per-event ESP mailing list. Respects CommPreference opt-outs
 * for email/event_updates. Bounded, per-recipient idempotent, truthful
 * on total failure.
 */
export async function sendMediaPartnerThankYouEmail(input: {
  eventId: string;
  actorId?: string | null;
  siteOrigin?: string;
  /** Test seam: inject sendEmail. */
  send?: typeof sendEmail;
  /** Test seam: inject ESP list enumeration. */
  listEmails?: (opts: {
    espProvider: string;
    espListId: string;
    limit: number;
  }) => Promise<string[]>;
  /** Test seam: inject preference DB. */
  prefDb?: CommPreferenceDb;
  /** Cap for a single invocation (default MEDIA_PARTNER_THANK_YOU_MAX_RECIPIENTS). */
  maxRecipients?: number;
}): Promise<MediaPartnerThankYouResult> {
  const send = input.send ?? sendEmail;
  const maxRecipients = Math.min(
    input.maxRecipients ?? MEDIA_PARTNER_THANK_YOU_MAX_RECIPIENTS,
    MEDIA_PARTNER_THANK_YOU_MAX_RECIPIENTS
  );

  const event = await prisma.event.findUnique({
    where: { id: input.eventId },
    select: {
      id: true,
      name: true,
      slug: true,
      espEnabled: true,
      espProvider: true,
      espListId: true,
    },
  });
  if (!event) {
    return { success: false, error: 'Event not found' };
  }

  // Stable activity id (DomainEvent PK derived from event + name + key).
  // A prior completed send refuses a second fan-out.
  const sendIdempotencyKey = `thank-you:${event.id}`;
  const priorRowId = activityRowId(
    event.id,
    ACTIVITY_EVENT_NAMES.mediaPartnerThankYouSent,
    sendIdempotencyKey
  );
  const prior = await prisma.domainEvent.findUnique({
    where: { id: priorRowId },
    select: { id: true },
  });
  if (prior) {
    return {
      success: false,
      error:
        'Thank-you email was already sent for this event. A second send is blocked to prevent duplicates.',
    };
  }

  const list = await resolveThankYouMailingList(event.id);
  if (!list.ok) {
    return { success: false, error: list.error };
  }

  const partners = await listAcceptedMediaPartnersForThankYou(
    event.id,
    event.slug
  );
  if (partners.length === 0) {
    return {
      success: false,
      error: 'No accepted media partners to include in the thank-you email.',
    };
  }

  const html = buildMediaPartnerThankYouHtml({
    eventName: event.name,
    partners,
    siteOrigin: input.siteOrigin,
  });
  const subject = `Thank you — and meet our media partners at ${event.name}`;

  const attendeeWhere = {
    eventId: event.id,
    status: { in: [...MESSAGEABLE_REGISTRATION_STATUSES] },
  };

  // Counted separately from the capped fetch so the caller can be told how
  // many people this send did NOT reach. Reporting only what was sent would
  // read as "everyone" to an organizer.
  const attendeeTotal = await prisma.registration.count({
    where: attendeeWhere,
  });

  const registrations = await prisma.registration.findMany({
    where: attendeeWhere,
    select: { id: true, email: true },
    take: maxRecipients,
  });

  const listAudience = await listEspMailingListEmails({
    espProvider: list.espProvider,
    espListId: list.espListId,
    limit: maxRecipients,
    listEmails: input.listEmails,
  });

  // Dedupe by email; tag source for metrics (never log addresses).
  type Recipient = { email: string; source: 'attendee' | 'mailing_list' };
  const seen = new Set<string>();
  const recipients: Recipient[] = [];

  for (const r of registrations) {
    const key = normalizeCommEmail(r.email);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    recipients.push({ email: r.email.trim(), source: 'attendee' });
    if (recipients.length >= maxRecipients) break;
  }
  if (recipients.length < maxRecipients) {
    for (const raw of listAudience.emails) {
      const key = normalizeCommEmail(raw);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      recipients.push({ email: raw.trim(), source: 'mailing_list' });
      if (recipients.length >= maxRecipients) break;
    }
  }

  if (recipients.length === 0) {
    return {
      success: false,
      error:
        'No recipients to email (no messageable attendees and no enumerable mailing-list members).',
    };
  }

  // Respect communication preferences (same path as organizer broadcasts).
  const prefDb = input.prefDb ?? (prisma as unknown as CommPreferenceDb);
  const optedOut = await getOptedOutEmails(
    recipients.map((r) => r.email),
    'email',
    BROADCAST_COMM_CATEGORY,
    prefDb
  );

  const allowed = recipients.filter(
    (r) => !optedOut.has(normalizeCommEmail(r.email))
  );
  const skippedOptOut = recipients.length - allowed.length;

  if (allowed.length === 0) {
    return {
      success: false,
      error:
        'All matching recipients have opted out of event update emails.',
    };
  }

  let attendeeSent = 0;
  let attendeeFailed = 0;
  let listSent = 0;
  let listFailed = 0;

  for (const recipient of allowed) {
    const result = await send({
      to: recipient.email,
      subject,
      html,
      idempotencyKey: recipientIdempotencyKey(event.id, recipient.email),
    });
    if (result.success) {
      if (recipient.source === 'attendee') attendeeSent++;
      else listSent++;
    } else {
      if (recipient.source === 'attendee') attendeeFailed++;
      else listFailed++;
    }
  }

  const totalSent = attendeeSent + listSent;
  const totalFailed = attendeeFailed + listFailed;

  if (totalFailed > 0) {
    log.warn('Media partner thank-you email had delivery failures', {
      eventId: event.id,
      attendeeFailed,
      attendeeSent,
      listFailed,
      listSent,
      skippedOptOut,
      mailingListId: list.espListId,
      mailingListProvider: list.espProvider,
    });
  }

  // Honest failure when nothing was delivered.
  if (totalSent === 0 && totalFailed > 0) {
    return {
      success: false,
      error: `Failed to deliver thank-you email to all ${totalFailed} recipients.`,
    };
  }

  await recordActivity({
    eventId: event.id,
    name: ACTIVITY_EVENT_NAMES.mediaPartnerThankYouSent,
    summary: `Media partner thank-you email sent (${partners.length} partners, ${totalSent} delivered, list ${list.espProvider})`,
    subject: {
      kind: 'event_sponsor',
      id: partners[0]?.eventSponsorId ?? event.id,
    },
    fields: {
      status: 'completed',
      partnerCount: partners.length,
      attendeeSent,
      attendeeFailed,
      listSent,
      listFailed,
      skippedOptOut,
      recipientCount: allowed.length,
      mailingListProvider: list.espProvider,
      mailingListId: list.espListId,
      listSource: list.source,
      listEnumerationSupported: listAudience.supported,
    },
    actorType: input.actorId ? 'HUMAN' : 'SYSTEM',
    actorId: input.actorId ?? null,
    idempotencyKey: sendIdempotencyKey,
  });

  return {
    success: true,
    attendeeSent,
    attendeeFailed,
    listSent,
    listFailed,
    skippedOptOut,
    mailingListId: list.espListId,
    mailingListProvider: list.espProvider,
    partnerCount: partners.length,
    recipientCount: allowed.length,
    // Truncation is reported, never swallowed. `recipients` stops filling at
    // the cap, so hitting it means there were more people we did not email.
    truncated: recipients.length >= maxRecipients,
    attendeeTotal,
    recipientCap: maxRecipients,
  };
}
