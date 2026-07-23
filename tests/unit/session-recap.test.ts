/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildBeehiivRecapExport,
  buildSessionRecapUserPrompt,
  finalizeGeneratedRecap,
  normalizeOrganizerRecapEdit,
  parseGeneratedRecapJson,
} from '@/lib/session-recap';
import { beehiivRecapExportFilename } from '@/lib/esp/recap-export';

describe('session-recap parse + finalize', () => {
  it('parses fenced JSON from the model', () => {
    const raw = `Here you go:
\`\`\`json
{"recapSummary":"A solid talk on shipping AI with open-source tooling.","newsletterSummary":"Mark covered practical open-source program moves."}
\`\`\``;
    const parsed = parseGeneratedRecapJson(raw);
    const final = finalizeGeneratedRecap(parsed);
    expect(final.recapSummary).toContain('open source');
    expect(final.newsletterSummary).toContain('open source');
    expect(final.recapSummary).not.toMatch(/open-source/i);
  });

  it('rejects missing fields', () => {
    expect(() => parseGeneratedRecapJson('{"recapSummary":"only one"}')).toThrow(
      /newsletterSummary/
    );
  });

  it('builds a prompt that includes recording + reviews', () => {
    const prompt = buildSessionRecapUserPrompt({
      eventName: 'All Things AI 2026',
      title: 'Shipping AI Agents',
      description: 'How teams put agents into production.',
      speakerName: 'Ada Lovelace',
      recordingUrl: 'https://example.com/watch',
      reviews: [{ rating: 5, comment: 'Actionable', isHighlighted: true }],
    });
    expect(prompt).toContain('Recording attached: yes');
    expect(prompt).toContain('Actionable');
    expect(prompt).toContain('recapSummary');
    expect(prompt).toContain('newsletterSummary');
  });
});

describe('session-recap organizer edit + export', () => {
  it('normalizes organizer edits and auto-fixes open-source', () => {
    const out = normalizeOrganizerRecapEdit({
      recapSummary: 'Great open-source case study.',
      newsletterSummary: 'More open-source detail for the list.',
    });
    expect(out.recapSummary).toBe('Great open source case study.');
    expect(out.newsletterSummary).toBe('More open source detail for the list.');
    expect(out.violations).toEqual([]);
  });

  it('exports only published sessions by default', () => {
    const md = buildBeehiivRecapExport({
      eventName: 'All Things AI',
      eventSlug: 'ata-2026',
      sessions: [
        {
          title: 'Published one',
          speakerName: 'A',
          newsletterSummary: 'Hello list.',
          recapPublished: true,
        },
        {
          title: 'Draft one',
          speakerName: 'B',
          newsletterSummary: 'Still draft.',
          recapPublished: false,
        },
      ],
    });
    expect(md).toContain('Published one');
    expect(md).toContain('Hello list.');
    expect(md).not.toContain('Draft one');
    expect(md).toContain('Beehiiv');
  });

  it('can include drafts when requested', () => {
    const md = buildBeehiivRecapExport({
      eventName: 'All Things AI',
      eventSlug: 'ata-2026',
      includeDrafts: true,
      sessions: [
        {
          title: 'Draft one',
          newsletterSummary: 'Still draft.',
          recapPublished: false,
        },
      ],
    });
    expect(md).toContain('Draft one');
    expect(md).toContain('(draft)');
  });

  it('builds a safe download filename', () => {
    expect(beehiivRecapExportFilename('all-things-ai-2026')).toBe(
      'all-things-ai-2026-session-recaps-beehiiv.md'
    );
  });
});
