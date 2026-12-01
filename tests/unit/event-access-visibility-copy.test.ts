/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
vi.mock('@/app/(admin)/organizer/events/[slug]/settings/actions', () => ({ updateEventVisibility: vi.fn() }));
import { getFieldHelp } from '@/lib/field-help';
import VisibilitySection, { SAVING_ACCESS_HINT } from '@/app/(admin)/organizer/events/[slug]/settings/sections/visibility';
it('describes the enforced public, private, and password access rules in full (#528)', () => {
  expect(SAVING_ACCESS_HINT).toBe('Saving will require guests to unlock event pages, downloads, APIs, and share images.');
  expect(getFieldHelp('event-settings.visibility')?.hint).toBe('Published public events are open to visitors. Private events require an unlock password or event staff access.');
  for (const hasAccessPassword of [false, true]) {
    const text = renderToStaticMarkup(createElement(VisibilitySection, { event: {
      id: 'event', slug: 'gated', visibility: 'PRIVATE', hasAccessPassword,
    } })).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Published and completed public events can be viewed without an unlock.');
    expect(text).toContain('Hidden from listings. Event staff can open it. Add a password to let guests unlock access.');
    expect(text).toContain(hasAccessPassword
      ? 'Clear access password (only event staff will retain access)'
      : 'No password: only event staff can view this private event.');
    if (hasAccessPassword) expect(text).toContain('A password is set. Guests must unlock event pages, downloads, APIs, and share images.');
  }
});
