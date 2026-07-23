/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  buildPullQuoteCardUrls,
  canTransitionPullQuoteStatus,
  extractPullQuotesHeuristic,
  normalizePullQuoteText,
  parseAiPullQuotePayload,
  resolveTranscriptForExtraction,
  scorePullQuoteSentence,
} from '@/lib/pull-quotes';

describe('normalizePullQuoteText', () => {
  it('strips wrapping quotes and collapses whitespace', () => {
    expect(normalizePullQuoteText('  "Open source is a strategy, not a license."  ')).toBe(
      'Open source is a strategy, not a license.',
    );
  });

  it('rejects very short fragments', () => {
    expect(normalizePullQuoteText('Too short.')).toBeNull();
  });
});

describe('scorePullQuoteSentence', () => {
  it('scores punchy first-person lines higher than weak openers', () => {
    const good = scorePullQuoteSentence(
      'We must treat model evaluation as a product surface, not a research afterthought.',
    );
    const weak = scorePullQuoteSentence('Um, so yeah, next slide please, as you can see here.');
    expect(good).toBeGreaterThan(weak);
  });
});

describe('extractPullQuotesHeuristic', () => {
  const transcript = `
    Welcome everyone to the keynote. Um, thanks for being here.
    We must treat model evaluation as a product surface, not a research afterthought.
    As you can see on the next slide, the numbers go up.
    Open source thrives when governance is clear and contributors feel trusted.
    Thank you so much for your attention today.
  `;

  it('returns up to three scored candidates without API', () => {
    const out = extractPullQuotesHeuristic(transcript, {
      speakerName: 'Ada Lovelace',
      sessionTitle: 'Model Evaluation',
      limit: 3,
    });
    expect(out.length).toBeGreaterThan(0);
    expect(out.length).toBeLessThanOrEqual(3);
    expect(out[0]!.quoteText.length).toBeGreaterThanOrEqual(24);
    expect(out[0]!.source).toBe('HEURISTIC');
    expect(out[0]!.speakerName).toBe('Ada Lovelace');
  });
});

describe('parseAiPullQuotePayload', () => {
  it('parses JSON array of objects', () => {
    const raw = `Here you go:\n[{"quote":"Governance is the product of open source communities when trust scales.","speakerName":"Ada"}]`;
    const out = parseAiPullQuotePayload(raw);
    expect(out).toHaveLength(1);
    expect(out[0]!.source).toBe('AI');
    expect(out[0]!.speakerName).toBe('Ada');
  });

  it('returns empty on garbage', () => {
    expect(parseAiPullQuotePayload('no json here')).toEqual([]);
  });
});

describe('canTransitionPullQuoteStatus', () => {
  it('allows candidate to published and published to selected', () => {
    expect(canTransitionPullQuoteStatus('CANDIDATE', 'PUBLISHED')).toBe(true);
    expect(canTransitionPullQuoteStatus('PUBLISHED', 'SELECTED')).toBe(true);
    expect(canTransitionPullQuoteStatus('REJECTED', 'PUBLISHED')).toBe(false);
  });
});

describe('buildPullQuoteCardUrls', () => {
  it('builds relative and absolute card paths', () => {
    const rel = buildPullQuoteCardUrls(null, 'ata-2026', 'quote_one');
    expect(rel.cardImage).toBe(
      '/api/og/quote-card?eventSlug=ata-2026&quoteId=quote_one',
    );
    const abs = buildPullQuoteCardUrls('https://events.example', 'ata-2026', 'quote_one');
    expect(abs.cardImage).toBe(
      'https://events.example/api/og/quote-card?eventSlug=ata-2026&quoteId=quote_one',
    );
    expect(abs.downloadName).toContain('quote_one');
  });
});

describe('resolveTranscriptForExtraction', () => {
  it('prefers paste over fallback', () => {
    const r = resolveTranscriptForExtraction({
      pastedText: 'x'.repeat(50),
      fallbackText: 'y'.repeat(100),
    });
    expect(r?.source).toBe('paste');
  });

  it('uses long description fallback', () => {
    const r = resolveTranscriptForExtraction({
      pastedText: 'short',
      fallbackText: 'This is a long enough session description to act as a weak transcript fallback for quote extraction purposes in tests.',
    });
    expect(r?.source).toBe('fallback');
  });

  it('returns null when nothing usable', () => {
    expect(resolveTranscriptForExtraction({ pastedText: 'hi' })).toBeNull();
  });
});
