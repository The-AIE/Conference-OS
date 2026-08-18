/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Speaker Card Studio (#1049) — QA and export selection for the existing
 * night-sky renderer at `/api/og/speaker-card`.
 *
 * Cards stay keyed by Session.id (the schema-free speaker identity the OG
 * route already uses). This module does not render pixels; it decides which
 * cards will render badly and which selected cards belong in a bulk export.
 */

import { slugify } from '@/lib/slug';
import {
  buildSpeakerShareUrls,
  resolveSpeakerCardPhotoUrl,
  speakerCardNameFontSize,
  speakerCardTalkTitleFontSize,
} from '@/lib/speaker-share';

/** Matches `speakerCardNameFontSize()` when the name fits the default size. */
export const SPEAKER_CARD_NAME_SIZE_DEFAULT = 32;

/** Matches `speakerCardTalkTitleFontSize()` when the title fits the default. */
export const SPEAKER_CARD_TALK_TITLE_SIZE_DEFAULT = 38;

/**
 * Combined job-title · company line at 19px on the 780px text column.
 * Past this the subtitle wraps under the avatar and looks broken.
 */
export const SPEAKER_CARD_ROLE_LINE_WARN_CHARS = 70;

/** Session types that are not speaker cards (same set as the public directory). */
export const NON_SPEAKER_CARD_SESSION_TYPES = [
  'BREAK',
  'LUNCH',
  'NETWORKING',
] as const;

const NON_SPEAKER_CARD_SESSION_TYPE_SET: ReadonlySet<string> = new Set(
  NON_SPEAKER_CARD_SESSION_TYPES,
);

/** CFP statuses that should already have a scheduled session. */
export const SPEAKER_CARD_CFP_READY_STATUSES = [
  'ACCEPTED',
  'CONFIRMED',
] as const;

const SPEAKER_CARD_CFP_READY_STATUS_SET: ReadonlySet<string> = new Set(
  SPEAKER_CARD_CFP_READY_STATUSES,
);

export type SpeakerCardFindingCode =
  | 'missing_headshot'
  | 'missing_name'
  | 'overlong_name'
  | 'missing_title'
  | 'overlong_title'
  | 'missing_session'
  | 'unpublished';

export type SpeakerCardFindingSeverity = 'fail' | 'warn';

export type SpeakerCardQaStatus = 'pass' | 'warn' | 'fail';

export interface SpeakerCardFinding {
  code: SpeakerCardFindingCode;
  severity: SpeakerCardFindingSeverity;
  message: string;
}

export interface SpeakerCardQaInput {
  speakerName: string | null | undefined;
  speakerTitle: string | null | undefined;
  speakerCompany: string | null | undefined;
  speakerPhoto: string | null | undefined;
  sessionTitle: string | null | undefined;
  sessionId: string | null | undefined;
  isPublished: boolean;
  schedulePublished: boolean;
  publicOrigin: string | null;
}

export interface SpeakerCardStudioRow {
  id: string;
  sessionId: string | null;
  speakerName: string;
  speakerTitle: string;
  sessionTitle: string;
  speakerPhoto: string | null;
  cardImageUrl: string | null;
  downloadName: string;
  isPublished: boolean;
  findings: SpeakerCardFinding[];
  qaStatus: SpeakerCardQaStatus;
}

export interface SpeakerCardExportOptions {
  includeFailing: boolean;
}

export interface SpeakerCardQaReport {
  eventSlug: string;
  generatedAt: string;
  summary: {
    total: number;
    pass: number;
    warn: number;
    fail: number;
  };
  cards: Array<{
    id: string;
    sessionId: string | null;
    speakerName: string;
    sessionTitle: string;
    qaStatus: SpeakerCardQaStatus;
    findings: SpeakerCardFinding[];
    exportable: boolean;
  }>;
}

export function isSpeakerCardSessionType(sessionType: string): boolean {
  return !NON_SPEAKER_CARD_SESSION_TYPE_SET.has(sessionType);
}

export function isSpeakerCardCfpStatus(status: string): boolean {
  return SPEAKER_CARD_CFP_READY_STATUS_SET.has(status);
}

export function speakerCardQaStatus(
  findings: readonly SpeakerCardFinding[],
): SpeakerCardQaStatus {
  if (findings.some((finding) => finding.severity === 'fail')) return 'fail';
  if (findings.length > 0) return 'warn';
  return 'pass';
}

function trimmed(value: string | null | undefined): string {
  return value?.trim() ?? '';
}

/**
 * Data-level QA for one card. Pixel-fit (footer clearance, matte borders,
 * one-line measurement) is not attempted here — the edge renderer cannot
 * measure text, and inventing a second canvas would drift from it.
 */
export function evaluateSpeakerCardQa(
  input: SpeakerCardQaInput,
): SpeakerCardFinding[] {
  const findings: SpeakerCardFinding[] = [];
  const speakerName = trimmed(input.speakerName);
  const sessionTitle = trimmed(input.sessionTitle);
  const sessionId = trimmed(input.sessionId);
  const roleLine = [trimmed(input.speakerTitle), trimmed(input.speakerCompany)]
    .filter(Boolean)
    .join(' · ');
  const photo = trimmed(input.speakerPhoto);

  if (!sessionId || !sessionTitle) {
    findings.push({
      code: 'missing_session',
      severity: 'fail',
      message: sessionId
        ? 'Session title is missing, so the card has nothing to say.'
        : 'This speaker is not on a scheduled session yet.',
    });
  }

  if (!speakerName) {
    findings.push({
      code: 'missing_name',
      severity: 'fail',
      message: 'Speaker name is missing. The card will fall back to “Speaker”.',
    });
  } else if (
    speakerCardNameFontSize(speakerName) < SPEAKER_CARD_NAME_SIZE_DEFAULT
  ) {
    findings.push({
      code: 'overlong_name',
      severity: 'warn',
      message:
        'Name is longer than the roster’s fixed size and will render smaller than the rest of the set.',
    });
  }

  if (!roleLine) {
    findings.push({
      code: 'missing_title',
      severity: 'warn',
      message: 'Job title and organization are both empty.',
    });
  } else if (roleLine.length > SPEAKER_CARD_ROLE_LINE_WARN_CHARS) {
    findings.push({
      code: 'overlong_title',
      severity: 'warn',
      message: 'Job title / organization line is long enough to wrap under the portrait.',
    });
  }

  if (
    sessionTitle &&
    speakerCardTalkTitleFontSize(sessionTitle) <
      SPEAKER_CARD_TALK_TITLE_SIZE_DEFAULT &&
    speakerCardTalkTitleFontSize(sessionTitle) <= 26
  ) {
    findings.push({
      code: 'overlong_title',
      severity: 'warn',
      message:
        'Talk title is long enough that the card drops to its smallest title size.',
    });
  }

  if (!photo) {
    findings.push({
      code: 'missing_headshot',
      severity: 'warn',
      message: 'No headshot. The card will render initials in the portrait ring.',
    });
  } else if (
    !input.publicOrigin ||
    !resolveSpeakerCardPhotoUrl(input.publicOrigin, photo)
  ) {
    findings.push({
      code: 'missing_headshot',
      severity: 'warn',
      message:
        'Headshot is not a same-origin asset, so the renderer will fall back to initials.',
    });
  }

  if (sessionId && (!input.isPublished || !input.schedulePublished)) {
    findings.push({
      code: 'unpublished',
      severity: 'fail',
      message: input.schedulePublished
        ? 'Session is not published, so the public card renderer will 404.'
        : 'The event schedule is still a draft, so public speaker cards will not render.',
    });
  }

  return findings;
}

export function speakerCardSetNameSizesConsistent(
  names: readonly string[],
): boolean {
  const sizes = new Set(
    names
      .map((name) => trimmed(name))
      .filter(Boolean)
      .map((name) => speakerCardNameFontSize(name)),
  );
  return sizes.size <= 1;
}

export function speakerCardExportFilename(
  eventSlug: string,
  speakerName: string,
  sessionId: string,
): string {
  const event = slugify(eventSlug) || 'event';
  const speaker = slugify(speakerName) || 'speaker';
  const session = slugify(sessionId) || sessionId;
  return `${event}-${speaker}-${session}.png`;
}

/**
 * Preferred name is `<event-slug>-<speaker-slug>.png`. Collisions (same
 * speaker, two sessions) keep the session suffix so two files never clobber.
 */
export function uniqueSpeakerCardExportFilenames(
  eventSlug: string,
  cards: readonly Pick<SpeakerCardStudioRow, 'id' | 'sessionId' | 'speakerName'>[],
): Map<string, string> {
  const preferred = new Map<string, string>();
  const counts = new Map<string, number>();

  for (const card of cards) {
    const speaker = slugify(card.speakerName) || 'speaker';
    const event = slugify(eventSlug) || 'event';
    const base = `${event}-${speaker}.png`;
    counts.set(base, (counts.get(base) ?? 0) + 1);
    preferred.set(card.id, base);
  }

  const out = new Map<string, string>();
  for (const card of cards) {
    const base = preferred.get(card.id) ?? 'speaker-card.png';
    if ((counts.get(base) ?? 0) > 1 && card.sessionId) {
      out.set(
        card.id,
        speakerCardExportFilename(eventSlug, card.speakerName, card.sessionId),
      );
    } else {
      out.set(card.id, base);
    }
  }
  return out;
}

export function isSpeakerCardExportable(
  card: Pick<SpeakerCardStudioRow, 'sessionId' | 'isPublished' | 'cardImageUrl'>,
): boolean {
  return Boolean(card.sessionId && card.isPublished && card.cardImageUrl);
}

/**
 * Selection for bulk export.
 *
 * - Only selected ids.
 * - Never include a card the public renderer cannot produce (no session,
 *   unpublished, or no image URL), even when `includeFailing` is on.
 * - Failing-but-renderable cards (missing name that still falls back) are
 *   excluded unless `includeFailing` is true.
 */
export function selectCardsForExport(
  cards: readonly SpeakerCardStudioRow[],
  selectedIds: ReadonlySet<string>,
  options: SpeakerCardExportOptions,
): SpeakerCardStudioRow[] {
  return cards.filter((card) => {
    if (!selectedIds.has(card.id)) return false;
    if (!isSpeakerCardExportable(card)) return false;
    if (!options.includeFailing && card.qaStatus === 'fail') return false;
    return true;
  });
}

export function defaultExportSelection(
  cards: readonly SpeakerCardStudioRow[],
): Set<string> {
  return new Set(
    selectCardsForExport(
      cards,
      new Set(cards.map((card) => card.id)),
      { includeFailing: false },
    ).map((card) => card.id),
  );
}

export function buildSpeakerCardQaReport(
  eventSlug: string,
  cards: readonly SpeakerCardStudioRow[],
  generatedAt: string,
): SpeakerCardQaReport {
  const summary = { total: cards.length, pass: 0, warn: 0, fail: 0 };
  for (const card of cards) {
    summary[card.qaStatus] += 1;
  }

  return {
    eventSlug,
    generatedAt,
    summary,
    cards: cards.map((card) => ({
      id: card.id,
      sessionId: card.sessionId,
      speakerName: card.speakerName,
      sessionTitle: card.sessionTitle,
      qaStatus: card.qaStatus,
      findings: card.findings,
      exportable: isSpeakerCardExportable(card),
    })),
  };
}

export function buildSpeakerCardStudioRow(input: {
  id: string;
  eventSlug: string;
  sessionId: string | null;
  speakerName: string | null | undefined;
  speakerTitle: string | null | undefined;
  speakerCompany: string | null | undefined;
  speakerPhoto: string | null | undefined;
  sessionTitle: string | null | undefined;
  isPublished: boolean;
  schedulePublished: boolean;
  publicOrigin: string | null;
}): SpeakerCardStudioRow {
  const speakerName = trimmed(input.speakerName);
  const sessionTitle = trimmed(input.sessionTitle);
  const findings = evaluateSpeakerCardQa({
    speakerName: input.speakerName,
    speakerTitle: input.speakerTitle,
    speakerCompany: input.speakerCompany,
    speakerPhoto: input.speakerPhoto,
    sessionTitle: input.sessionTitle,
    sessionId: input.sessionId,
    isPublished: input.isPublished,
    schedulePublished: input.schedulePublished,
    publicOrigin: input.publicOrigin,
  });
  const sessionId = trimmed(input.sessionId) || null;
  const renderable = Boolean(
    sessionId && input.isPublished && input.schedulePublished,
  );
  const cardImageUrl = renderable
    ? buildSpeakerShareUrls(null, input.eventSlug, sessionId!).cardImage
    : null;

  return {
    id: input.id,
    sessionId,
    speakerName: speakerName || 'Untitled speaker',
    speakerTitle: [trimmed(input.speakerTitle), trimmed(input.speakerCompany)]
      .filter(Boolean)
      .join(' · '),
    sessionTitle: sessionTitle || 'Untitled session',
    speakerPhoto: trimmed(input.speakerPhoto) || null,
    cardImageUrl,
    downloadName: sessionId
      ? speakerCardExportFilename(input.eventSlug, speakerName, sessionId)
      : `${slugify(input.eventSlug) || 'event'}-unscheduled.png`,
    isPublished: input.isPublished && input.schedulePublished,
    findings,
    qaStatus: speakerCardQaStatus(findings),
  };
}
