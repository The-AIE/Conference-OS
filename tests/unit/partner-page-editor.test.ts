/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { act, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import { PartnerPageEditor } from '@/components/partner-page-editor';

const actions = vi.hoisted(() => ({ save: vi.fn(), publish: vi.fn() }));
vi.mock('@/app/(public)/sponsor/[eventSponsorId]/partner-page-actions', () => ({
  savePartnerPageAction: actions.save, publishPartnerPageAction: actions.publish,
}));
import PartnerPageEditorClient from '@/app/(public)/sponsor/[eventSponsorId]/partner-page-editor-client';

const target = { eventId: 'event', eventSponsorId: 'partner', pageId: 'page' };
const draft = { name: 'Guild', description: null, logoUrl: null, website: null, socialLinks: [], callToAction: null };
const initial = { ...target, draft, revision: 2, status: 'PUBLISHED' as const, publishedRevision: 2 };
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const click = async (name: string) => act(async () => { fireEvent.click(button(name)); });
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const nameField = () => screen.getByLabelText('Name') as HTMLInputElement;

it('opens a new page with the schema default and requires a name', () => {
  render(createElement(PartnerPageEditor, { initial: {
    ...target, status: 'DRAFT', revision: 1, publishedRevision: null, draft: {},
  }, writeAction: vi.fn() }));
  expect(nameField().value).toBe('');
  expect(button('Publish saved draft').disabled).toBe(true);
  change('Name', 'New guild');
  expect(button('Save draft').disabled).toBe(false);
});

it('does not silently overwrite a malformed persisted draft', () => {
  render(createElement(PartnerPageEditor, { initial: { ...initial, draft: { name: 'Partial' } }, writeAction: vi.fn() }));
  expect(screen.queryByText('Save draft')).toBeNull();
  expect(screen.getByRole('alert')).toBeTruthy();
});

it.each(['conflict', 'denied', 'offline'] as const)('retains text across %s and same-page refresh', async reason => {
  const writeAction = vi.fn(async () => {
    if (reason === 'offline') throw new Error('offline');
    return { success: false as const, error: reason };
  });
  const view = render(createElement(PartnerPageEditor, { initial, writeAction }));
  change('Name', 'Mine');
  view.rerender(createElement(PartnerPageEditor, { initial: { ...initial, revision: 3 }, writeAction }));
  await click('Save draft');
  expect(writeAction).toHaveBeenCalledWith({ ...target, kind: 'save', revision: 2, draft: { ...draft, name: 'Mine' } });
  expect(nameField().value).toBe('Mine');
  expect(button('Discard edits and reload')).toBeTruthy();
  expect(button('Save draft').disabled).toBe(true);
  expect(button('Publish saved draft').disabled).toBe(true);
  view.rerender(createElement(PartnerPageEditor, { initial: { ...initial, pageId: 'other' }, writeAction }));
  expect(nameField().value).toBe('Guild');
});

it('previews six fields without writing, saves, then publishes only the saved revision', async () => {
  const writeAction = vi.fn(async () => ({ success: true as const, revision: 3, pageId: target.pageId }));
  render(createElement(PartnerPageEditor, { initial, writeAction }));
  change('Name', 'Other');
  change('Logo URL', 'https://example.org/logo.png');
  change('Description', 'Saturday');
  change('Website', 'https://example.org/');
  await click('Add social link');
  change('Social 1 label', 'Photos');
  change('Social 1 URL', 'https://example.org/photos');
  change('Call to action label', 'Join');
  change('Call to action URL', 'https://example.org/join');
  await click('Preview');
  expect(screen.getByRole('heading', { name: 'Other' })).toBeTruthy();
  expect(screen.getByRole('article').textContent).toContain('Saturday');
  expect(screen.getByRole('article').querySelector('img')?.src).toBe('https://example.org/logo.png');
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
    'https://example.org/', 'https://example.org/photos', 'https://example.org/join',
  ]);
  expect(writeAction).not.toHaveBeenCalled();
  expect(button('Publish saved draft').disabled).toBe(true);
  await click('Save draft');
  expect(screen.getByRole('status').textContent).toContain('unpublished changes');
  await click('Publish saved draft');
  expect(writeAction).toHaveBeenLastCalledWith({ ...target, kind: 'publish', revision: 3 });
  expect(button('Publish saved draft').disabled).toBe(true);
});

it('blocks invalid links and never republishes a withdrawn page', () => {
  render(createElement(PartnerPageEditor, { initial: { ...initial, status: 'WITHDRAWN' }, writeAction: vi.fn() }));
  expect(button('Publish saved draft').disabled).toBe(true);
  change('Website', 'javascript:void(0)');
  expect(button('Preview').disabled).toBe(true);
  expect(button('Save draft').disabled).toBe(true);
});

