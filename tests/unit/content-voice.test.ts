/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  enforceContentVoice,
  findVoiceViolations,
  markVoiceSystemInstructions,
  normalizeOpenSourceSpelling,
  PROHIBITED_WORDS,
} from '@/lib/content-voice';

describe('content-voice', () => {
  it('never hyphenates open source after normalize', () => {
    expect(normalizeOpenSourceSpelling('We love open-source tools.')).toBe(
      'We love open source tools.'
    );
    expect(normalizeOpenSourceSpelling('Open-Source stacks matter.')).toBe(
      'Open source stacks matter.'
    );
  });

  it('flags prohibited words from the AIE list', () => {
    for (const word of ['delve', 'unleash', 'paradigm', 'game-changer']) {
      const hits = findVoiceViolations(`Please ${word} into this topic.`);
      expect(hits.some((h) => h.kind === 'prohibited-word')).toBe(true);
    }
  });

  it('enforceContentVoice fixes hyphen and reports remaining prohibited words', () => {
    const result = enforceContentVoice(
      'Teams should delve into open-source governance.'
    );
    expect(result.text).toContain('open source');
    expect(result.text).not.toMatch(/open-source/i);
    expect(result.violations.some((v) => /delve/i.test(v.match))).toBe(true);
  });

  it('accepts clean operator prose', () => {
    const result = enforceContentVoice(
      'The session walked through how open source program offices ship policy without slowing delivery.'
    );
    expect(result.violations).toEqual([]);
    expect(result.text).toContain('open source');
  });

  it('voice instructions mention prohibited words and open source rule', () => {
    const prompt = markVoiceSystemInstructions();
    expect(prompt.toLowerCase()).toContain('open source');
    expect(prompt).toContain(PROHIBITED_WORDS[0]);
  });
});
