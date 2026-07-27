/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #735 — public sponsors page filter: COMMITTED + PAID public; PROSPECT hidden.
 */
import { describe, expect, it } from 'vitest';
import {
  filterPublicEventSponsors,
  isPublicEventSponsor,
  isPublicSponsorPipelineStage,
  publicEventSponsorWhere,
  PUBLIC_SPONSOR_PIPELINE_STAGES,
} from '@/lib/public-sponsors';

describe('public sponsor pipeline visibility (#735)', () => {
  it('PUBLIC_SPONSOR_PIPELINE_STAGES is COMMITTED + PAID only', () => {
    expect(PUBLIC_SPONSOR_PIPELINE_STAGES).toEqual(['COMMITTED', 'PAID']);
    expect(isPublicSponsorPipelineStage('COMMITTED')).toBe(true);
    expect(isPublicSponsorPipelineStage('PAID')).toBe(true);
    expect(isPublicSponsorPipelineStage('PROSPECT')).toBe(false);
  });

  it('includes COMMITTED and PAID; excludes PROSPECT and unpaid null', () => {
    expect(
      isPublicEventSponsor({ paid: false, pipelineStage: 'COMMITTED' })
    ).toBe(true);
    expect(isPublicEventSponsor({ paid: true, pipelineStage: 'PAID' })).toBe(
      true
    );
    expect(isPublicEventSponsor({ paid: true, pipelineStage: null })).toBe(
      true
    );
    // unpaid + null must NOT leak to public (no silent COMMITTED inference)
    expect(isPublicEventSponsor({ paid: false, pipelineStage: null })).toBe(
      false
    );
    expect(
      isPublicEventSponsor({ paid: false, pipelineStage: 'PROSPECT' })
    ).toBe(false);
  });

  it('paid wins over an explicit PROSPECT stage', () => {
    expect(
      isPublicEventSponsor({ paid: true, pipelineStage: 'PROSPECT' })
    ).toBe(true);
  });

  it('filterPublicEventSponsors drops PROSPECT and unpaid null', () => {
    const rows = [
      { id: 'a', paid: true, pipelineStage: 'PAID' as const },
      { id: 'b', paid: false, pipelineStage: 'COMMITTED' as const },
      { id: 'c', paid: false, pipelineStage: 'PROSPECT' as const },
      { id: 'd', paid: false, pipelineStage: null },
    ];
    const publicRows = filterPublicEventSponsors(rows);
    expect(publicRows.map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('publicEventSponsorWhere is paid OR explicit COMMITTED/PAID', () => {
    expect(publicEventSponsorWhere()).toEqual({
      OR: [
        { paid: true },
        { pipelineStage: { in: ['COMMITTED', 'PAID'] } },
      ],
    });
  });
});