it('saves the first partner draft at revision zero and uses the returned ID and revision', async () => {
  const writeAction = vi.fn(async () => ({ success: true as const, pageId: 'created', revision: 1 }));
  render(createElement(PartnerPageEditor, { initial: {
    ...target, pageId: null, status: 'DRAFT', revision: 0, publishedRevision: null, draft: {},
  }, writeAction }));
  change('Name', 'First draft');
  await click('Save draft');
  expect(writeAction).toHaveBeenCalledWith({ ...target, pageId: null, kind: 'save', revision: 0,
    draft: { ...draft, name: 'First draft' } });
  expect(button('Publish saved draft').disabled).toBe(false);
  await click('Publish saved draft');
  expect(writeAction).toHaveBeenLastCalledWith({ ...target, pageId: 'created', kind: 'publish', revision: 1 });
});

it('retains a newer unsaved edit when a refresh returns the page just created', async () => {
  const writeAction = vi.fn()
    .mockResolvedValueOnce({ success: true, pageId: 'created', revision: 1 })
    .mockResolvedValueOnce({ success: true, pageId: 'created', revision: 2 });
  const empty = { ...initial, pageId: null, status: 'DRAFT' as const, revision: 0,
    publishedRevision: null, draft: {} };
  const view = render(createElement(PartnerPageEditor, { initial: empty, writeAction }));
  change('Name', 'Saved');
  await click('Save draft');
  change('Name', 'Still editing');

  view.rerender(createElement(PartnerPageEditor, {
    initial: { ...empty, pageId: 'created', revision: 1, draft: { ...draft, name: 'Saved' } },
    writeAction,
  }));

  expect(nameField().value).toBe('Still editing');
  expect(button('Publish saved draft').disabled).toBe(true);
  await click('Save draft');
  expect(writeAction).toHaveBeenLastCalledWith({ ...target, pageId: 'created', kind: 'save', revision: 1,
    draft: { ...draft, name: 'Still editing' } });

  view.rerender(createElement(PartnerPageEditor, {
    initial: { ...empty, pageId: 'replacement', revision: 1, draft: { ...draft, name: 'Replacement' } },
    writeAction,
  }));
  expect(nameField().value).toBe('Replacement');
});

it('keeps the first save pending when the new row arrives before the write reply', async () => {
  let resolveSave!: (result: { success: true; pageId: string; revision: number }) => void;
  const writeAction = vi.fn(() => new Promise<{ success: true; pageId: string; revision: number }>(resolve => {
    resolveSave = resolve;
  }));
  const empty = { ...initial, pageId: null, status: 'DRAFT' as const, revision: 0,
    publishedRevision: null, draft: {} };
  const view = render(createElement(PartnerPageEditor, { initial: empty, writeAction }));
  change('Name', 'Saved');
  await click('Save draft');
  view.rerender(createElement(PartnerPageEditor, {
    initial: { ...empty, pageId: 'created', revision: 1, draft: { ...draft, name: 'Saved' } },
    writeAction,
  }));
  expect(screen.getByRole('status').textContent).toContain('Working');
  expect(writeAction).toHaveBeenCalledTimes(1);
  await act(async () => resolveSave({ success: true, pageId: 'created', revision: 1 }));
  expect(screen.getByRole('status').textContent).not.toContain('Working');
  expect(button('Publish saved draft').disabled).toBe(false);
});

it('keeps an edit when the server returns a different page ID', async () => {
  const writeAction = vi.fn(async () => ({ success: true as const, pageId: 'other', revision: 3 }));
  render(createElement(PartnerPageEditor, { initial, writeAction }));
  change('Name', 'Keep me');
  await click('Save draft');
  expect(nameField().value).toBe('Keep me');
  expect(screen.getByRole('alert').textContent).toContain('Could not confirm');
  expect(button('Publish saved draft').disabled).toBe(true);
  expect(button('Save draft').disabled).toBe(true);
});

it('uses the portal event sponsor and current saved revision for the existing server actions', async () => {
  actions.save.mockReset().mockResolvedValue({ success: true, pageId: 'created', revision: 1 });
  actions.publish.mockReset().mockResolvedValue({ success: true, pageId: 'created', revision: 1 });
  render(createElement(PartnerPageEditorClient, { initial: {
    ...target, pageId: null, revision: 0, status: 'DRAFT', publishedRevision: null, draft: {},
  } }));
  change('Name', 'Portal draft');
  await click('Save draft');
  expect(actions.save).toHaveBeenCalledExactlyOnceWith(target.eventSponsorId, 0, { ...draft, name: 'Portal draft' });
  await click('Publish saved draft');
  expect(actions.publish).toHaveBeenCalledExactlyOnceWith(target.eventSponsorId, 1);
  expect(screen.getByRole('status').textContent).toContain('Published');
});
