/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const MIGRATION =
  'prisma/migrations/20260906230000_session_speaker_blurb_1848/migration.sql';

describe('speaker blurb storage and projection contract (#1848)', () => {
  it('adds one nullable Session column with no default or backfill', async () => {
    const [schema, migration] = await Promise.all([
      readFile('prisma/schema.prisma', 'utf8'),
      readFile(MIGRATION, 'utf8'),
    ]);

    expect(schema).toMatch(/model Session \{[\s\S]*speakerBio\s+String\?[\s\S]*speakerBlurb\s+String\?/);
    expect(schema).not.toMatch(/speakerBlurb\s+String\?\s+@default/);
    expect(migration).toContain(
      'ALTER TABLE "Session" ADD COLUMN "speakerBlurb" TEXT;'
    );
    const executableSql = migration
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');
    expect(executableSql).not.toMatch(/\bDEFAULT\b|\bNOT NULL\b|\bUPDATE\b/i);
  });

  it('projects the stored value for a future renderer without rendering it in the grid', async () => {
    const [page, pastSpeakers] = await Promise.all([
      // #1973: the past-speaker projection moved from the root page into the
      // shared render-context builder (both `/` and the featured event's page).
      readFile('src/lib/homepage-render-context.ts', 'utf8'),
      readFile('src/components/past-speakers.tsx', 'utf8'),
    ]);

    expect(page).toMatch(/blurb:\s*s\.speakerBlurb/);
    expect(pastSpeakers).toMatch(/interface PastSpeaker \{[\s\S]*blurb\?: string \| null/);
    expect(pastSpeakers).not.toContain('speaker.blurb');
  });
});
