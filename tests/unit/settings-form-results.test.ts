/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { act, fireEvent } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Event, EventJustificationConfig, Track, TicketType, EventPolicy, Venue as VenueRow } from '@prisma/client';
import { render, screen } from '../helpers/component-render';
const mocks = vi.hoisted(() => ({
  updateBranding: vi.fn(), updateCfpConfig: vi.fn(), createTrack: vi.fn(), deleteTrack: vi.fn(),
  updateEventTicketConfig: vi.fn(), createTicketType: vi.fn(), deleteTicketType: vi.fn(),
  updatePolicies: vi.fn(), createCustomPolicy: vi.fn(), deleteCustomPolicy: vi.fn(),
  updateTracking: vi.fn(), updateEventJustificationConfig: vi.fn(), updateEventVenue: vi.fn(),
  success: vi.fn(), error: vi.fn(), message: vi.fn(), refresh: vi.fn(), capture: vi.fn(),
}));
vi.mock('@/app/(admin)/organizer/events/[slug]/settings/actions', () => mocks);
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error, message: mocks.message } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('@/lib/client-errors', () => ({ captureClientError: mocks.capture }));
vi.mock('@/components/field-help', () => ({ FieldHelp: () => null, fieldHelpDescribedById: () => undefined }));
import Branding from '@/app/(admin)/organizer/events/[slug]/settings/sections/branding';
import Cfp from '@/app/(admin)/organizer/events/[slug]/settings/sections/cfp-config';
import Tickets from '@/app/(admin)/organizer/events/[slug]/settings/sections/tickets';
import Policies from '@/app/(admin)/organizer/events/[slug]/settings/sections/policies';
import Tracking from '@/app/(admin)/organizer/events/[slug]/settings/sections/tracking';
import Justification from '@/app/(admin)/organizer/events/[slug]/settings/sections/convince-your-boss';
import Venue from '@/app/(admin)/organizer/events/[slug]/settings/sections/venue-and-rooms';
const UNCERTAIN = 'Save could not be confirmed. Your changes may or may not have been saved; check the current value before retrying.';
const event = { id: 'event-1', slug: 'conference', name: 'Conference', timezone: 'UTC', startDate: new Date('2027-01-01'), ticketSaleOpen: true } as Event;
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const field = (selector: string) => document.querySelector(selector) as HTMLInputElement;
const change = (selector: string, value: string) => fireEvent.change(field(selector), { target: { value } });
const configCases = [
  { name: 'branding', action: mocks.updateBranding, mount: () => render(createElement(Branding, { event })), selector: 'input[type=text]', value: '/draft.svg', newer: '/next.svg', key: 'logoUrl', save: 'Save Branding', success: { id: event.id } },
  { name: 'branding-custom', action: mocks.updateBranding, mount: () => { render(createElement(Branding, { event: { ...event, logoUrl: '/wordmark.svg' } })); fireEvent.click(button('Dedicated square mark')); }, selector: '#favicon-source-url', value: '/draft.svg', newer: '/next.svg', key: 'logoUrl', save: 'Save Branding', success: { id: event.id } },
  { name: 'cfp-config', action: mocks.updateCfpConfig, mount: () => render(createElement(Cfp, { event: { ...event, tracks: [] } })), selector: 'input[type=date]', value: '2027-01-01', newer: '2027-01-02', key: 'cfpCloseDate', save: 'Save Configuration', success: { id: event.id } },
  { name: 'tickets', action: mocks.updateEventTicketConfig, mount: () => render(createElement(Tickets, { event: { ...event, ticketTypes: [] } })), selector: 'input[type=number]', value: '400', newer: '500', key: 'totalCapacity', save: 'Save Configuration', success: { id: event.id } },
  { name: 'policies', action: mocks.updatePolicies, mount: () => render(createElement(Policies, { event: { ...event, customPolicies: [] } })), selector: 'textarea', value: 'Policy', newer: 'New policy', key: 'termsOfService', save: 'Save Policies', success: { id: event.id } },
  { name: 'tracking', action: mocks.updateTracking, mount: () => render(createElement(Tracking, { event })), selector: '#tracking-custom', value: 'Draft', newer: 'New draft', key: 'customHeadScripts', save: 'Save Tracking', success: { ok: true }, safe: 'Custom snippets must be <script src> tags from an approved host. Contact support to add a new provider.' },
  { name: 'convince-your-boss', action: mocks.updateEventJustificationConfig, mount: () => render(createElement(Justification, { event, justificationConfig: null })), selector: '#cyb-receipt', value: 'Receipt', newer: 'New receipt', key: 'receiptLine', save: 'Save changes', success: { success: true } },
];
const outcomes = ['undefined', 'rejection', 'safe', 'malformed', 'success'] as const;
function response(mock: ReturnType<typeof vi.fn>, kind: string, success: unknown, safe = UNCERTAIN) {
  if (kind === 'rejection') mock.mockRejectedValueOnce(new Error('SENTINEL_INTERNAL_ERROR'));
  else mock.mockResolvedValueOnce(kind === 'success' ? success : kind === 'safe' ? { ok: false, error: safe } : kind === 'malformed' ? { ok: true, data: undefined } : undefined);
}
function outcome(kind: string, calls = 1, safe = UNCERTAIN) {
  expect(mocks.success).toHaveBeenCalledTimes(kind === 'success' ? calls : 0);
  expect(mocks.error).toHaveBeenCalledTimes(kind === 'success' ? 0 : calls);
  if (kind !== 'success') expect(mocks.error).toHaveBeenCalledWith(kind === 'safe' ? safe : UNCERTAIN);
  expect(mocks.message).not.toHaveBeenCalled(); expect(mocks.capture).toHaveBeenCalledTimes(kind === 'success' || (kind === 'safe' && safe !== UNCERTAIN) ? 0 : calls);
  expect(document.body.textContent).not.toContain('SENTINEL_INTERNAL_ERROR');
  expect(JSON.stringify(mocks.error.mock.calls)).not.toContain('SENTINEL_INTERNAL_ERROR');
}
beforeEach(() => { Object.values(mocks).forEach(mock => mock.mockReset()); vi.spyOn(window, 'confirm').mockReturnValue(true); });
describe.each(configCases)('$name form result', testCase => {
  it.each(outcomes)('%s preserves rendered draft and a later save submits it', async kind => {
    const safe = 'safe' in testCase ? testCase.safe : UNCERTAIN;
    response(testCase.action, kind, testCase.success, safe); testCase.mount(); change(testCase.selector, testCase.value);
    await act(async () => { fireEvent.click(button(testCase.save)); });
    outcome(kind, 1, safe);
    expect(testCase.action).toHaveBeenCalledTimes(1); expect(field(testCase.selector).value).toBe(testCase.value);
    expect(button(testCase.save).disabled).toBe(false); expect(mocks.refresh).not.toHaveBeenCalled();
    testCase.action.mockResolvedValueOnce(testCase.success); change(testCase.selector, testCase.newer);
    await act(async () => { fireEvent.click(button(testCase.save)); });
    const payload = testCase.action.mock.lastCall?.[1][testCase.key]; expect(payload instanceof Date ? payload.toISOString().slice(0, 10) : String(payload)).toBe(testCase.newer);
    expect(testCase.action).toHaveBeenCalledTimes(2); expect(mocks.success).toHaveBeenCalledTimes(kind === 'success' ? 2 : 1);
    expect(mocks.error).toHaveBeenCalledTimes(kind === 'success' ? 0 : 1);
  });
  it.each([false, true])('keeps edits made during pending (success=%s)', async success => {
    let settle!: (value: unknown) => void;
    testCase.action.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
    testCase.mount(); change(testCase.selector, testCase.value);
    const submit = button(testCase.save); fireEvent.click(submit); fireEvent.click(submit);
    expect(submit.disabled).toBe(true); expect(testCase.action).toHaveBeenCalledTimes(1);
    change(testCase.selector, testCase.newer);
    await act(async () => { settle(success ? testCase.success : undefined); });
    expect(field(testCase.selector).value).toBe(testCase.newer); expect(button(testCase.save).disabled).toBe(false);
    outcome(success ? 'success' : 'undefined');
    testCase.action.mockResolvedValueOnce(testCase.success); await act(async () => { fireEvent.click(button(testCase.save)); });
    expect(testCase.action).toHaveBeenCalledTimes(2);
  });
});
const collections = [
  { name: 'track', mount: () => render(createElement(Cfp, { event: { ...event, tracks: [] } })), add: 'Add Track', selector: '#cfp-track-name', action: mocks.createTrack, key: 'name' },
  { name: 'ticket', mount: () => render(createElement(Tickets, { event: { ...event, ticketTypes: [] } })), add: 'Add Ticket Type', selector: '#new-ticket-name', action: mocks.createTicketType, key: 'name' },
  { name: 'policy', mount: () => render(createElement(Policies, { event: { ...event, customPolicies: [] } })), add: 'Add Policy', selector: 'input[type=text]', action: mocks.createCustomPolicy, key: 'title' },
];
describe.each(collections)('$name create/reset', testCase => {
  it.each(outcomes)('%s resets and refreshes only after acknowledgement', async kind => {
    response(testCase.action, kind, { id: 'created' }); testCase.mount(); fireEvent.click(button(testCase.add)); change(testCase.selector, 'Draft');
    const form = field(testCase.selector).closest('form')!;
    await act(async () => { fireEvent.submit(form); });
    outcome(kind); expect(testCase.action).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledTimes(kind === 'success' ? 1 : 0);
    if (kind === 'success') expect(screen.queryByRole('button', { name: 'Create' })).toBeNull();
    else {
      expect(field(testCase.selector).value).toBe('Draft'); expect(button('Create').disabled).toBe(false);
      testCase.action.mockResolvedValueOnce({ id: 'created' }); change(testCase.selector, 'Next');
      await act(async () => { fireEvent.submit(form); });
      expect(testCase.action.mock.lastCall?.[1][testCase.key]).toBe('Next'); expect(testCase.action).toHaveBeenCalledTimes(2); expect(mocks.success).toHaveBeenCalledTimes(1);
      expect(mocks.refresh).toHaveBeenCalledTimes(1);
    }
  });
  it.each([false, true])('locks the submitted create draft and resets only on success (success=%s)', async success => {
    let settle!: (value: unknown) => void;
    testCase.action.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
    testCase.mount(); fireEvent.click(button(testCase.add)); change(testCase.selector, 'Submitted');
    const form = field(testCase.selector).closest('form')!;
    fireEvent.submit(form); fireEvent.submit(form); expect(testCase.action).toHaveBeenCalledTimes(1); expect(button('Creating...').disabled).toBe(true);
    expect(field(testCase.selector).matches(':disabled')).toBe(true); expect(testCase.action.mock.calls[0][1][testCase.key]).toBe('Submitted'); change(testCase.selector, 'Newer');
    await act(async () => { settle(success ? { id: 'created' } : undefined); });
    outcome(success ? 'success' : 'undefined');
    if (success) { expect(screen.queryByRole('button', { name: 'Create' })).toBeNull(); fireEvent.click(button(testCase.add)); expect(field(testCase.selector).value).toBe(''); change(testCase.selector, 'Newer'); }
    else { expect(field(testCase.selector).value).toBe('Newer'); expect(button('Create').disabled).toBe(false); }
    expect(field(testCase.selector).matches(':disabled')).toBe(false);
    testCase.action.mockResolvedValueOnce({ id: 'next' }); await act(async () => { fireEvent.submit(field(testCase.selector).closest('form')!); });
    expect(testCase.action.mock.lastCall?.[1][testCase.key]).toBe('Newer'); expect(testCase.action).toHaveBeenCalledTimes(2);
  });
});
const deletes = [
  { name: 'track', action: mocks.deleteTrack, mount: () => render(createElement(Cfp, { event: { ...event, tracks: [{ id: 'row', name: 'Existing', room: null } as Track & { room: null }] } })) },
  { name: 'ticket', action: mocks.deleteTicketType, mount: () => render(createElement(Tickets, { event: { ...event, ticketTypes: [{ id: 'row', name: 'Existing', price: 100, quantity: 10 } as TicketType] } })) },
  { name: 'policy', action: mocks.deleteCustomPolicy, mount: () => render(createElement(Policies, { event: { ...event, customPolicies: [{ id: 'row', title: 'Existing', body: 'Policy' } as EventPolicy] } })) },
];
describe.each(deletes)('$name delete', testCase => {
  it.each(outcomes)('%s retains the row and only refreshes on confirmation', async kind => {
    let settle!: (value: unknown) => void;
    let reject!: (error: Error) => void;
    testCase.action.mockImplementationOnce(() => new Promise((resolve, fail) => { settle = resolve; reject = fail; }));
    testCase.mount(); const submit = button('Delete Existing');
    fireEvent.click(submit); fireEvent.click(submit);
    expect(submit.disabled).toBe(true); expect(testCase.action).toHaveBeenCalledExactlyOnceWith('row');
    await act(async () => {
      if (kind === 'rejection') reject(new Error('SENTINEL_INTERNAL_ERROR'));
      else settle(kind === 'success' ? { id: 'row' } : kind === 'safe' ? { ok: false, error: UNCERTAIN } : kind === 'malformed' ? { id: undefined } : undefined);
    });
    outcome(kind); expect(submit.disabled).toBe(false); expect(screen.getByText('Existing')).toBeTruthy();
    expect(mocks.refresh).toHaveBeenCalledTimes(kind === 'success' ? 1 : 0);
    testCase.action.mockResolvedValueOnce({ id: 'row' }); await act(async () => { fireEvent.click(submit); });
    expect(testCase.action).toHaveBeenCalledTimes(2); expect(mocks.success).toHaveBeenCalledTimes(kind === 'success' ? 2 : 1);
  });
});
it.each(outcomes)('venue selection %s preserves selection and permits explicit resubmission', async kind => {
  response(mocks.updateEventVenue, kind, { id: event.id });
  render(createElement(Venue, { event: { ...event, venue: null }, venues: [{ id: 'venue', name: 'Venue', rooms: [] } as VenueRow & { rooms: [] }] }));
  await act(async () => { change('select', 'venue'); });
  outcome(kind); expect(field('select').value).toBe('venue'); expect(mocks.updateEventVenue).toHaveBeenCalledExactlyOnceWith(event.id, 'venue');
  if (kind === 'success') {
    expect(screen.queryByRole('button', { name: 'Save venue' })).toBeNull();
  } else {
    expect(button('Save venue').disabled).toBe(false); mocks.updateEventVenue.mockResolvedValueOnce({ id: event.id });
    await act(async () => { fireEvent.click(button('Save venue')); });
    expect(mocks.updateEventVenue).toHaveBeenCalledTimes(2); expect(mocks.updateEventVenue.mock.lastCall).toEqual([event.id, 'venue']);
    expect(mocks.success).toHaveBeenCalledTimes(1); expect(screen.queryByRole('button', { name: 'Save venue' })).toBeNull();
  }
});
it.each(outcomes)('publish toggle %s keeps newer copy and only exposes confirmed preview', async kind => {
  let settle!: (value: unknown) => void;
  let reject!: (error: Error) => void;
  mocks.updateEventJustificationConfig.mockImplementationOnce(() => new Promise((resolve, fail) => { settle = resolve; reject = fail; }));
  render(createElement(Justification, { event, justificationConfig: { enabled: true } as EventJustificationConfig }));
  const toggle = screen.getByRole('checkbox', { name: /Publish the Convince/ }) as HTMLInputElement;
  fireEvent.click(toggle); fireEvent.click(toggle); fireEvent.click(button('Save changes'));
  expect(button('Save changes').disabled).toBe(true); expect(screen.getByText('Saving…').tagName).toBe('P');
  expect(screen.getByRole('link', { name: /Preview the page/ }).getAttribute('href')).toBe('/events/conference/convince-your-boss');
  expect(toggle.disabled).toBe(true); expect(mocks.updateEventJustificationConfig).toHaveBeenCalledTimes(1);
  change('#cyb-receipt', 'Newer copy');
  await act(async () => {
    if (kind === 'rejection') reject(new Error('SENTINEL_INTERNAL_ERROR'));
    else settle(kind === 'success' ? { success: true } : kind === 'safe' ? { ok: false, error: UNCERTAIN } : kind === 'malformed' ? { success: 'yes' } : undefined);
  });
  outcome(kind); expect(toggle.disabled).toBe(false);
  expect(toggle.checked).toBe(kind === 'success' ? false : true); expect(field('#cyb-receipt').value).toBe('Newer copy');
  expect(screen.queryByRole('link', { name: /Preview the page/ }) !== null).toBe(kind !== 'success');
  mocks.updateEventJustificationConfig.mockResolvedValueOnce({ success: true }); await act(async () => { fireEvent.click(button('Save changes')); });
  expect(mocks.updateEventJustificationConfig.mock.lastCall?.[1]).toMatchObject({ enabled: kind === 'success' ? false : true, receiptLine: 'Newer copy' });
  expect(mocks.updateEventJustificationConfig).toHaveBeenCalledTimes(2);
});
it.each(['success', 'rejection'])('published preview survives a copy-only save and recovery (%s)', async kind => {
  let settle!: (value: unknown) => void; let reject!: (error: Error) => void;
  mocks.updateEventJustificationConfig.mockImplementationOnce(() => new Promise((resolve, fail) => { settle = resolve; reject = fail; }));
  render(createElement(Justification, { event, justificationConfig: { enabled: true } as EventJustificationConfig }));
  change('#cyb-receipt', 'Updated copy'); fireEvent.click(button('Save changes'));
  expect(button('Saving…').disabled).toBe(true); expect(screen.getAllByText('Saving…')).toHaveLength(1);
  expect(screen.getByRole('link', { name: /Preview the page/ }).getAttribute('href')).toBe('/events/conference/convince-your-boss');
  await act(async () => { if (kind === 'success') settle({ success: true }); else reject(new Error('SENTINEL_INTERNAL_ERROR')); });
  outcome(kind); expect(button('Save changes').disabled).toBe(false); expect(field('#cyb-receipt').value).toBe('Updated copy');
  for (const enabled of [false, true]) {
    mocks.updateEventJustificationConfig.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Publish the Convince/ }));
    expect(screen.queryByRole('link', { name: /Preview the page/ }) !== null).toBe(!enabled);
    await act(async () => { settle({ success: true }); });
    expect(screen.queryByRole('link', { name: /Preview the page/ }) !== null).toBe(enabled);
    expect(mocks.updateEventJustificationConfig.mock.lastCall?.[1]).toMatchObject({ enabled, receiptLine: 'Updated copy' });
  }
});
