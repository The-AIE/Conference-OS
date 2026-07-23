/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pull-quote extraction + card URL helpers for the AI recap pipeline (#167).
 *
 * Extraction is pure where possible so unit tests cover the heuristics without
 * Prisma/Anthropic. Server actions call `extractPullQuoteCandidates` after
 * resolving transcript text (paste, or future SessionTranscript from #165).
 *
 * Images are not stored — they render via /api/og/quote-card (same ImageResponse
 * path as speaker share cards #58). Session image catalog (#63) is out of scope
 * for quote typography cards.
 */

import {
  configuredPublicOrigin,
  isPublicShareIdentifier,
} from '@/lib/speaker-share';

export const PULL_QUOTE_MIN_CHARS = 24;
export const PULL_QUOTE_MAX_CHARS = 280;
export const PULL_QUOTE_CANDIDATE_TARGET = 3;
export const PULL_QUOTE_CANDIDATE_MAX = 6;
/** Hard cap on pasted / resolved transcript text fed to extractors. */
export const TRANSCRIPT_EXTRACT_MAX_CHARS = 80_000;

export type PullQuoteSource = 'AI' | 'MANUAL' | 'HEURISTIC';

export type ExtractedPullQuoteCandidate = {
  quoteText: string;
  speakerName: string | null;
  sourceExcerpt: string | null;
  source: PullQuoteSource;
  score: number;
};

export type PullQuoteCardUrls = {
  cardImage: string;
  downloadName: string;
};

const SENTENCE_SPLIT = /(?<=[.!?…])\s+(?=[A-Z"“‘(])|\n+/;

/** Words that rarely make good pull-quotes on their own. */
const WEAK_OPENERS =
  /^(so|um|uh|well|okay|ok|right|yeah|yes|no|and|but|or|like|you know)\b/i;

/**
 * Normalize free-text into a single-line quote suitable for a card.
 * Strips surrounding quotes, collapses whitespace, enforces length.
 */
export function normalizePullQuoteText(raw: string): string | null {
  let text = raw
    .replace(/\r\n/g, '\n')
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .trim();

  // Strip wrapping quotes
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1).trim();
  }

  text = text.replace(/\s+/g, ' ').trim();
  if (text.length < PULL_QUOTE_MIN_CHARS) return null;
  if (text.length > PULL_QUOTE_MAX_CHARS) {
    // Prefer cutting at a word boundary near the max
    const cut = text.slice(0, PULL_QUOTE_MAX_CHARS);
    const lastSpace = cut.lastIndexOf(' ');
    text = (lastSpace > PULL_QUOTE_MIN_CHARS ? cut.slice(0, lastSpace) : cut).trim();
    if (!/[.!?…]$/.test(text)) text = `${text}…`;
  }
  return text.length >= PULL_QUOTE_MIN_CHARS ? text : null;
}

/**
 * Score a candidate sentence for "pull-quotability". Higher is better.
 * Pure heuristic — no network.
 */
export function scorePullQuoteSentence(
  sentence: string,
  opts: { speakerName?: string | null; sessionTitle?: string | null } = {},
): number {
  const text = sentence.replace(/\s+/g, ' ').trim();
  const len = text.length;
  if (len < PULL_QUOTE_MIN_CHARS || len > PULL_QUOTE_MAX_CHARS + 40) return -1;

  let score = 0;

  // Prefer mid-length punchy lines
  if (len >= 40 && len <= 160) score += 3;
  else if (len >= 30 && len <= 220) score += 2;
  else score += 1;

  // First-person / declarative energy
  if (/\b(I|we|our|you)\b/i.test(text)) score += 1;
  if (/\b(must|need|should|will|never|always|key|critical|future)\b/i.test(text))
    score += 1;
  if (/[!?]/.test(text)) score += 0.5;

  // Penalize weak openers, questions that are only meta, and stage directions
  if (WEAK_OPENERS.test(text)) score -= 2;
  if (/^\(.*\)$/.test(text)) score -= 3;
  if (/\b(slide|next slide|as you can see|click|um+|uh+)\b/i.test(text)) score -= 2;
  if (/^thank you\b/i.test(text)) score -= 2;

  // Slight boost when session topic words appear
  const title = opts.sessionTitle?.toLowerCase() ?? '';
  if (title) {
    const tokens = title
      .split(/\W+/)
      .filter((t) => t.length > 4)
      .slice(0, 6);
    const hits = tokens.filter((t) => text.toLowerCase().includes(t)).length;
    score += Math.min(2, hits * 0.5);
  }

  // Prefer lines that look like complete sentences
  if (/[.!?…]$/.test(text)) score += 0.5;

  return score;
}

/**
 * Heuristic extractor: split transcript into sentences, score, return top N.
 * Works offline (no API key) so organizers always get candidates.
 */
export function extractPullQuotesHeuristic(
  transcript: string,
  opts: {
    speakerName?: string | null;
    sessionTitle?: string | null;
    limit?: number;
  } = {},
): ExtractedPullQuoteCandidate[] {
  const limit = Math.min(
    Math.max(opts.limit ?? PULL_QUOTE_CANDIDATE_TARGET, 1),
    PULL_QUOTE_CANDIDATE_MAX,
  );
  const body = transcript.slice(0, TRANSCRIPT_EXTRACT_MAX_CHARS);
  const sentences = body
    .split(SENTENCE_SPLIT)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const scored: ExtractedPullQuoteCandidate[] = [];
  const seen = new Set<string>();

  for (const sentence of sentences) {
    const normalized = normalizePullQuoteText(sentence);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    const score = scorePullQuoteSentence(normalized, opts);
    if (score < 1) continue;
    seen.add(key);
    scored.push({
      quoteText: normalized,
      speakerName: opts.speakerName ?? null,
      sourceExcerpt: sentence.slice(0, 200),
      source: 'HEURISTIC',
      score,
    });
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Parse a model JSON array of quote strings into candidates.
 * Tolerates fenced JSON and objects with a `quote` field.
 */
export function parseAiPullQuotePayload(
  raw: string,
  opts: { speakerName?: string | null } = {},
): ExtractedPullQuoteCandidate[] {
  const match = raw.match(/\[[\s\S]*\]/);
  if (!match) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const out: ExtractedPullQuoteCandidate[] = [];
  const seen = new Set<string>();

  for (const item of parsed) {
    let text: string | null = null;
    let speaker: string | null = opts.speakerName ?? null;
    let excerpt: string | null = null;

    if (typeof item === 'string') {
      text = item;
    } else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      if (typeof obj.quote === 'string') text = obj.quote;
      else if (typeof obj.quoteText === 'string') text = obj.quoteText;
      else if (typeof obj.text === 'string') text = obj.text;
      if (typeof obj.speakerName === 'string' && obj.speakerName.trim()) {
        speaker = obj.speakerName.trim().slice(0, 120);
      } else if (typeof obj.speaker === 'string' && obj.speaker.trim()) {
        speaker = obj.speaker.trim().slice(0, 120);
      }
      if (typeof obj.excerpt === 'string') excerpt = obj.excerpt.slice(0, 200);
    }

    if (!text) continue;
    const normalized = normalizePullQuoteText(text);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      quoteText: normalized,
      speakerName: speaker,
      sourceExcerpt: excerpt,
      source: 'AI',
      score: 5,
    });
    if (out.length >= PULL_QUOTE_CANDIDATE_MAX) break;
  }

  return out;
}

/**
 * Build the public OG image URL for a pull-quote card.
 */
export function buildPullQuoteCardUrls(
  origin: string | null,
  eventSlug: string,
  quoteId: string,
): PullQuoteCardUrls {
  const encodedEvent = encodeURIComponent(eventSlug);
  const encodedQuote = encodeURIComponent(quoteId);
  const path = `/api/og/quote-card?eventSlug=${encodedEvent}&quoteId=${encodedQuote}`;
  const cardImage = origin ? new URL(path, `${origin}/`).toString() : path;
  return {
    cardImage,
    downloadName: `pull-quote-${quoteId}.png`,
  };
}

/**
 * Resolve app origin the same way speaker cards do (explicit env only).
 */
export function pullQuotePublicOrigin(
  raw: string | null | undefined = process.env.NEXT_PUBLIC_APP_URL,
): string | null {
  return configuredPublicOrigin(raw);
}

export function isValidPullQuoteId(value: string | null): value is string {
  return isPublicShareIdentifier(value);
}

/**
 * Allowed status transitions for organizer review.
 * CANDIDATE → SELECTED | REJECTED | PUBLISHED (publish = select+publish)
 * SELECTED → PUBLISHED | CANDIDATE | REJECTED
 * PUBLISHED → SELECTED (unpublish) | REJECTED
 * REJECTED → CANDIDATE
 */
export function canTransitionPullQuoteStatus(
  from: string,
  to: string,
): boolean {
  if (from === to) return true;
  const allowed: Record<string, string[]> = {
    CANDIDATE: ['SELECTED', 'REJECTED', 'PUBLISHED'],
    SELECTED: ['PUBLISHED', 'CANDIDATE', 'REJECTED'],
    PUBLISHED: ['SELECTED', 'REJECTED'],
    REJECTED: ['CANDIDATE', 'SELECTED'],
  };
  return (allowed[from] ?? []).includes(to);
}

/** Clamp how many quotes may be PUBLISHED per session (keeps recap scannable). */
export const MAX_PUBLISHED_QUOTES_PER_SESSION = 3;

/**
 * Resolve transcript text for quote extraction.
 *
 * Prefer an explicit paste (organizer review UI). When SessionTranscript lands
 * from #165, callers can pass its body as `pastedText` — this issue does not
 * own the SessionTranscript model.
 */
export function resolveTranscriptForExtraction(input: {
  pastedText?: string | null;
  /** Optional fallback (e.g. long session description) — last resort only. */
  fallbackText?: string | null;
}): { text: string; source: 'paste' | 'fallback' } | null {
  const paste = input.pastedText?.replace(/\s+/g, ' ').trim();
  if (paste && paste.length >= 40) {
    return {
      text: paste.slice(0, TRANSCRIPT_EXTRACT_MAX_CHARS),
      source: 'paste',
    };
  }
  const fallback = input.fallbackText?.replace(/\s+/g, ' ').trim();
  if (fallback && fallback.length >= 80) {
    return {
      text: fallback.slice(0, TRANSCRIPT_EXTRACT_MAX_CHARS),
      source: 'fallback',
    };
  }
  return null;
}
