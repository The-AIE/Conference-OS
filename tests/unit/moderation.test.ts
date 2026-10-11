/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  MODERATION_REJECTION_MESSAGE,
  ModerationError,
  assertClean,
  detectDisallowedContent,
  normalizeForModeration,
  validateClean,
} from '@/lib/moderation';
import { validateEventReviewInput } from '@/lib/event-reviews';
import { normalizeCreateBugReportInput } from '@/lib/bug-reports';
import { cfpSubmissionSchema } from '@/lib/cfp-validation';
import { InputSecurityError } from '@/lib/input-security';

describe('normalizeForModeration', () => {
  it('lowercases and maps common leet / spacing obfuscation', () => {
    const { spaced, compact } = normalizeForModeration('F.u c k');
    expect(compact).toContain('fuck');
    expect(spaced.replace(/\s+/g, '')).toContain('fuck');
  });
});

describe('(a) detectDisallowedContent', () => {
  it.each([
    ['plain fuck', 'fuck this conference'],
    ['obfuscated spacing', 'what the f u c k'],
    ['leet', 'this is bullsh1t'],
    ['punctuation separators', 'a$$hole behavior'],
    ['hate slur', 'that nigger person'],
    ['harassment phrase', 'you should just kill yourself'],
    ['kys shorthand', 'kys already'],
  ])('flags %s', (_name, text) => {
    const result = detectDisallowedContent(text);
    expect(result.flagged).toBe(true);
    if (result.flagged) {
      expect(['profanity', 'hate/slur', 'harassment']).toContain(result.category);
    }
  });

  it.each([
    ['Thanks for a fantastic conference weekend!'],
    ['The keynote on responsible AI was insightful and practical.'],
    ['I loved the networking and workshop tracks.'],
    ['Please improve the coffee line logistics next year.'],
    [''],
    [null],
    [undefined],
    // "ass" alone is not on the list; only stronger compounds.
    ['The class assignment was helpful.'],
    ['Scunthorpe is a town in England.'],
  ])('passes normal prose: %s', (text) => {
    expect(detectDisallowedContent(text as string | null | undefined).flagged).toBe(
      false
    );
  });

  it('does not put matched terms in the rejection message', () => {
    expect(MODERATION_REJECTION_MESSAGE.toLowerCase()).not.toContain('fuck');
    expect(MODERATION_REJECTION_MESSAGE.toLowerCase()).not.toContain('nigger');
    expect(MODERATION_REJECTION_MESSAGE).toMatch(/community guidelines/i);
  });
});

describe('(b) assertClean / validateClean', () => {
  it('accepts clean text and returns it', () => {
    expect(assertClean('Great sessions and friendly staff.')).toBe(
      'Great sessions and friendly staff.'
    );
    expect(validateClean('Hello world')).toEqual({
      ok: true,
      value: 'Hello world',
    });
  });

  it('rejects flagged content with ModerationError and friendly message', () => {
    expect(() => assertClean('what the fuck')).toThrow(ModerationError);
    try {
      assertClean('what the fuck');
    } catch (err) {
      expect(err).toBeInstanceOf(ModerationError);
      if (err instanceof ModerationError) {
        expect(err.message).toBe(MODERATION_REJECTION_MESSAGE);
        expect(err.message.toLowerCase()).not.toContain('fuck');
        expect(err.code).toBe('moderation');
        expect(err.category).toBe('profanity');
      }
    }

    const bad = validateClean('kill yourself');
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error).toBe(MODERATION_REJECTION_MESSAGE);
      expect(bad.category).toBe('harassment');
    }
  });

  it('allows empty when allowEmpty is true (default)', () => {
    expect(assertClean('')).toBe('');
    expect(assertClean(null)).toBe('');
  });
});

describe('(c) UGC actions reject flagged input', () => {
  it('validateEventReviewInput rejects a profane comment', () => {
    const result = validateEventReviewInput({
      rating: 5,
      comment: 'This event was fucking terrible',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe(MODERATION_REJECTION_MESSAGE);
      expect(result.error.toLowerCase()).not.toContain('fuck');
    }
  });

  it('validateEventReviewInput accepts a clean comment', () => {
    const result = validateEventReviewInput({
      rating: 5,
      comment: 'Wonderful speakers and clear logistics.',
    });
    expect(result.ok).toBe(true);
  });

  it('normalizeCreateBugReportInput rejects flagged title/description', () => {
    expect(() =>
      normalizeCreateBugReportInput({
        title: 'fucking broken button',
        description: 'The register button does nothing on mobile.',
      })
    ).toThrow(ModerationError);

    expect(() =>
      normalizeCreateBugReportInput({
        title: 'Broken button',
        description: 'This shit does not work at all.',
      })
    ).toThrow(ModerationError);

    // Clean still works.
    const ok = normalizeCreateBugReportInput({
      title: 'Broken register button',
      description: 'Clicking Register does nothing on mobile Safari.',
    });
    expect(ok.title).toBe('Broken register button');
  });

  it('cfpSubmissionSchema rejects flagged bio/abstract', () => {
    const base = {
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      bio: 'B'.repeat(50),
      photoUrl: 'https://example.com/ada.jpg',
      organization: 'Analytical Engines',
      jobTitle: 'Mathematician',
      linkedinUrl: 'https://www.linkedin.com/in/ada',
      talkTitle: 'Computing beyond arithmetic',
      talkAbstract: 'A'.repeat(100),
      talkFormat: 'SESSION' as const,
      talkLevel: 'ALL_LEVELS' as const,
      travelNeeds: false,
      recordingRelease: true as const,
    };

    const dirtyBio = cfpSubmissionSchema.safeParse({
      ...base,
      bio: `I am an expert fucker in systems. ${'x'.repeat(30)}`,
    });
    expect(dirtyBio.success).toBe(false);
    if (!dirtyBio.success) {
      const messages = dirtyBio.error.issues.map((i) => i.message);
      expect(messages).toContain(MODERATION_REJECTION_MESSAGE);
    }

    const dirtyAbstract = cfpSubmissionSchema.safeParse({
      ...base,
      talkAbstract: `We discuss bullshit metrics and nothing useful. ${'y'.repeat(60)}`,
    });
    expect(dirtyAbstract.success).toBe(false);

    const clean = cfpSubmissionSchema.safeParse(base);
    expect(clean.success).toBe(true);
  });

  it('does not confuse moderation with InputSecurityError injection codes', () => {
    // Moderation is a separate concern from prompt-injection.
    try {
      assertClean('go die already please');
      throw new Error('expected ModerationError');
    } catch (err) {
      expect(err).toBeInstanceOf(ModerationError);
      expect(err).not.toBeInstanceOf(InputSecurityError);
    }
  });
});
