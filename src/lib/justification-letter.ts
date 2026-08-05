/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * "Convince Your Boss" letter composer (#1062).
 *
 * Pure, dependency-light, no I/O — the entire letter is deterministic template
 * composition. Deliberately NOT an LLM call: the letter must be free per
 * render, instant, indexable, independent of whether the event has the agent
 * enabled, and structurally incapable of inventing a fact about someone's
 * event.
 *
 * Division of responsibility:
 * - FACTS (dates, venue, price, early-bird deadline) come from Event +
 *   TicketType at render time, so they cannot go stale.
 * - PERSUASION (value bullets, ROI assumptions) comes from
 *   EventJustificationConfig, which the organizer edits.
 *
 * Output is plain text. It is copied to the clipboard or handed to a `mailto:`
 * URL, never injected as HTML, so there is no markup to escape here. Organizer
 * copy that reaches the page is rendered through React, which escapes it.
 *
 * Omission over placeholders: any block whose inputs are missing is dropped
 * whole. The letter never renders "[TBD]" or a zeroed number.
 */

import { centsToDollars } from '@/lib/ticket-price';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type JustificationVenueFacts = {
  name: string;
  city: string;
  state: string;
};

export type JustificationEventFacts = {
  name: string;
  startDate: Date;
  endDate: Date | null;
  /** IANA zone. Dates are formatted here, never in the server's local zone. */
  timezone: string;
  websiteUrl: string | null;
  supportEmail: string | null;
  venue: JustificationVenueFacts | null;
};

export type JustificationTicketFacts = {
  name: string;
  /** Integer cents, matching TicketType.price. */
  price: number;
  saleEndsAt: Date | null;
};

/** Config after defaults are applied — every field is resolved. */
export type ResolvedJustificationConfig = {
  valueBullets: string[];
  roiHourlyRate: number | null;
  roiHoursSavedPerWeek: number | null;
  showRoiMath: boolean;
  showKnowledgeShare: boolean;
  receiptLine: string | null;
  introOverride: string | null;
  closingOverride: string | null;
};

export type JustificationFormInput = {
  attendeeName: string;
  role: string;
  managerName: string;
  /** "what I'd bring back" — optional, free text. */
  goal: string;
};

export type ComposeJustificationLetterInput = {
  event: JustificationEventFacts;
  ticket: JustificationTicketFacts | null;
  config: ResolvedJustificationConfig;
  form: JustificationFormInput;
  /** Injectable for deterministic tests. Defaults to now at call time. */
  now?: Date;
};

export type ComposedLetter = {
  subject: string;
  body: string;
};

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

export const MAX_VALUE_BULLETS = 5;

/**
 * Used when an organizer enables the page but writes nothing. An event that
 * opts in with zero configuration still produces a complete, sendable letter.
 */
export const DEFAULT_VALUE_BULLETS: readonly string[] = [
  'I come back with specific, applicable takeaways — not just notes.',
  'Direct access to practitioners solving the problems we are working on.',
  'I will share what I learn with the team, so the ticket trains more than one person.',
];

/** Placeholders shown in the preview before the reader fills the form in. */
export const ATTENDEE_NAME_PLACEHOLDER = '[Your name]';
export const MANAGER_NAME_PLACEHOLDER = '[Manager name]';

// ---------------------------------------------------------------------------
// Parsing / resolution
// ---------------------------------------------------------------------------

/**
 * Normalize the `valueBullets` Json column into clean strings. Tolerates null,
 * non-arrays, and non-string members because the column is Json and older rows
 * are not guaranteed to match today's shape.
 */
export function parseValueBullets(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .slice(0, MAX_VALUE_BULLETS);
}

/** Config row (or null) + event fallbacks → fully resolved config. */
export function resolveJustificationConfig(
  config: {
    valueBullets?: unknown;
    roiHourlyRate?: number | null;
    roiHoursSavedPerWeek?: number | null;
    showRoiMath?: boolean | null;
    showKnowledgeShare?: boolean | null;
    receiptLine?: string | null;
    introOverride?: string | null;
    closingOverride?: string | null;
  } | null,
  event: Pick<JustificationEventFacts, 'supportEmail'>
): ResolvedJustificationConfig {
  const bullets = parseValueBullets(config?.valueBullets);
  const trimmed = (value: string | null | undefined) => {
    const t = (value ?? '').trim();
    return t.length > 0 ? t : null;
  };

  const receiptLine =
    trimmed(config?.receiptLine) ??
    (event.supportEmail
      ? `The organizers provide a receipt formatted for expense reports — email ${event.supportEmail}.`
      : null);

  return {
    valueBullets: bullets.length > 0 ? bullets : [...DEFAULT_VALUE_BULLETS],
    roiHourlyRate: positiveIntOrNull(config?.roiHourlyRate),
    roiHoursSavedPerWeek: positiveIntOrNull(config?.roiHoursSavedPerWeek),
    showRoiMath: config?.showRoiMath ?? true,
    showKnowledgeShare: config?.showKnowledgeShare ?? true,
    receiptLine,
    introOverride: trimmed(config?.introOverride),
    closingOverride: trimmed(config?.closingOverride),
  };
}

function positiveIntOrNull(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return rounded > 0 ? rounded : null;
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

/** "Monday, November 16, 2026" in the EVENT's timezone, never the server's. */
export function formatLetterDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone,
  }).format(date);
}

