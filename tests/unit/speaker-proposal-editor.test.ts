/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { cfpEditSchema, cfpSubmissionSchema } from '@/lib/cfp-validation';
import { render, screen } from '../helpers/component-render';
import EditProposalPage from '@/app/(public)/speaker/submissions/[id]/edit/page';

const mocks = vi.hoisted(() => ({
  actor: vi.fn(), configured: true, read: vi.fn(), save: vi.fn(), matches: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({
  get isClerkConfigured() { return mocks.configured; }, requirePageActor: mocks.actor,
}));
vi.mock('@/lib/db', () => ({
  prisma: { $queryRaw: mocks.matches, cfpSubmission: { findFirst: mocks.read } },
}));
vi.mock('@/app/(public)/speaker/submission-actions', () => ({ editCfpSubmission: mocks.save }));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('Not found'); } }));

const fields = {
  firstName: 'Lisa', lastName: 'Cloud', bio: 'Experienced in weather forecasting and satellite imagery.',
  photoUrl: 'https://example.org/lisa.png', jobTitle: 'Observer', organization: 'Lab',
  linkedinUrl: 'https://example.org/lisa', xHandle: '@cloud', youtubeUrl: 'https://example.org/channel',
  websiteUrl: 'https://example.org/site', talkTitle: 'Weather patterns', talkAbstract: 'Forecasting. '.repeat(9),
  talkFormat: 'SESSION', talkLevel: 'ADVANCED', speakerNotes: 'Projector',
  videoUrl: 'https://example.org/video', slidesUrl: 'https://example.org/slides',
};
const person = { name: 'River Hill', organization: 'NWS', jobTitle: 'Scientist', linkedinUrl: 'https://example.org/river' };
const row = {
  ...fields, id: 'proposal', updatedAt: new Date(), clerkUserId: 'lisa', email: 'lisa@example.org',
  status: 'UNDER_REVIEW', trackPreference: 'Climate', coPresentersJson: JSON.stringify([person]),
  event: { name: 'Earth Forum', cfpOpen: true, demoMode: false, status: 'PUBLISHED',
    cfpCloseDate: null, endDate: new Date(Date.now() + 86400000), tracks: [{ name: 'Climate', id: 'track-1' }] },
};
const page = () => EditProposalPage({ params: Promise.resolve({ id: row.id }) });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
const change = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.configured = true;
  mocks.actor.mockResolvedValue({ id: 'lisa', verifiedEmails: [] });
  mocks.read.mockResolvedValue(row);
  mocks.save.mockResolvedValue({ ok: true, updatedAt: new Date().toISOString() });
});

it('loads the profile and proposal, locks the email and sends only permitted fields and the loaded version', async () => {
  render(await page());
  expect(screen.getByLabelText(/Email/)).toMatchObject({ disabled: true, value: row.email });
  expect(screen.getByText('Under Review')).toBeTruthy();
  expect(screen.getByLabelText(/Preferred track/)).toMatchObject({ value: 'track-1' });
  expect(screen.getByLabelText(/Full name/)).toMatchObject({ value: person.name });
  expect(screen.getByLabelText(/Talk title/)).toMatchObject({ value: row.talkTitle });
  change(/Talk title/, 'Mapping rainfall');
  save();
  expect(await screen.findByText('Changes saved.')).toBeTruthy();
  expect(mocks.save).toHaveBeenCalledWith({
    submissionId: row.id, expectedUpdatedAt: row.updatedAt.toISOString(),
    fields: { ...fields, talkTitle: 'Mapping rainfall', coPresenters: [person], trackPreference: 'track-1' },
  });
});

it('renders the permitted public fields and matches the required markers to shared validation', async () => {
  const { container } = render(await page());
  const controls = [...container.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('[name]')];
  const editable = cfpEditSchema.shape.fields;
  const names = new Set(controls.map(control => control.name.split('.')[0]));
  expect([...names].sort()).toEqual(Object.keys(editable.shape).sort());
  const excluded = Object.keys(cfpSubmissionSchema.shape).filter(name => !names.has(name));
  expect(excluded.sort()).toEqual(['avNeeds', 'email', 'recordingRelease', 'shirtSize', 'travelDetails', 'travelNeeds']);

  for (const control of controls) {
    if (control.name.includes('.')) continue; // Co-presenters use the public form component.
    const draft = { ...fields, [control.name]: '' };
    const create = cfpSubmissionSchema.safeParse({ ...draft, email: row.email, recordingRelease: true });
    const edit = editable.safeParse(draft);
    expect(edit.success, control.name).toBe(create.success);
    expect(control.required, control.name).toBe(!create.success);
  }
});

it('omits a track selector and preserves absent track data when there are no configured tracks', async () => {
  mocks.read.mockResolvedValue({ ...row, event: { ...row.event, tracks: [] }, trackPreference: null });
  render(await page());
  expect(screen.queryByLabelText(/Preferred track/)).toBeNull();
  save();
  await screen.findByText('Changes saved.');
  expect(mocks.save.mock.calls[0][0].fields.trackPreference).toBe('');
});

