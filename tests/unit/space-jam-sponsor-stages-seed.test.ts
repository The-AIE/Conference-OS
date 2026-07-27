/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #735 — AI Space Jam demo sponsors: explicit pipelineStage spread across
 * tiers (COMMITTED at multiple levels, some PAID, ≥1 PROSPECT). Assert against
 * seed source (readFileSync) so we never need a live DB.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const SEED = join(ROOT, 'scripts', 'seed-ai-space-jam.ts');
const src = readFileSync(SEED, 'utf8');

const sponsorsStart = src.indexOf('const SPONSORS: SponsorSeed[]');
const sponsorsEnd = src.indexOf('];', sponsorsStart);
const sponsorsBlock =
  sponsorsStart >= 0 && sponsorsEnd >= 0
    ? src.slice(sponsorsStart, sponsorsEnd + 2)
    : '';

/**
 * Parse each top-level sponsor object by walking braces after companyName.
 * Avoids brittle single-regex capture of optional trailing fields.
 */
function parseSponsorEntries(block: string): Array<{
  companyName: string;
  tierName: string;
  paid: boolean;
  pipelineStage: string | null;
}> {
  const entries: Array<{
    companyName: string;
    tierName: string;
    paid: boolean;
    pipelineStage: string | null;
  }> = [];

  const nameRe = /companyName:\s*"([^"]+)"/g;
  let nameMatch: RegExpExecArray | null;
  while ((nameMatch = nameRe.exec(block)) !== null) {
    const companyName = nameMatch[1]!;
    // Object started at the nearest `{` before companyName.
    const objStart = block.lastIndexOf('{', nameMatch.index);
    if (objStart < 0) continue;
    let depth = 0;
    let objEnd = -1;
    for (let i = objStart; i < block.length; i++) {
      const ch = block[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          objEnd = i;
          break;
        }
      }
    }
    if (objEnd < 0) continue;
    const obj = block.slice(objStart, objEnd + 1);
    const tier = obj.match(/tierName:\s*"([^"]+)"/)?.[1];
    const paidRaw = obj.match(/paid:\s*(true|false)/)?.[1];
    const stage = obj.match(
      /pipelineStage:\s*"(PROSPECT|COMMITTED|PAID)"/
    )?.[1];
    if (!tier || paidRaw == null) continue;
    entries.push({
      companyName,
      tierName: tier,
      paid: paidRaw === 'true',
      pipelineStage: stage ?? null,
    });
  }
  return entries;
}

describe('AI Space Jam sponsor pipeline stages seed (#735)', () => {
  const sponsors = parseSponsorEntries(sponsorsBlock);

  it('defines SPONSORS with pipelineStage on the seed type and create path', () => {
    expect(sponsorsBlock.length).toBeGreaterThan(200);
    expect(src).toMatch(/type SponsorSeed = \{[\s\S]*pipelineStage\?/);
    expect(src).toMatch(/pipelineStage:\s*s\.pipelineStage/);
  });

  it('assigns explicit pipelineStage to every demo sponsor', () => {
    expect(sponsors.length).toBeGreaterThanOrEqual(10);
    for (const s of sponsors) {
      expect(s.pipelineStage).toBeTruthy();
      expect(['PROSPECT', 'COMMITTED', 'PAID']).toContain(s.pipelineStage);
    }
  });

  it('spreads COMMITTED across multiple tiers, has PAID and ≥1 PROSPECT', () => {
    const byStage = {
      PROSPECT: sponsors.filter((s) => s.pipelineStage === 'PROSPECT'),
      COMMITTED: sponsors.filter((s) => s.pipelineStage === 'COMMITTED'),
      PAID: sponsors.filter((s) => s.pipelineStage === 'PAID'),
    };

    expect(byStage.PROSPECT.length).toBeGreaterThanOrEqual(1);
    expect(byStage.PAID.length).toBeGreaterThanOrEqual(2);
    expect(byStage.COMMITTED.length).toBeGreaterThanOrEqual(3);

    const committedTiers = new Set(byStage.COMMITTED.map((s) => s.tierName));
    // Presenting / Gold / Silver / Community called out in #735
    expect(committedTiers.size).toBeGreaterThanOrEqual(3);
    for (const tier of ['Presenting', 'Gold', 'Silver', 'Community'] as const) {
      const inTier = sponsors.filter((s) => s.tierName === tier);
      expect(inTier.length).toBeGreaterThan(0);
    }
  });

  it('keeps paid flag consistent with pipelineStageWriteSideEffects', () => {
    for (const s of sponsors) {
      if (s.pipelineStage === 'PAID') {
        expect(s.paid).toBe(true);
      } else {
        expect(s.paid).toBe(false);
      }
    }
  });
});
