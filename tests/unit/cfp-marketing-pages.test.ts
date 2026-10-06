/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();

describe('CFP marketing pages wiring (#26 #24 #58)', () => {
  it('save-the-date page posts kind save_the_date', () => {
    const source = readFileSync(
      join(
        root,
        'src/app/(public)/events/[eventSlug]/save-the-date/save-the-date-client.tsx'
      ),
      'utf8'
    );
    expect(source).toContain("kind: 'save_the_date'");
    expect(source).toContain(`/api/events/\${eventSlug}/notify`);
  });

  it('speak interest page posts kind cfp_interest and links CFP', () => {
    const source = readFileSync(
      join(
        root,
        'src/app/(public)/events/[eventSlug]/speak/speak-interest-client.tsx'
      ),
      'utf8'
    );
    expect(source).toContain("kind: 'cfp_interest'");
    expect(source).toContain('Notify me when CFP opens');
  });

  it('closed CFP page links to speaker interest list', () => {
    const source = readFileSync(
      join(root, 'src/app/(public)/events/[eventSlug]/cfp/page.tsx'),
      'utf8'
    );
    expect(source).toContain('/speak');
    expect(source).toContain('loadPastTalkExamples');
    expect(source).toContain('pastTalkExamples');
  });

  it('CFP form surfaces past-talk examples and first-timer path', () => {
    const source = readFileSync(
      join(root, 'src/app/(public)/events/[eventSlug]/cfp/cfp-form.tsx'),
      'utf8'
    );
    expect(source).toContain('cfp-past-talk-examples');
    expect(source).toContain('firstTimeSpeaker');
    expect(source).toContain("I haven&apos;t spoken before");
    expect(source).toContain('Past talk recording URL');
    expect(source).toContain('https://staging.allthingsai.org/speakers/submission-faq');
    expect(source).toContain('https://staging.allthingsai.org/speakers/resources');
  });

  it('speaker profile links to share kit', () => {
    const source = readFileSync(
      join(
        root,
        'src/app/(public)/events/[eventSlug]/speakers/[speakerId]/page.tsx'
      ),
      'utf8'
    );
    expect(source).toContain('/share');
    expect(source).toContain("I&apos;m speaking kit");
  });

  it('middleware documents save-the-date and speak public routes', () => {
    const source = readFileSync(join(root, 'src/middleware.ts'), 'utf8');
    expect(source).toContain('/events/:eventSlug/save-the-date');
    expect(source).toContain('/events/:eventSlug/speak');
  });
});
