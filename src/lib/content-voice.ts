/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Shared editorial voice + prohibited-words enforcement for AI-written
 * ConferenceOS marketing copy (recaps, ads, newsletter blocks).
 *
 * Source of truth for the prohibited list matches The AIE Network style
 * guide: no hype filler, and "open source" is never hyphenated.
 */

/** Words/phrases that must never appear in generated AIE / Mark copy. */
export const PROHIBITED_WORDS: readonly string[] = [
  'delve',
  'realm',
  'unleash',
  'tapestry',
  'paradigm',
  'landscape',
  'cornerstone',
  'game-changer',
  'gamechanger',
  'revolutionary',
  'unlock potential',
] as const;

const PROHIBITED_PATTERNS: RegExp[] = PROHIBITED_WORDS.map(
  (w) => new RegExp(`\\b${escapeRegExp(w)}\\b`, 'i')
);

/** Hyphenated form that must be rewritten to two words. */
const OPEN_SOURCE_HYPHEN_RE = /\bopen-source\b/gi;

export type VoiceViolation = {
  kind: 'prohibited-word' | 'open-source-hyphen';
  match: string;
};

/**
 * System-prompt fragment that steers the model into Mark Hinkle's
 * conversational operator voice for event recap / newsletter copy.
 */
export function markVoiceSystemInstructions(): string {
  return `You write in Mark Hinkle's voice: plain-spoken, operator-credible, direct, and allergic to hype. You sound like a practitioner who has shipped real conference and open source programs — warm, specific, and concrete.

Hard rules:
- Never use these words or close variants: ${PROHIBITED_WORDS.join(', ')}.
- Spell "open source" as two words, never "open-source", even as an adjective.
- Prefer past tense for recaps of completed sessions.
- No em-dash stacks, no "not X, that's Y" chiasmus, no rule-of-three filler.
- Do not invent quotes, statistics, or claims absent from the source material.
- Do not describe ConferenceOS itself as open source.`;
}

/**
 * Rewrite common brand violations in-place (hyphenated open source).
 * Does not strip prohibited words — those fail validation so the
 * generator can retry or the organizer can edit.
 */
export function normalizeOpenSourceSpelling(text: string): string {
  return text.replace(OPEN_SOURCE_HYPHEN_RE, (match) =>
    match[0] === match[0].toUpperCase() ? 'Open source' : 'open source'
  );
}

/**
 * Scan text for brand violations. Returns an empty array when clean.
 */
export function findVoiceViolations(text: string): VoiceViolation[] {
  const violations: VoiceViolation[] = [];

  if (OPEN_SOURCE_HYPHEN_RE.test(text)) {
    // Reset lastIndex because the regex is global.
    OPEN_SOURCE_HYPHEN_RE.lastIndex = 0;
    violations.push({ kind: 'open-source-hyphen', match: 'open-source' });
  }
  OPEN_SOURCE_HYPHEN_RE.lastIndex = 0;

  for (let i = 0; i < PROHIBITED_PATTERNS.length; i++) {
    const re = PROHIBITED_PATTERNS[i];
    re.lastIndex = 0;
    const m = text.match(re);
    if (m?.[0]) {
      violations.push({ kind: 'prohibited-word', match: m[0] });
    }
  }

  return violations;
}

/**
 * Apply automatic fixes (open-source → open source) then re-check.
 * Returns cleaned text plus any remaining hard violations.
 */
export function enforceContentVoice(text: string): {
  text: string;
  violations: VoiceViolation[];
} {
  const cleaned = normalizeOpenSourceSpelling(text).trim();
  // After hyphen fix, only prohibited-word hits remain hard failures.
  const violations = findVoiceViolations(cleaned).filter(
    (v) => v.kind !== 'open-source-hyphen'
  );
  return { text: cleaned, violations };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
