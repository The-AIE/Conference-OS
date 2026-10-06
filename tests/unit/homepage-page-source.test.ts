/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(join(process.cwd(), 'src/app/(public)/page.tsx'), 'utf8');
const eventSource = readFileSync(join(process.cwd(), 'src/app/(public)/events/[eventSlug]/page.tsx'), 'utf8');
describe('organization directory and event marketing boundaries (#2167)', () => {
  it('opens the organization root on upcoming events without loading a marketing campaign', () => {
    expect(source).toContain('<EventDirectoryPage mode="upcoming" />');
    expect(source).not.toContain('loadHomepageCampaignState');
    expect(source).not.toContain('renderHomepage');
    expect(source).not.toContain('<main');
  });
  it('preserves the real registry rendering on the featured event route', () => {
    expect(eventSource).toContain('renderHomepage(campaignState.eventPlan, RENDERERS, ctx)');
    expect(eventSource).toContain('onFeaturedEventPage: true');
  });
});
