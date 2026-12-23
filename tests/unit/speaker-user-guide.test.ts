/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('speaker user guide', () => {
  it('pins the first-time-speaker draft lifecycle', () => {
    const guide = readFileSync('docs/user/speaker.md', 'utf8');

    expect(guide.replace(/\s+/g, ' ')).toContain(
      'Choosing first-time speaker hides the past-talk video and slides URL fields, disables their validation, and excludes those keys from your submission. Your typed drafts are preserved only while this form remains mounted; refreshing the page or unmounting the form does not preserve them.',
    );
    expect(guide.replace(/\s+/g, ' ')).toContain(
      'When other presenters are listed or the talk is linked to another speaker, the link cannot accept or decline that talk. Contact the organizer.',
    );
  });
});
