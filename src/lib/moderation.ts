/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Profanity + hate-speech moderation gate for user-generated free text (#66).
 *
 * Separate concern from prompt-injection (see `@/lib/input-security`):
 *   - input-security → injection / length / control chars (AI + storage safety)
 *   - moderation     → offensive content shown to other people
 *
 * Dependency-light: local wordlist + normalization heuristics (l33t, spacing,
 * punctuation separators). No schema; callers reject or hold flagged content.
 * Does not echo matched terms back to the user.
 */

// ── Public types ────────────────────────────────────────────

export type ModerationCategory = 'profanity' | 'hate/slur' | 'harassment';

export type ModerationResult =
  | { flagged: false }
  | { flagged: true; category: ModerationCategory };

export class ModerationError extends Error {
  readonly code = 'moderation' as const;
  readonly category: ModerationCategory;

  constructor(message: string, category: ModerationCategory) {
    super(message);
    this.name = 'ModerationError';
    this.category = category;
  }
}

/**
 * Friendly, non-repeating rejection copy. Never includes the matched term.
 * Safe for forms, toasts, and API error bodies.
 */
export const MODERATION_REJECTION_MESSAGE =
  "This content couldn't be submitted because it may contain language that violates our community guidelines. Please revise and try again.";

// ── Wordlists (lowercase, ASCII-normalized forms) ───────────
//
// Lists are intentionally representative, not exhaustive. Prefer high-signal
// terms that appear in real abuse reports. Multi-word phrases go in PHRASES.

const PROFANITY: readonly string[] = [
  'fuck',
  'fucker',
  'fucking',
  'motherfucker',
  'shit',
  'bullshit',
  'asshole',
  'bastard',
  'bitch',
  'bitches',
  'cunt',
  'dickhead',
  'piss',
  'pissed',
  'cock',
  'cocksucker',
  'twat',
  'wanker',
  'slut',
  'whore',
];

/** Hate speech / slurs — matched as whole tokens or de-obfuscated compact forms. */
const HATE_SLURS: readonly string[] = [
  'nigger',
  'nigga',
  'faggot',
  'fag',
  'tranny',
  'kike',
  'spic',
  'chink',
  'gook',
  'wetback',
  'retard',
  'retarded',
  'cripple',
  'dyke',
  'homo',
  'raghead',
  'towelhead',
  'beaner',
];

/**
 * Harassment / targeted abuse phrases (matched as multi-word sequences after
 * normalization). Keep these specific enough to avoid everyday false positives.
 */
const HARASSMENT_PHRASES: readonly string[] = [
  'kill yourself',
  'kys',
  'kill yourself already',
  'go die',
  'hope you die',
  'rape you',
  'i will rape',
  'you should die',
  'hang yourself',
];

// ── Normalization ───────────────────────────────────────────

/** Map common leetspeak / lookalike glyphs to base Latin letters. */
const LEET_MAP: Record<string, string> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '8': 'b',
  '9': 'g',
  '@': 'a',
  $: 's',
  '!': 'i',
  '|': 'i',
  '+': 't',
  '€': 'e',
  '£': 'e',
  '¥': 'y',
  '¡': 'i',
  '¿': '?',
};

/**
 * Lowercase, strip zero-width chars, map leet, then produce:
 *  - `spaced`: letters/digits kept as tokens separated by single spaces
 *  - `compact`: all non-letters removed (catches f.u.c.k / f u c k)
 */
export function normalizeForModeration(text: string): {
  spaced: string;
  compact: string;
} {
  if (!text) return { spaced: '', compact: '' };

  let s = text.toLowerCase().normalize('NFKC');
  // Zero-width / bidi / soft hyphen often used to smuggle blocked words.
  s = s.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad]/g, '');

  const spacedParts: string[] = [];
  let current = '';
  let compact = '';

  for (const ch of s) {
    const mapped = LEET_MAP[ch] ?? ch;
    if (/[a-z]/.test(mapped)) {
      current += mapped;
      compact += mapped;
    } else if (/[0-9]/.test(mapped)) {
      // Digits that didn't map stay as separators for spaced tokens.
      if (current) {
        spacedParts.push(current);
        current = '';
      }
    } else {
      if (current) {
        spacedParts.push(current);
        current = '';
      }
    }
  }
  if (current) spacedParts.push(current);

  return {
    spaced: spacedParts.join(' '),
    compact,
  };
}

// ── Matching ────────────────────────────────────────────────

