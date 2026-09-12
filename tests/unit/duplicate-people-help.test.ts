/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { extractHelpSection, getContextualHelpByFeature } from '@/lib/contextual-help';
import { readHelpGuide } from '@/lib/help-content';
import { ALREADY_REGISTERED_MESSAGE } from '@/lib/registrations/existing';

describe('Duplicate people checks help article (#2001)', () => {
  it('resolves the organizer feature to a real section that explains the checks', async () => {
    const entry = getContextualHelpByFeature('organizer-duplicate-people-checks');
    expect(entry).toMatchObject({
      guide: 'crm-partners-support',
      section: 'duplicate-people-checks',
    });

    const guide = await readHelpGuide(entry!.guide);
    const section = extractHelpSection(guide?.content ?? '', entry!.section);

    expect(section).toContain('# Duplicate people checks');
    // The article quotes the exact message attendees see.
    expect(section).toContain(ALREADY_REGISTERED_MESSAGE);
    expect(section).toContain('ALREADY_REGISTERED');
    const prose = (section ?? '').replace(/\s+/g, ' ');
    expect(prose).toContain("unpaid checkouts, including unpaid invoices");
    expect(prose).toContain('never to the address typed into the form');
    expect(prose).not.toContain("couldn't complete");
    expect(section).toContain('Clerk dashboard');
  });
});