it('keeps a retired track, supports removing all co-presenters and skips hidden first-time links', async () => {
  mocks.read.mockResolvedValue({ ...row, trackPreference: 'Former track' });
  render(await page());
  expect(screen.getByText(/Former track/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Remove co-presenter 1' }));
  change(/Video URL/, 'invalid draft');
  const toggle = screen.getByRole('checkbox', { name: /first-time speaker/i });
  fireEvent.click(toggle);
  expect(screen.queryByLabelText(/Video URL/)).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByLabelText(/Video URL/)).toMatchObject({ value: 'invalid draft' });
  fireEvent.click(toggle);
  save();
  await screen.findByText('Changes saved.');
  const submitted = mocks.save.mock.calls[0][0].fields;
  expect(submitted.coPresenters).toEqual([]);
  for (const field of ['trackPreference', 'videoUrl', 'slidesUrl']) expect(submitted).not.toHaveProperty(field);
});

it('focuses an invalid field, checks duplicate presenters and preserves the draft on a conflict', async () => {
  mocks.save.mockResolvedValue({ ok: false, code: 'CONFLICT', error: 'This proposal changed.' });
  render(await page());
  change(/Talk title/, 'No');
  save();
  await screen.findByText(/Talk title must/);
  expect(document.activeElement).toEqual(screen.getByLabelText(/Talk title/));
  change(/Talk title/, 'Rain clouds');
  change(/Full name/, 'Lisa Cloud');
  save();
  await screen.findByText(/List only your co-presenters/);
  expect(mocks.save).not.toHaveBeenCalled();
  change(/Full name/, 'Tina Cloud');
  save();
  await screen.findByRole('button', { name: 'Reload latest version' });
  expect(screen.getByLabelText(/Talk title/)).toMatchObject({ value: 'Rain clouds' });
  expect(screen.getByLabelText(/Full name/)).toMatchObject({ value: 'Tina Cloud' });
  expect(screen.getByRole('button', { name: 'Save changes' })).toMatchObject({ disabled: true });
});

it.each([
  { ok: false, code: 'CONFLICT', error: 'This proposal changed.' },
  { ok: false, error: 'Could not save this proposal. Try again.' },
])('focuses the alert once and lets the user continue after "$error"', async result => {
  mocks.save.mockResolvedValue(result);
  render(await page());
  save();
  const alert = await screen.findByRole('alert');
  await waitFor(() => expect(document.activeElement).toBe(alert));
  const checkbox = screen.getByRole('checkbox', { name: /first-time speaker/i });
  checkbox.focus();
  fireEvent.click(checkbox);
  expect(screen.queryByLabelText(/Video URL/)).toBeNull();
  expect(document.activeElement).toBe(checkbox);
});

it('focuses the saved notice once without taking focus back from the submissions link', async () => {
  const view = render(await page());
  save();
  const notice = await screen.findByRole('status');
  await waitFor(() => expect(document.activeElement).toBe(notice));
  const back = screen.getByRole('link', { name: 'View your submissions' });
  back.focus();
  view.rerender(await page());
  expect(document.activeElement).toBe(back);
});

it('keeps values available for retry when saving fails', async () => {
  mocks.save.mockRejectedValueOnce(new Error('internal detail'));
  render(await page());
  change(/Talk title/, 'Rain forecast');
  save();
  await screen.findByRole('alert');
  expect(screen.queryByText(/internal detail/)).toBeNull();
  expect(screen.getByLabelText(/Talk title/)).toMatchObject({ value: 'Rain forecast' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toMatchObject({ disabled: false }));
  save();
  await screen.findByText('Changes saved.');
});

it.each([
  { ...row, status: 'ACCEPTED' },
  { ...row, event: { ...row.event, cfpOpen: false } },
  { ...row, event: { ...row.event, demoMode: true } },
])('explains read-only direct links for an owned proposal', async (record) => {
  mocks.read.mockResolvedValue(record);
  render(await page());
  expect(screen.getByText(/awaiting a decision|not currently open|demo mode/i)).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('denies missing identity, unknown and reassigned records on direct links', async () => {
  mocks.configured = false;
  await expect(page()).rejects.toThrow('Not found');
  mocks.configured = true;
  mocks.actor.mockRejectedValueOnce(new Error('redirect to sign-in'));
  await expect(page()).rejects.toThrow('redirect to sign-in');
  expect(mocks.read).not.toHaveBeenCalled();
  mocks.read.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...row, clerkUserId: 'other' });
  await expect(page()).rejects.toThrow('Not found');
  await expect(page()).rejects.toThrow('Not found');
  expect(mocks.read.mock.calls[0][0].where).toEqual({ id: row.id, clerkUserId: 'lisa' });
  expect(mocks.save).not.toHaveBeenCalled();
});
