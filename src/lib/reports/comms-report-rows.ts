/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure aggregation for communications reports (#463).
 * No Prisma / server-only imports — unit-testable.
 */

import {
  CATEGORY_LABELS,
  CHANNEL_LABELS,
  COMM_CATEGORIES,
  evaluateCanSend,
  normalizeCommEmail,
  type CommCategory,
  type CommChannel,
} from "@/lib/comm-preferences";
import type { ReportRow } from "./types";

/** Delivery statuses that count as a successful send/delivery. */
export const BROADCAST_SUCCESS_STATUSES = new Set([
  "SENT",
  "DELIVERED",
  "OPENED",
  "CLICKED",
]);

/** Failure / bounce statuses on BroadcastRecipient. */
export const BROADCAST_FAIL_STATUSES = new Set(["FAILED", "BOUNCED"]);

/** Statuses that imply the message was opened (opens ≥ clicks). */
export const BROADCAST_OPEN_STATUSES = new Set(["OPENED", "CLICKED"]);

/** Statuses that imply a click. */
export const BROADCAST_CLICK_STATUSES = new Set(["CLICKED"]);

const OPT_OUT_ERROR_RE =
  /\b(stop|unsubscribe|opt[\s-]?out|opted[\s-]?out)\b/i;

/** Channels that opt-in health reports on (not push). */
export const OPT_IN_CHANNELS = ["email", "sms"] as const satisfies readonly CommChannel[];

export type BroadcastRollup = {
  id: string;
  channel: string;
  subject: string | null;
  audienceLabel: string;
  recipientCount: number;
  emailSent: number;
  smsSent: number;
  failedCount: number;
  status: string;
  sentAt: Date | null;
  createdAt: Date;
};

export type RecipientOutcome = {
  broadcastId: string;
  channel: string;
  status: string;
  error: string | null;
};

export type RecipientAgg = {
  emailSent: number;
  emailFailed: number;
  emailBounced: number;
  emailOpened: number;
  emailClicked: number;
  smsSent: number;
  smsFailed: number;
  smsBounced: number;
  optOutAttributed: number;
  hasRows: boolean;
};

export function emptyRecipientAgg(): RecipientAgg {
  return {
    emailSent: 0,
    emailFailed: 0,
    emailBounced: 0,
    emailOpened: 0,
    emailClicked: 0,
    smsSent: 0,
    smsFailed: 0,
    smsBounced: 0,
    optOutAttributed: 0,
    hasRows: false,
  };
}

/** Fold recipient rows into per-broadcast channel counters. */
export function aggregateRecipientOutcomes(
  broadcastIds: string[],
  recipients: RecipientOutcome[]
): Map<string, RecipientAgg> {
  const byBroadcast = new Map<string, RecipientAgg>();
  for (const id of broadcastIds) {
    byBroadcast.set(id, emptyRecipientAgg());
  }

  for (const row of recipients) {
    const agg = byBroadcast.get(row.broadcastId) ?? emptyRecipientAgg();
    agg.hasRows = true;
    const isEmail = row.channel === "EMAIL";
    const isSms = row.channel === "SMS";

    if (BROADCAST_SUCCESS_STATUSES.has(row.status)) {
      if (isEmail) agg.emailSent += 1;
      if (isSms) agg.smsSent += 1;
    } else if (row.status === "BOUNCED") {
      if (isEmail) agg.emailBounced += 1;
      if (isSms) agg.smsBounced += 1;
      if (isEmail) agg.emailFailed += 1;
      if (isSms) agg.smsFailed += 1;
    } else if (BROADCAST_FAIL_STATUSES.has(row.status)) {
      if (isEmail) agg.emailFailed += 1;
      if (isSms) agg.smsFailed += 1;
      if (row.error && OPT_OUT_ERROR_RE.test(row.error)) {
        agg.optOutAttributed += 1;
      }
    }

    if (isEmail && BROADCAST_OPEN_STATUSES.has(row.status)) {
      agg.emailOpened += 1;
    }
    if (isEmail && BROADCAST_CLICK_STATUSES.has(row.status)) {
      agg.emailClicked += 1;
    }

    byBroadcast.set(row.broadcastId, agg);
  }

  return byBroadcast;
}

export function formatPct(numerator: number, denominator: number): string {
  if (denominator <= 0) return "—";
  return `${Math.round((numerator / denominator) * 100)}%`;
}

/**
 * Build one report row per broadcast. Uses recipient-level status when rows
 * exist; otherwise falls back to Broadcast rollup counters.
 */
export function buildBroadcastPerformanceRows(
  broadcasts: BroadcastRollup[],
  recipients: RecipientOutcome[],
  formatDateTime: (date: Date | null | undefined) => string
): ReportRow[] {
  const byBroadcast = aggregateRecipientOutcomes(
    broadcasts.map((b) => b.id),
    recipients
  );

  return broadcasts.map((b) => {
    const agg = byBroadcast.get(b.id) ?? emptyRecipientAgg();
    const emailSent = agg.hasRows ? agg.emailSent : b.emailSent;
    const smsSent = agg.hasRows ? agg.smsSent : b.smsSent;

    let emailFailed = 0;
    let smsFailed = 0;
    let failedTotal = b.failedCount;
    let emailBounced = 0;
    let smsBounced = 0;
    let emailOpened = 0;
    let emailClicked = 0;
    let optOutAttributed = 0;

    if (agg.hasRows) {
      emailFailed = agg.emailFailed;
      smsFailed = agg.smsFailed;
      failedTotal = emailFailed + smsFailed;
      emailBounced = agg.emailBounced;
      smsBounced = agg.smsBounced;
      emailOpened = agg.emailOpened;
      emailClicked = agg.emailClicked;
      optOutAttributed = agg.optOutAttributed;
    } else if (b.channel === "EMAIL") {
      emailFailed = b.failedCount;
    } else if (b.channel === "SMS") {
      smsFailed = b.failedCount;
    }

    const label =
      b.subject?.trim() ||
      (b.channel === "SMS" ? "(SMS broadcast)" : "(no subject)");

    const emailTracked = emailSent + emailFailed;
    const openRate = formatPct(emailOpened, emailSent);
    const clickRate = formatPct(emailClicked, emailSent);
    const bounceRate = formatPct(emailBounced + smsBounced, emailTracked + smsSent + smsFailed);

    return {
      __rowId: b.id,
      sentAt: formatDateTime(b.sentAt),
      subject: label,
      channel: b.channel,
      status: b.status,
      audience: b.audienceLabel,
      audienceSize: b.recipientCount,
      emailSent,
      emailFailed,
      emailBounced,
      emailOpened,
      emailClicked,
      openRate,
      clickRate,
      smsSent,
      smsFailed,
      smsBounced,
      failedTotal,
      bounceRate,
      optOutAttributed,
      createdAt: formatDateTime(b.createdAt),
    };
  });
}

// ─── Opt-in health ─────────────────────────────────────────

export type OptInPerson = {
  email: string;
  hasPhone: boolean;
  smsConsent: boolean;
};

export type OptInPref = {
  email: string;
  channel: string;
  category: string;
  optedIn: boolean;
};

export type ChannelBounceStats = {
  email: { bounced: number; attempted: number };
  sms: { bounced: number; attempted: number };
};

export function emptyChannelBounceStats(): ChannelBounceStats {
  return {
    email: { bounced: 0, attempted: 0 },
    sms: { bounced: 0, attempted: 0 },
  };
}

/** Event-level bounce rates from all BroadcastRecipient rows for the event. */
export function aggregateChannelBounces(
  recipients: Array<{ channel: string; status: string }>
): ChannelBounceStats {
  const stats = emptyChannelBounceStats();
  for (const row of recipients) {
    const key = row.channel === "SMS" ? "sms" : row.channel === "EMAIL" ? "email" : null;
    if (!key) continue;
    const terminal =
      BROADCAST_SUCCESS_STATUSES.has(row.status) ||
      BROADCAST_FAIL_STATUSES.has(row.status);
    if (!terminal) continue;
    stats[key].attempted += 1;
    if (row.status === "BOUNCED") {
      stats[key].bounced += 1;
    }
  }
  return stats;
}

/**
 * Deduplicate registrations into people keyed by normalized email.
 * Multiple tickets for the same email collapse to one contact path.
 */
export function buildOptInPeople(
  registrations: Array<{
    email: string;
    phone: string | null;
    smsConsent: boolean | null;
  }>,
  hasValidPhone: (phone: string | null) => boolean
): Map<string, OptInPerson> {
  const people = new Map<string, OptInPerson>();
  for (const reg of registrations) {
    const email = normalizeCommEmail(reg.email);
    if (!email) continue;
    const hasPhone = hasValidPhone(reg.phone);
    const smsConsent = reg.smsConsent === true;
    const existing = people.get(email);
    if (!existing) {
      people.set(email, { email, hasPhone, smsConsent });
    } else {
      existing.hasPhone = existing.hasPhone || hasPhone;
      existing.smsConsent = existing.smsConsent || smsConsent;
    }
  }
  return people;
}

function prefKey(
  email: string,
  channel: CommChannel,
  category: CommCategory
): string {
  return `${email}|${channel}|${category}`;
}

/**
 * Aggregate opt-in health: one row per channel × category.
 * Prefer aggregates only — no contact-level PII in output.
 */
export function buildOptInHealthRows(input: {
  people: Map<string, OptInPerson>;
  prefs: OptInPref[];
  bounceStats: ChannelBounceStats;
  channelFilter?: string;
  categoryFilter?: string;
}): ReportRow[] {
  const channels = OPT_IN_CHANNELS.filter(
    (c) => !input.channelFilter || c === input.channelFilter
  );
  const categories = COMM_CATEGORIES.filter(
    (c) => !input.categoryFilter || c === input.categoryFilter
  );

  const prefMap = new Map<string, boolean>();
  for (const row of input.prefs) {
    const email = normalizeCommEmail(row.email);
    if (
      !(OPT_IN_CHANNELS as readonly string[]).includes(row.channel) ||
      !(COMM_CATEGORIES as readonly string[]).includes(row.category)
    ) {
      continue;
    }
    prefMap.set(
      prefKey(email, row.channel as CommChannel, row.category as CommCategory),
      row.optedIn
    );
  }

  const attendeeCount = input.people.size;
  if (attendeeCount === 0) return [];

  const rows: ReportRow[] = [];

  for (const channel of channels) {
    const bounce =
      channel === "email" ? input.bounceStats.email : input.bounceStats.sms;
    const bounceRate = formatPct(bounce.bounced, bounce.attempted);

    for (const category of categories) {
      let withContact = 0;
      let reachable = 0;
      let optedOut = 0;
      let missingContact = 0;
      let explicitPrefs = 0;
      let defaulting = 0;

      for (const person of input.people.values()) {
        const hasContactPath =
          channel === "email" ? true : person.hasPhone && person.smsConsent;

        if (!hasContactPath) {
          missingContact += 1;
          continue;
        }
        withContact += 1;

        const key = prefKey(person.email, channel, category);
        const stored = prefMap.has(key) ? prefMap.get(key)! : null;
        if (stored === null) {
          defaulting += 1;
        } else {
          explicitPrefs += 1;
        }

        if (evaluateCanSend(category, stored)) {
          reachable += 1;
        } else {
          optedOut += 1;
        }
      }

      rows.push({
        __rowId: `${channel}:${category}`,
        channel: CHANNEL_LABELS[channel],
        category: CATEGORY_LABELS[category],
        attendees: attendeeCount,
        withContact,
        reachable,
        optedOut,
        missingContact,
        optInRate: formatPct(reachable, attendeeCount),
        optOutRate: formatPct(optedOut, attendeeCount),
        bounceRate,
        explicitPrefs,
        defaulting,
      });
    }
  }

  return rows;
}