/** "March 3, 2027" — no weekday; used for sale deadlines. */
export function formatDeadlineDate(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone,
  }).format(date);
}

/**
 * Whole dollars read better in a letter than "$297.00", but cents must survive
 * when a price actually has them.
 */
export function formatLetterPrice(cents: number): string {
  const dollars = centsToDollars(cents);
  return Number.isInteger(dollars)
    ? `$${dollars.toLocaleString('en-US')}`
    : `$${dollars.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;
}

/** Single day → one date. Multi-day → a range. */
export function formatEventDateRange(
  event: Pick<JustificationEventFacts, 'startDate' | 'endDate' | 'timezone'>
): string {
  const start = formatLetterDate(event.startDate, event.timezone);
  if (!event.endDate) return start;

  const sameDay =
    formatDeadlineDate(event.startDate, event.timezone) ===
    formatDeadlineDate(event.endDate, event.timezone);
  if (sameDay) return start;

  return `${start} through ${formatLetterDate(event.endDate, event.timezone)}`;
}

/** "Atlanta Tech Village in Atlanta, GA" / "Atlanta, GA" / null. */
export function formatVenuePhrase(
  venue: JustificationVenueFacts | null
): string | null {
  if (!venue) return null;
  const city = [venue.city, venue.state].filter(Boolean).join(', ');
  if (!venue.name) return city || null;
  return city ? `${venue.name} in ${city}` : venue.name;
}

function pluralHours(count: number): string {
  return count === 1 ? '1 hour' : `${count.toLocaleString('en-US')} hours`;
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

export function composeJustificationSubject(
  event: Pick<JustificationEventFacts, 'name'>
): string {
  return `Professional development request — ${event.name}`;
}

/**
 * Build the letter. Blocks whose inputs are absent are omitted entirely; the
 * result never contains a placeholder number or an empty section header.
 */
export function composeJustificationLetter(
  input: ComposeJustificationLetterInput
): ComposedLetter {
  const { event, ticket, config, form } = input;
  const now = input.now ?? new Date();

  const attendeeName = form.attendeeName.trim() || ATTENDEE_NAME_PLACEHOLDER;
  const managerName = form.managerName.trim() || MANAGER_NAME_PLACEHOLDER;
  const role = form.role.trim();
  const goal = form.goal.trim();

  const paragraphs: string[] = [];

  paragraphs.push(`Hi ${managerName},`);

  // --- Opening: the ask, with the facts ------------------------------------
  if (config.introOverride) {
    paragraphs.push(config.introOverride);
  } else {
    const when = formatEventDateRange(event);
    const where = formatVenuePhrase(event.venue);
    const priceClause = ticket
      ? ` The ${ticket.name} ticket is ${formatLetterPrice(ticket.price)}.`
      : '';

    paragraphs.push(
      `I'd like approval to attend ${event.name} on ${when}${
        where ? ` at ${where}` : ''
      }.${priceClause} It fits within a professional development budget.`
    );
  }

  // --- What the org gets ---------------------------------------------------
  if (role) {
    paragraphs.push(
      `As ${indefiniteArticle(role)} ${role}, here is what I expect us to get out of it:`
    );
  } else {
    paragraphs.push('Here is what I expect us to get out of it:');
  }
  paragraphs.push(config.valueBullets.map((b) => `- ${b}`).join('\n'));

  // --- The attendee's own stated goal --------------------------------------
  if (goal) {
    // Phrased so the goal keeps the capitalization the attendee typed. Trying
    // to downcase it mid-sentence either mangles acronyms ("aI agents") or
    // leaves articles capitalized ("with A rollout plan") — a colon sidesteps
    // the whole class of bug.
    paragraphs.push(
      `Specifically, what I want to bring back: ${ensureTerminalPunctuation(goal)}`
    );
  }

  // --- ROI math: only when BOTH inputs exist -------------------------------
  if (config.showRoiMath && config.roiHourlyRate && config.roiHoursSavedPerWeek) {
    const hoursPerYear = config.roiHoursSavedPerWeek * 52;
    const annualValue = hoursPerYear * config.roiHourlyRate;
    const costClause = ticket
      ? ` against a ${formatLetterPrice(ticket.price)} ticket`
      : '';
    paragraphs.push(
      `On cost: if this saves me ${pluralHours(
        config.roiHoursSavedPerWeek
      )} a week, that is about ${pluralHours(
        hoursPerYear
      )} a year — roughly $${annualValue.toLocaleString(
        'en-US'
      )} at ${articleForAmount(
        config.roiHourlyRate
      )} $${config.roiHourlyRate.toLocaleString(
        'en-US'
      )}/hour loaded rate${costClause}.`
    );
  }

  // --- Knowledge share -----------------------------------------------------
  if (config.showKnowledgeShare) {
    paragraphs.push(
      'I will also run a short debrief for the team afterward and write up what I learn, so the ticket covers more than one person.'
    );
  }

  // --- Deadline urgency: computed, never asserted --------------------------
  if (ticket?.saleEndsAt && ticket.saleEndsAt.getTime() > now.getTime()) {
    paragraphs.push(
      `${ticket.name} pricing ends ${formatDeadlineDate(
        ticket.saleEndsAt,
        event.timezone
      )}, so I would like to register before then to hold the lower rate.`
    );
  }

  // --- Receipt / close -----------------------------------------------------
  if (config.receiptLine) paragraphs.push(config.receiptLine);

  if (config.closingOverride) {
    paragraphs.push(config.closingOverride);
  } else if (event.websiteUrl) {
    paragraphs.push(
      `Full details are at ${event.websiteUrl} if you want to look it over. Happy to answer any questions.`
    );
  } else {
    paragraphs.push('Happy to answer any questions.');
  }

  paragraphs.push(`Thanks,\n${attendeeName}`);

  return {
    subject: composeJustificationSubject(event),
    body: paragraphs.join('\n\n'),
  };
}

function indefiniteArticle(word: string): string {
  return /^[aeiou]/i.test(word.trim()) ? 'an' : 'a';
}

/**
 * Article for a spoken dollar amount: "an $85/hour rate", not "a $85/hour
 * rate". Only a leading 8 ("eighty…", "eight…") and the teens 11/18 take
 * "an" — 111 is spoken "one hundred eleven", so it takes "a".
 */
function articleForAmount(amount: number): string {
  if (amount === 11 || amount === 18) return 'an';
  return String(Math.abs(amount)).startsWith('8') ? 'an' : 'a';
}

function ensureTerminalPunctuation(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
