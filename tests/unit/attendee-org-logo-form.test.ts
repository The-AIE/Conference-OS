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
  createAttendeeOrganization: mocks.create, updateAttendeeOrganization: mocks.update,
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
  mocks.create.mockResolvedValue(JSON.parse(JSON.stringify({ success: false, field: 'logo', error })));
  setup(); change('Name', 'New'); change(logoLabel, 'https://staging.example.org/logo.png');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await screen.findByText(error);
  assertLinked(logoLabel);
  expect((screen.getByLabelText(logoLabel) as HTMLInputElement).value).toBe('https://staging.example.org/logo.png');
  change(logoLabel, '/org-marks/new.svg');
  expect(screen.queryByText(error)).toBeNull();
});
it('keeps update errors separate from the add field and other edit rows', async () => {
  mocks.update.mockResolvedValue(JSON.parse(JSON.stringify({ success: false, field: 'logo', error })));
  setup(); change('Logo for One', 'https://staging.example.org/logo.png');
  fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
  await screen.findByText(error); assertLinked('Logo for One');
  expect(screen.getByLabelText(logoLabel).getAttribute('aria-invalid')).toBeNull();
  expect(screen.getByLabelText('Logo for Two').getAttribute('aria-invalid')).toBeNull();
  expect((screen.getByLabelText('Logo for One') as HTMLInputElement).value).toBe('https://staging.example.org/logo.png');
  expect((screen.getAllByRole('button', { name: 'Save' })[0] as HTMLButtonElement).disabled).toBe(false);
});
it.each(['/org-marks/new.svg?x=1#mark', '/uploads/logo.png', '/org-marks/sub/logo.svg', '/org-marks/.svg'])('passes a safe portable logo through the client guard: %s', async logoUrl => {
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
it.each(['/org-marks/NEW.SVG', '/api/action.png', '/sign-out', '/', 'relative/logo.png', '//evil.example/logo.svg', '/\\evil.example/logo.svg', '/a/../logo.svg', '/org-marks/%2e%2e/logo.svg'])('rejects other relative inputs before calling an action: %s', async logoUrl => {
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

for (const mode of ['add', 'update'] as const) {
  it.each(['network', 'deleted row', 'unexpected'])(`${mode} keeps ${'%s'} failures out of logo validation and preserves drafts`, async failure => {
    const action = mode === 'add' ? mocks.create : mocks.update;
    action.mockRejectedValueOnce(new Error('Private server detail: ' + failure));
    setup();
    const nameLabel = mode === 'add' ? 'Name' : 'Name for One';
    const imageLabel = mode === 'add' ? logoLabel : 'Logo for One';
    change(nameLabel, 'Draft'); change(imageLabel, 'https://images.unsplash.com/draft.png');
    fireEvent.click(mode === 'add' ? screen.getByRole('button', { name: 'Add' }) : screen.getAllByRole('button', { name: 'Save' })[0]);
    await screen.findByText(mode === 'add' ? 'Failed to add organization. Please try again.' : 'Failed to update organization. Please try again.');
    expect(screen.queryByText(/Private server detail/)).toBeNull();
    expect(screen.getByLabelText(imageLabel).getAttribute('aria-invalid')).toBeNull();
    expect(screen.getByLabelText(nameLabel).getAttribute('aria-invalid')).toBeNull();
    expect((screen.getByLabelText(imageLabel) as HTMLInputElement).value).toBe('https://images.unsplash.com/draft.png');
    expect((screen.getByLabelText(nameLabel) as HTMLInputElement).value).toBe('Draft');
  });
  it(`${mode} associates a name failure only with its name field and clears it on edit`, async () => {
    (mode === 'add' ? mocks.create : mocks.update).mockResolvedValueOnce({ success: false, field: 'name', error: 'Organization name is too long.' });
    setup();
    const nameLabel = mode === 'add' ? 'Name' : 'Name for One';
    const imageLabel = mode === 'add' ? logoLabel : 'Logo for One';
    change(nameLabel, 'x'.repeat(201));
    fireEvent.click(mode === 'add' ? screen.getByRole('button', { name: 'Add' }) : screen.getAllByRole('button', { name: 'Save' })[0]);
    const alert = await screen.findByText('Organization name is too long.');
    expect(screen.getByLabelText(nameLabel).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByLabelText(nameLabel).getAttribute('aria-describedby')?.split(' ')).toContain(alert.id);
    expect(screen.getByLabelText(imageLabel).getAttribute('aria-invalid')).toBeNull();
    expect((screen.getByLabelText(nameLabel) as HTMLInputElement).value).toBe('x'.repeat(201));
    change(nameLabel, 'Corrected');
    expect(screen.queryByText('Organization name is too long.')).toBeNull();
  });
  it(`${mode} removes a rejected preview and reevaluates an edited candidate`, async () => {
    (mode === 'add' ? mocks.create : mocks.update).mockResolvedValueOnce({ success: false, field: 'logo', error });
    setup();
    const label = mode === 'add' ? logoLabel : 'Logo for One';
    if (mode === 'add') change('Name', 'Draft');
    change(label, 'https://staging.example.org/logo.png');
    fireEvent.click(mode === 'add' ? screen.getByRole('button', { name: 'Add' }) : screen.getAllByRole('button', { name: 'Save' })[0]);
    await screen.findByText(error);
    const field = screen.getByLabelText(label).closest('.space-y-1')!;
    expect(field.querySelector('img')).toBeNull();
    change(label, 'https://images.unsplash.com/new.png');
    expect(field.querySelector('img')?.getAttribute('src')).toBe('https://images.unsplash.com/new.png');
    expect(screen.queryByText(error)).toBeNull();
  });
}

it.each(['add', 'update'])('keeps a rejected %s preview absent during a retry of the same URL', async mode => {
  const action = mode === 'add' ? mocks.create : mocks.update;
  action.mockResolvedValueOnce({ success: false, field: 'logo', error });
  setup();
  const label = mode === 'add' ? logoLabel : 'Logo for One';
  const button = () => mode === 'add' ? screen.getByRole('button', { name: 'Add' }) : screen.getAllByRole('button', { name: 'Save' })[0];
  if (mode === 'add') change('Name', 'Draft');
  change(label, 'https://staging.example.org/logo.png');
  fireEvent.click(button());
  await screen.findByText(error);
  let finish!: (result: unknown) => void;
  action.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(button());
  await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
  const field = screen.getByLabelText(label).closest('.space-y-1')!;
  expect(field.querySelector('img')).toBeNull();
  finish({ success: false, field: 'name', error: 'Organization name is too long.' });
  await screen.findByText('Organization name is too long.');
  expect(field.querySelector('img')).toBeNull();
});

for (const mode of ['add', 'update'] as const) {
  it.each(['re-paste', 'whitespace'])
  (`${mode} keeps a rejected preview suppressed after %s until a new candidate is saved`, async edit => {
    const action = mode === 'add' ? mocks.create : mocks.update;
    action.mockResolvedValueOnce({ success: false, field: 'logo', error });
    setup();
    const label = mode === 'add' ? logoLabel : 'Logo for One';
    const button = () => mode === 'add' ? screen.getByRole('button', { name: 'Add' }) : screen.getAllByRole('button', { name: 'Save' })[0];
    const rejected = 'https://staging.example.org/logo.png';
    // URL inputs strip ASCII whitespace in browsers, but preserve NBSP. Both
    // forms reach the same trimmed server candidate without changing input type.
    const initial = edit === 're-paste' ? `\u00a0${rejected}` : rejected;
    const equivalent = edit === 're-paste' ? rejected : `${rejected}\u00a0`;
    if (mode === 'add') change('Name', 'Draft');
    const input = screen.getByLabelText(label) as HTMLInputElement;
    expect(input.type).toBe('url');
    change(label, initial);
    fireEvent.click(button());
    await screen.findByText(error);
    const field = input.closest('.space-y-1')!;
    expect(field.querySelector('img')).toBeNull();
    change(label, equivalent);
    expect(input.value).toBe(equivalent);
    assertLinked(label);
    expect(field.querySelector('img')).toBeNull();
    change(label, `${rejected} `);
    expect(input.value).toBe(rejected);
    assertLinked(label);
    expect(field.querySelector('img')).toBeNull();
    change(label, rejected);
    assertLinked(label);
    expect(field.querySelector('img')).toBeNull();
    const logoUrl = 'https://images.unsplash.com/new.png';
    const organization = { ...initialOrgs[0], id: mode === 'add' ? 'new' : 'one', name: mode === 'add' ? 'Draft' : 'One', logoUrl };
    action.mockResolvedValueOnce({ success: true, organization });
    change(label, logoUrl);
    expect(screen.queryByText(error)).toBeNull();
    expect(field.querySelector('img')?.getAttribute('src')).toBe(logoUrl);
    fireEvent.click(button());
    await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    expect(action.mock.calls[1].at(-1)).toEqual({ name: organization.name, logoUrl });
    await waitFor(() => expect((screen.getByLabelText(`Logo for ${organization.name}`) as HTMLInputElement).value).toBe(logoUrl));
  });
}

it('explains the upload limits and install-owned SVG path for every organization logo field', () => {
  setup();
  const hint = 'Upload a PNG, JPG, or WebP (max 4MB), paste an allowed HTTPS image URL, or use an existing site path starting with one / (including /org-marks/<filename>.svg). SVG uploads are not accepted.';
  for (const label of [logoLabel, 'Logo for One', 'Logo for Two']) {
    const input = screen.getByLabelText(label);
    expect(document.getElementById(`${input.id}-hint`)?.textContent).toBe(hint);
    expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(`${input.id}-hint`);
  }
});

it('edits and adds the portable raster value returned by a save', async () => {
  mocks.update.mockResolvedValueOnce({ success: true, organization: { ...initialOrgs[0], logoUrl: '/brand/logo.png' } });
  setup(); change('Logo for One', 'https://install.example.org/brand/logo.png');
  fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
  await waitFor(() => expect((screen.getByLabelText('Logo for One') as HTMLInputElement).value).toBe('/brand/logo.png'));
  mocks.update.mockResolvedValueOnce({ success: true, organization: { ...initialOrgs[0], logoUrl: '/brand/logo.png?v=2' } });
  change('Logo for One', '/brand/logo.png?v=2');
  fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[0]);
  await waitFor(() => expect(mocks.update).toHaveBeenLastCalledWith('event-1', 'one', { name: 'One', logoUrl: '/brand/logo.png?v=2' }));
  await waitFor(() => expect((screen.getAllByRole('button', { name: 'Save' })[0] as HTMLButtonElement).disabled).toBe(true));
  mocks.create.mockResolvedValueOnce({ success: true, organization: { id: 'new', name: 'New', logoUrl: '/brand/logo.png?v=2', displayOrder: 2 } });
  change('Name', 'New'); change(logoLabel, '/brand/logo.png?v=2');
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  await screen.findByLabelText('Logo for New');
  expect(mocks.create).toHaveBeenCalledWith('event-1', { name: 'New', logoUrl: '/brand/logo.png?v=2' });
});
