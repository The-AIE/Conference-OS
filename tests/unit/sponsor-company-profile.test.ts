/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { act, fireEvent } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const mocks = vi.hoisted(() => ({ refresh: vi.fn(), save: vi.fn(), upload: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/lib/uploadthing', () => ({ useUploadThing: () => ({ startUpload: mocks.upload }) }));
vi.mock('@/app/(public)/sponsor/[eventSponsorId]/company-actions', () => ({
  saveCompanyProfileAction: mocks.save,
}));

import Panel from '@/app/(public)/sponsor/[eventSponsorId]/company-profile-panel';

const original = '/sponsors/garden.svg';
const next = 'https://example.ufs.sh/f/garden';
const company = { companyName: 'Garden', description: null, website: null, logoUrl: original };
function open(eventLogoUrl: string | null, uploadsEnabled = true) {
  render(createElement(Panel, { eventSponsorId: 'one', eventName: 'Summit', company, eventLogoUrl, uploadsEnabled }));
  fireEvent.click(screen.getByText('Edit profile'));
}
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const logo = (name: string) => screen.getByAltText(name).getAttribute('src');
async function submit() {
  await act(async () => { fireEvent.click(screen.getByText('Save changes')); });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.save.mockResolvedValue({ success: true });
});

it('previews unsaved public edits while preserving an explicit event logo equal to the old shared logo', () => {
  open(original, false);
  expect(screen.queryByLabelText('Upload logo')).toBeNull();
  change('Company logo URL', next);
  change('Company name', 'Garden Systems');
  change('Website', 'https://garden.example.org');
  change('Description', 'Farm tools');
  expect(screen.getByText('Garden Systems')).toBeTruthy();
  expect(screen.getByText('https://garden.example.org/')).toBeTruthy();
  expect(screen.getByText('Farm tools', { selector: 'p' })).toBeTruthy();
  expect(logo('Shared company logo')).toBe(next);
  expect(logo('Current event logo')).toBe(original);
  fireEvent.click(screen.getByText('Cancel'));
  fireEvent.click(screen.getByText('Edit profile'));
  expect(logo('Shared company logo')).toBe(original);
  expect(mocks.save).not.toHaveBeenCalled();
});

it('only stages an accepted server URL and updates both previews for an inheriting event', async () => {
  open(null);
  const file = new File(['logo'], 'image.png', { type: 'image/png' });
  const upload = async () => act(async () => {
    fireEvent.change(screen.getByLabelText('Upload logo'), { target: { files: [file] } });
  });
  mocks.upload.mockResolvedValueOnce([{ ufsUrl: next, serverData: { ok: false } }]);
  await upload();
  expect(logo('Shared company logo')).toBe(original);
  expect(screen.getByRole('alert').textContent).toContain('Upload failed');
  mocks.upload.mockResolvedValueOnce([{ serverData: { ok: true, url: next } }]);
  await upload();
  expect(mocks.upload).toHaveBeenCalledWith([file], { eventSponsorId: 'one' });
  expect(logo('Shared company logo')).toBe(next);
  expect(logo('Current event logo')).toBe(next);
  expect(mocks.save).not.toHaveBeenCalled();
  await submit();
  expect(mocks.save).toHaveBeenCalledWith('one', { companyName: 'Garden', description: '', website: '', logoUrl: next });
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it('blocks unsafe preview targets and keeps a denied edit open without resending existing artwork', async () => {
  open(null);
  change('Company logo URL', 'javascript:alert(1)');
  change('Website', 'https://127.0.0.1');
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.queryByText('https://127.0.0.1/')).toBeNull();
  await submit();
  expect(mocks.save).not.toHaveBeenCalled();
  change('Company logo URL', original);
  change('Website', '');
  change('Company name', 'New name');
  mocks.save.mockResolvedValueOnce({ success: false, error: 'Editing unavailable' });
  await submit();
  expect(mocks.save).toHaveBeenCalledWith('one', { companyName: 'New name', description: '', website: '' });
  expect(screen.getByRole('alert').textContent).toBe('Editing unavailable');
  expect(screen.getByDisplayValue('New name')).toBeTruthy();
  expect(mocks.refresh).not.toHaveBeenCalled();
});
