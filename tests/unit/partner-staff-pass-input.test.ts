/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * The organizer's staff-pass box accepts whole numbers only. A decimal is
 * rejected rather than silently truncated to a different allotment.
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/app/(admin)/organizer/events/[slug]/sponsorship/actions', () => ({
  setCompAllotmentOverrideAction: vi.fn(),
}));
vi.mock('../../src/app/(admin)/organizer/events/[slug]/sponsorship/invite-actions', () => ({
  invitePartnerToOnboardingAction: vi.fn(),
}));
vi.mock('../../src/app/(admin)/organizer/events/[slug]/community-partners/actions', () => ({
  createPartnerCodeAction: vi.fn(),
  setPartnerCodePublishedAction: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { parseStaffPassInput } from '../../src/app/(admin)/organizer/events/[slug]/community-partners/partner-manage-panel';

describe('parseStaffPassInput', () => {
  it('treats blank as the level default', () => {
    expect(parseStaffPassInput('')).toEqual({ ok: true, value: null });
    expect(parseStaffPassInput('   ')).toEqual({ ok: true, value: null });
  });

  it('accepts whole numbers, including 0', () => {
    expect(parseStaffPassInput('0')).toEqual({ ok: true, value: 0 });
    expect(parseStaffPassInput(' 12 ')).toEqual({ ok: true, value: 12 });
    expect(parseStaffPassInput('9007199254740991')).toEqual({ ok: true, value: Number.MAX_SAFE_INTEGER });
  });

  it.each(['2.5', '3.0', '1e2', '-1', '4 passes', 'abc', '0x10', '9007199254740992', '1'.repeat(400)])(
    'rejects %j instead of truncating it',
    (text) => {
      expect(parseStaffPassInput(text)).toEqual({
        ok: false,
        error: 'Staff passes must be a whole number, 0 or more.',
      });
    }
  );
});
