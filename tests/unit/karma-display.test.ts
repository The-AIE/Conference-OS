/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { DEFAULT_KARMA_ACTIVITIES } from '@/lib/karma';
import {
  formatKarmaActivityHelpHint,
  karmaActivityFieldHelpKey,
} from '@/lib/karma-display';

describe('formatKarmaActivityHelpHint (no-drift from catalog)', () => {
  it('embeds the exact catalog points for every default activity', () => {
    for (const activity of DEFAULT_KARMA_ACTIVITIES) {
      const hint = formatKarmaActivityHelpHint(activity);
      expect(hint).toContain(`${activity.points} point`);
      expect(hint).toContain(activity.label);
      if (activity.description) {
        expect(hint).toContain(activity.description);
      }
    }
  });

  it('matches refer_click and refer_signup point values from the catalog', () => {
    const referClick = DEFAULT_KARMA_ACTIVITIES.find(
      (a) => a.key === 'refer_click'
    );
    const referSignup = DEFAULT_KARMA_ACTIVITIES.find(
      (a) => a.key === 'refer_signup'
    );
    expect(referClick).toBeDefined();
    expect(referSignup).toBeDefined();

    const clickHint = formatKarmaActivityHelpHint(referClick!);
    const signupHint = formatKarmaActivityHelpHint(referSignup!);

    // Displayed popover points === catalog points (acceptance: no drift).
    expect(clickHint).toMatch(/: 5 points\./);
    expect(signupHint).toMatch(/: 50 points\./);
    expect(clickHint).not.toMatch(/: 40 points\./);
    expect(signupHint).not.toMatch(/: 40 points\./);
  });

  it('uses singular "point" for 1 pt activities', () => {
    expect(
      formatKarmaActivityHelpHint({
        label: 'Tiny',
        points: 1,
        description: 'One point only.',
      })
    ).toBe('Tiny: 1 point. One point only.');
  });

  it('builds stable field keys for FieldHelp', () => {
    expect(karmaActivityFieldHelpKey('refer_click')).toBe('karma.refer_click');
  });
});
