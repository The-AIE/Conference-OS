/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// #876: the dashboard refuses an edit or delete when the row no longer holds
// the address the administrator was shown. That only works if the panel sends
// the address from when the edit form opened, not from a later refresh.

import { createElement } from 'react';
import { act, fireEvent } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), add: vi.fn(), update: vi.fn(), remove: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/app/(public)/sponsor/[eventSponsorId]/contacts-actions', () => ({
  addSponsorContactAction: mocks.add,
  updateSponsorContactAction: mocks.update,
  removeSponsorContactAction: mocks.remove,
}));
import CompanyContactsPanel from '@/app/(public)/sponsor/[eventSponsorId]/company-contacts-panel';

const row = (id: string, name: string, email: string, isPrimary = false) => ({
  id, name, email, role: 'OTHER' as const, isPrimary, createdAt: new Date(0),
});
const panel = (contacts: ReturnType<typeof row>[]) => createElement(CompanyContactsPanel, {
  eventSponsorId: 'es1', contacts, embeddedName: 'Owner', embeddedEmail: 'owner@example.org',
});

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.update.mockResolvedValue({ success: true, warning: null });
  mocks.remove.mockResolvedValue({ success: true, warning: null });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

it('sends the address the edit form opened with, even after the list refreshes underneath it', async () => {
  const owner = row('c1', 'Owner', 'owner@example.org', true);
  const view = render(panel([owner, row('c2', 'Sam', 'sam@example.org')]));
  fireEvent.click(screen.getByLabelText('Edit Sam'));
  // Another editor reuses the row for Pat, and a refresh delivers it while the form is open.
  view.rerender(panel([owner, row('c2', 'Pat', 'pat@example.org')]));
  await act(async () => { fireEvent.submit(view.container.querySelector('form')!); });
  expect(mocks.update).toHaveBeenCalledTimes(1);
  expect(mocks.update).toHaveBeenCalledWith(
    'es1', 'c2', expect.objectContaining({ name: 'Sam', email: 'sam@example.org' }), 'sam@example.org',
  );
});

it('sends the address of the contact named in the delete confirmation', async () => {
  const view = render(panel([row('c1', 'Owner', 'owner@example.org', true), row('c2', 'Sam', 'sam@example.org')]));
  await act(async () => { fireEvent.click(screen.getByLabelText('Delete Sam')); });
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Sam'));
  expect(mocks.remove).toHaveBeenCalledWith('es1', 'c2', 'sam@example.org');
  expect(view.container.textContent).not.toContain('Delete failed');
});
