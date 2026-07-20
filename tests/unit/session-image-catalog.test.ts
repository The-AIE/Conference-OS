/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import {
  MAX_BATCH_PLAN_LIMIT,
  SESSION_IMAGE_CATALOG_SIZE,
  SESSION_IMAGE_FALLBACK_KEY,
  SESSION_IMAGE_SLOTS_PER_TRACK,
  SESSION_IMAGE_TRACKS,
  buildSessionImageBatchPlan,
  loadSessionImageCatalog,
  parseSessionImageCatalog,
  resolveSessionImageTrackKey,
  type SessionImageCatalog,
} from '../../src/lib/session-images/catalog';
import {
  parseBatchPlannerArgs,
  runBatchPlanner,
} from '../../scripts/plan-session-image-batch';

type MutableCatalog = {
  palette: { nebula_blue: string; rocket_orange: string; bg: string };
  style_suffix: string;
  count: number;
  images: Array<{
    id: string;
    track_key: string;
    track: string;
    filename: string;
    prompt: string;
  }>;
};

function mutableCopy(catalog: SessionImageCatalog): MutableCatalog {
  return structuredClone(catalog) as MutableCatalog;
}

describe('session-image catalog foundation', () => {
  it('loads the real catalog and enforces its stable 10 x 20 shape', async () => {
    const catalog = await loadSessionImageCatalog();

    expect(catalog.count).toBe(SESSION_IMAGE_CATALOG_SIZE);
    expect(catalog.images).toHaveLength(SESSION_IMAGE_CATALOG_SIZE);
    expect(new Set(catalog.images.map((image) => image.id)).size).toBe(
      SESSION_IMAGE_CATALOG_SIZE
    );
    expect(new Set(catalog.images.map((image) => image.filename)).size).toBe(
      SESSION_IMAGE_CATALOG_SIZE
    );

    for (const track of SESSION_IMAGE_TRACKS) {
      const slots = catalog.images.filter((image) => image.track_key === track.key);
      expect(slots).toHaveLength(SESSION_IMAGE_SLOTS_PER_TRACK);
      expect(slots.every((slot) => slot.track === track.name)).toBe(true);
      expect(slots.every((slot) => slot.filename === `${slot.id}.png`)).toBe(true);
      expect(slots.every((slot) => slot.prompt.endsWith(catalog.style_suffix))).toBe(true);
    }
  });

  it('rejects duplicate IDs, mismatched filenames, and prompts outside the locked suffix', async () => {
    const catalog = await loadSessionImageCatalog();

    const duplicate = mutableCopy(catalog);
    duplicate.images[1].id = duplicate.images[0].id;
    duplicate.images[1].filename = duplicate.images[0].filename;
    expect(() => parseSessionImageCatalog(duplicate)).toThrow(/duplicate image id/u);

    const mismatchedFilename = mutableCopy(catalog);
    mismatchedFilename.images[0].filename = 'wrong.png';
    expect(() => parseSessionImageCatalog(mismatchedFilename)).toThrow(
      /filename must be keynote-01\.png/u
    );

    const unlockedPrompt = mutableCopy(catalog);
    unlockedPrompt.images[0].prompt = `${'A'.repeat(40)} ${catalog.style_suffix} altered`;
    expect(() => parseSessionImageCatalog(unlockedPrompt)).toThrow(/locked style_suffix/u);
  });

  it('maps real track variants and session types while failing unknown labels to fallback', () => {
    expect(resolveSessionImageTrackKey('Closing Keynote')).toBe('keynote');
    expect(resolveSessionImageTrackKey(null, 'KEYNOTE')).toBe('keynote');
    expect(resolveSessionImageTrackKey('Workshops')).toBe('workshop');
    expect(resolveSessionImageTrackKey(null, 'WORKSHOP')).toBe('workshop');
    expect(resolveSessionImageTrackKey('AI Governance/Security/Compliance')).toBe(
      'governance-security'
    );
    expect(resolveSessionImageTrackKey('AI in the Enterprise')).toBe('enterprise');
    expect(resolveSessionImageTrackKey('Unmapped future track', 'TALK')).toBe(
      SESSION_IMAGE_FALLBACK_KEY
    );
  });

  it('builds deterministic, paginated plans capped at 20 requests', async () => {
    const catalog = await loadSessionImageCatalog();
    const first = buildSessionImageBatchPlan(catalog, { trackKey: 'keynote', limit: 3 });
    const repeated = buildSessionImageBatchPlan(catalog, { trackKey: 'keynote', limit: 3 });
    const second = buildSessionImageBatchPlan(catalog, {
      trackKey: 'keynote',
      offset: 3,
      limit: 3,
    });

    expect(first).toEqual(repeated);
    expect(first).toMatchObject({
      dryRun: true,
      executionEnabled: false,
      count: 3,
      totalMatchingSlots: 20,
      hasMore: true,
      nextOffset: 3,
    });
    expect(first.requests.map((request) => request.libraryId)).toEqual([
      'keynote-01',
      'keynote-02',
      'keynote-03',
    ]);
    expect(new Set(first.requests.map((request) => request.seed)).size).toBe(3);
    expect(second.requests.map((request) => request.libraryId)).toEqual([
      'keynote-04',
      'keynote-05',
      'keynote-06',
    ]);
    expect(() => buildSessionImageBatchPlan(catalog, { limit: MAX_BATCH_PLAN_LIMIT + 1 }))
      .toThrow(/limit must be an integer/u);
  });

  it('parses and runs the stdout-only CLI contract without provider or URL fields', async () => {
    expect(parseBatchPlannerArgs(['--track', 'Closing Keynote', '--offset', '19', '--limit', '1']))
      .toEqual({
        help: false,
        options: { trackKey: 'keynote', offset: 19, limit: 1 },
      });
    expect(() => parseBatchPlannerArgs(['--track', 'unknown'])).toThrow(/Unknown/u);

    const output = await runBatchPlanner(['--track', 'workshop', '--limit', '1']);
    const parsed: unknown = JSON.parse(output) as unknown;
    expect(parsed).toMatchObject({
      dryRun: true,
      executionEnabled: false,
      count: 1,
      requests: [{ libraryId: 'workshop-01', aspectRatio: '16:9', resolution: '2K' }],
    });
    expect(output).not.toMatch(/"(?:url|endpoint|apiKey|databaseUrl)"/iu);
  });

  it('executes the CLI entry point and emits the requested bounded page', () => {
    const script = path.join(process.cwd(), 'scripts', 'plan-session-image-batch.ts');
    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', script, '--track', 'Closing Keynote', '--offset', '19', '--limit', '1'],
      { cwd: process.cwd(), encoding: 'utf8' }
    );

    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      dryRun: true,
      executionEnabled: false,
      count: 1,
      hasMore: false,
      requests: [{ libraryId: 'keynote-20' }],
    });
  });
});
