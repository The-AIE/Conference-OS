/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * AIE / Mark voice prohibited-words list (mirrors theaie-content-style skill).
 * Used as a hard gate on generated ad copy before it is shown or stored.
 */
export const PROHIBITED_WORDS = [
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

export type ProhibitedWord = (typeof PROHIBITED_WORDS)[number];

export interface ProhibitedWordsResult {
  ok: boolean;
  matches: string[];
}

/**
 * Case-insensitive whole-phrase scan. Multi-word phrases are matched as
 * substrings; single words use word boundaries so "landscape" does not
 * match inside unrelated tokens incorrectly when possible.
 */
export function findProhibitedWords(text: string): string[] {
  if (!text) return [];
  const lower = text.toLowerCase();
  const found = new Set<string>();

  for (const word of PROHIBITED_WORDS) {
    if (word.includes(' ') || word.includes('-')) {
      if (lower.includes(word.toLowerCase())) {
        found.add(word);
      }
      continue;
    }
    const re = new RegExp(`\\b${escapeRegExp(word)}\\b`, 'i');
    if (re.test(text)) {
      found.add(word);
    }
  }

  return [...found];
}

export function checkProhibitedWords(text: string): ProhibitedWordsResult {
  const matches = findProhibitedWords(text);
  return { ok: matches.length === 0, matches };
}

/**
 * Replace prohibited tokens with safer plain-language alternatives so a
 * near-good LLM draft can still ship without a full regenerate.
 */
export function scrubProhibitedWords(text: string): string {
  let result = text;
  const replacements: Record<string, string> = {
    delve: 'look',
    realm: 'space',
    unleash: 'bring',
    tapestry: 'mix',
    paradigm: 'model',
    landscape: 'field',
    cornerstone: 'foundation',
    'game-changer': 'big shift',
    gamechanger: 'big shift',
    revolutionary: 'major',
    'unlock potential': 'get more value',
  };

  for (const [word, replacement] of Object.entries(replacements)) {
    if (word.includes(' ') || word.includes('-')) {
      const re = new RegExp(escapeRegExp(word), 'gi');
      result = result.replace(re, replacement);
    } else {
      const re = new RegExp(`\\b${escapeRegExp(word)}\\b`, 'gi');
      result = result.replace(re, replacement);
    }
  }
  return result;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
