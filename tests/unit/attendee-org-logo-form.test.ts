/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { fireEvent, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const mocks = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn() }));
vi.mock('@/app/(admin)/organizer/events/[slug]/settings/actions', () => ({
  createAttendeeOrganizationForForm: mocks.create, updateAttendeeOrganizationForForm: mocks.update,
  deleteAttendeeOrganization: vi.fn(), reorderAttendeeOrganizations: vi.fn(),
}));
vi.mock('@/lib/uploadthing', () => ({ UploadButton: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
import AttendeeOrganizationsSection from '@/app/(admin)/organizer/events/[slug]/settings/sections/attendee-organizations';

const error = 'Organization logo URL host "staging.example.org" is not allowed by this site’s image policy.';
const logoLabel = 'Logo (optional) — upload or paste a URL';
const initialOrgs = [
  { id: 'one', name: 'One', logoUrl: 'https://legacy.example.org/logo.png', displayOrder: 0 },
  { id: 'two', name: 'Two', logoUrl: '/org-marks/two.svg', displayOrder: 1 },
];
beforeEach(() => { vi.clearAllMocks(); });
function setup() { render(createElement(AttendeeOrganizationsSection, { eventId: 'event-1', initialOrgs })); }
function change(label: string, value: string) { fireEvent.change(screen.getByLabelText(label), { target: { value } }); }
function assertLinked(label: string) {
  const input = screen.getByLabelText(label);
  const alert = screen.getByText(error);
  expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(alert.id);
  expect(input.getAttribute('aria-invalid')).toBe('true');
}
it('shows the exact create error beside the associated field and keeps manual input', async () => {
  mocks.create.mockResolvedValue(JSON.parse(JSON.stringify({ success: false, error })));
  setup(); change('Name', 'New'); change(logoLabel, 'https://staging.example.org/logo.png');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await screen.findByText(error);
  assertLinked(logoLabel);
  expect((screen.getByLabelText(logoLabel) as HTMLInputElement).value).toBe('https://staging.example.org/logo.png');
  change(logoLabel, '/org-marks/new.svg');
  expect(screen.queryByText(error)).toBeNull();
});
it('keeps update errors separate from the add field and other edit rows', async () => {
  mocks.update.mockResolvedValue(JSON.parse(JSON.stringify({ success: false, error })));
  setup(); change('Logo for One', 'https://staging.example.org/logo.png');
  fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
  await screen.findByText(error); assertLinked('Logo for One');
  expect(screen.getByLabelText(logoLabel).getAttribute('aria-invalid')).toBeNull();
  expect(screen.getByLabelText('Logo for Two').getAttribute('aria-invalid')).toBeNull();
  expect((screen.getByLabelText('Logo for One') as HTMLInputElement).value).toBe('https://staging.example.org/logo.png');
  expect((screen.getAllByRole('button', { name: 'Save' })[0] as HTMLButtonElement).disabled).toBe(false);
});
it.each(['/org-marks/new.svg?x=1#mark', '/org-marks/NEW.SVG'])('passes a portable org mark through the client guard: %s', async logoUrl => {
  mocks.create.mockResolvedValue({ success: true, organization: { id: 'new', name: 'New', logoUrl, displayOrder: 2 } });
  setup(); change('Name', 'New'); change(logoLabel, logoUrl);
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledWith('event-1', { name: 'New', logoUrl }));
  expect((await screen.findByLabelText('Name for New') as HTMLInputElement).value).toBe('New');
  expect((screen.getByLabelText('Logo for New') as HTMLInputElement).value).toBe(logoUrl);
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText(logoLabel) as HTMLInputElement).value).toBe('');
  expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true);
});
it.each(['/uploads/logo.png', '//evil.example/logo.svg', '/\\evil.example/logo.svg', '/org-marks/sub/logo.svg', '/org-marks/.svg'])('rejects other relative inputs before calling an action: %s', async logoUrl => {
  setup(); change('Name', 'New'); change(logoLabel, logoUrl);
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(mocks.create).not.toHaveBeenCalled();
  expect(screen.getByLabelText(logoLabel).getAttribute('aria-invalid')).toBe('true');
});
it('allows an unrelated edit when the existing legacy logo fails the client guard', async () => {
  mocks.update.mockResolvedValue({ success: true, organization: { ...initialOrgs[0], name: 'Renamed', logoUrl: '/legacy-logo.png' } });
  render(createElement(AttendeeOrganizationsSection, { eventId: 'event-1', initialOrgs: [{ ...initialOrgs[0], logoUrl: '/legacy-logo.png' }] }));
  change('Name for One', 'Renamed');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(mocks.update).toHaveBeenCalledWith('event-1', 'one', { name: 'Renamed', logoUrl: '/legacy-logo.png' }));
  expect((await screen.findByLabelText('Name for Renamed') as HTMLInputElement).value).toBe('Renamed');
  expect((screen.getByLabelText('Logo for Renamed') as HTMLInputElement).value).toBe('/legacy-logo.png');
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
});

it('synchronizes the saved row to the normalized response and clears Save without losing other drafts', async () => {
  mocks.update.mockResolvedValue({ success: true, organization: { ...initialOrgs[0], name: 'Acme', logoUrl: '/org-marks/acme.svg' } });
  setup();
  change('Name for One', ' Acme ');
  change('Logo for One', 'https://staging.example.org/org-marks/acme.svg');
  change('Logo for Two', '/org-marks/draft.svg');
  fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
  await waitFor(() => {
    expect((screen.getByLabelText('Name for Acme') as HTMLInputElement).value).toBe('Acme');
    expect((screen.getByLabelText('Logo for Acme') as HTMLInputElement).value).toBe('/org-marks/acme.svg');
    const row = screen.getByLabelText('Name for Acme').closest('li')!;
    expect((within(row).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(row).getByRole('button', { name: 'Remove Acme' }) as HTMLButtonElement).disabled).toBe(false);
  });
  expect((screen.getByLabelText('Logo for Two') as HTMLInputElement).value).toBe('/org-marks/draft.svg');
  expect((screen.getAllByRole('button', { name: 'Save' })[1] as HTMLButtonElement).disabled).toBe(false);
});
