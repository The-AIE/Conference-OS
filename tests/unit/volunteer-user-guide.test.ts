/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('volunteer user guide', () => {
  it('puts the existing recording checkbox before submit on a published need', () => {
    const guide = readFileSync('docs/user/volunteer.md', 'utf8');
    const need = guide.split('## Sign up for a published need')[1]?.split('## Prepare')[0] ?? '';
    const releaseAt = need.indexOf('Recording & photo release');
    const submitAt = need.indexOf('Submit and keep the confirmation');

    expect(releaseAt).toBeGreaterThan(-1);
    expect(submitAt).toBeGreaterThan(releaseAt);
    expect(guide).toContain('There is no photo or recording release on the interest form.');
    expect(guide).toMatch(/Until then the form does not ask for a\s+waiver\./);
  });
});