/**
 * Token set plus joins of consecutive single-letter tokens so spaced
 * obfuscation like "f u c k" reconstitutes to "fuck" without treating
 * "scunthorpe" as containing "cunt" (that remains one multi-letter token).
 */
function buildTokenSet(spaced: string): Set<string> {
  if (!spaced) return new Set();
  const parts = spaced.split(' ').filter(Boolean);
  const set = new Set(parts);
  let run = '';
  for (const part of parts) {
    if (part.length === 1) {
      run += part;
    } else {
      if (run.length >= 3) set.add(run);
      run = '';
    }
  }
  if (run.length >= 3) set.add(run);
  return set;
}

/**
 * Compact-form match for longer terms (catches "bullsh1t" → "bullshit" as one
 * run). Short terms (≤4) only match when the entire compact string equals the
 * term, so multi-word prose like "scunthorpe" is not false-positive'd.
 */
function compactContainsTerm(compact: string, term: string): boolean {
  if (!term || term.length < 3 || !compact) return false;
  if (term.length <= 4) {
    return compact === term;
  }
  return compact.includes(term);
}

function phraseInSpaced(spaced: string, phrase: string): boolean {
  if (!spaced || !phrase) return false;
  // Word-boundary-ish: phrase as contiguous tokens.
  const needle = ` ${phrase} `;
  const hay = ` ${spaced} `;
  return hay.includes(needle);
}

// ── Public API ──────────────────────────────────────────────

/**
 * Detect disallowed profanity, hate/slur, or harassment content.
 * Does not mutate input. Empty / nullish text is clean.
 */
export function detectDisallowedContent(
  text: string | null | undefined
): ModerationResult {
  if (text == null) return { flagged: false };
  if (typeof text !== 'string') return { flagged: false };
  if (!text.trim()) return { flagged: false };

  const { spaced, compact } = normalizeForModeration(text);
  if (!spaced && !compact) return { flagged: false };

  const tokens = buildTokenSet(spaced);

  // Harassment phrases first (more specific multi-word).
  for (const phrase of HARASSMENT_PHRASES) {
    const normalizedPhrase = normalizeForModeration(phrase).spaced;
    if (
      phraseInSpaced(spaced, normalizedPhrase) ||
      (normalizedPhrase.length >= 3 &&
        compactContainsTerm(compact, normalizeForModeration(phrase).compact))
    ) {
      return { flagged: true, category: 'harassment' };
    }
  }

  for (const term of HATE_SLURS) {
    if (tokens.has(term) || compactContainsTerm(compact, term)) {
      return { flagged: true, category: 'hate/slur' };
    }
  }

  for (const term of PROFANITY) {
    if (tokens.has(term) || compactContainsTerm(compact, term)) {
      return { flagged: true, category: 'profanity' };
    }
  }

  return { flagged: false };
}

export type CleanTextOptions = {
  /** Human-readable field label (unused in default message; reserved). */
  label?: string;
  /** When true, empty/null is allowed. Default true for optional fields. */
  allowEmpty?: boolean;
};

/**
 * Non-throwing clean check. Returns the original string when clean.
 * Empty string is allowed unless allowEmpty is false.
 */
export function validateClean(
  text: string | null | undefined,
  options: CleanTextOptions = {}
):
  | { ok: true; value: string }
  | { ok: false; error: string; category: ModerationCategory } {
  const { allowEmpty = true } = options;
  const value = text == null ? '' : String(text);
  if (!value.trim()) {
    if (allowEmpty) return { ok: true, value: value };
    return {
      ok: false,
      error: MODERATION_REJECTION_MESSAGE,
      category: 'profanity',
    };
  }

  const result = detectDisallowedContent(value);
  if (result.flagged) {
    return {
      ok: false,
      error: MODERATION_REJECTION_MESSAGE,
      category: result.category,
    };
  }
  return { ok: true, value };
}

/**
 * Throwing gate for server routes/actions. Returns the input string when clean.
 * Rejects with ModerationError + friendly message; never echoes the match.
 */
export function assertClean(
  text: string | null | undefined,
  options: CleanTextOptions = {}
): string {
  const result = validateClean(text, options);
  if (!result.ok) {
    throw new ModerationError(result.error, result.category);
  }
  return result.value;
}

/**
 * Soft check used when a field is optional: empty passes; non-empty must be clean.
 */
export function assertCleanOptional(
  text: string | null | undefined
): string | null {
  if (text == null) return null;
  const trimmed = String(text);
  if (!trimmed.trim()) return trimmed;
  assertClean(trimmed);
  return trimmed;
}
