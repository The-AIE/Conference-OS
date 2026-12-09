/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import type { OrganizerVolunteerProfile } from '@/lib/volunteer-program-service';

const getProfile = vi.hoisted(() => vi.fn());
const updateProfile = vi.hoisted(() => vi.fn());
const setStatus = vi.hoisted(() => vi.fn());
const grant = vi.hoisted(() => vi.fn());
const setBenefit = vi.hoisted(() => vi.fn());

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/volunteers/program-actions',
  () => ({
    getOrganizerVolunteerProfileAction: getProfile,
    updateOrganizerVolunteerProfileAction: updateProfile,
    setVolunteerProfileStatusAction: setStatus,
    grantVolunteerBenefitAction: grant,
    setVolunteerBenefitStatusAction: setBenefit,
  }),
);

import VolunteerProfilePanel from '../../src/app/(admin)/organizer/events/[slug]/volunteers/volunteer-profile-panel';

function profile(
  overrides: Partial<OrganizerVolunteerProfile> = {},
): OrganizerVolunteerProfile {
  return {
    id: 'profile_1',
    eventId: 'event_1',
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    phone: null,
    interests: ['check-in'],
    availability: 'Mornings',
    skills: 'Desk',
    otherHelp: '',
    internalNotes: 'Radio',
    status: 'INTERESTED',
    statusUpdatedAt: '2027-06-01T15:00:00.000Z',
    statusUpdatedById: 'organizer_1',
    createdAt: '2027-06-01T00:00:00.000Z',
    updatedAt: '2027-06-01T00:00:00.000Z',
    grants: [
      {
        id: 'grant_1',
        benefitKey: 'general-conference-pass',
        labelSnapshot: 'Free general conference pass',
        conditionsSnapshot: 'Organizer issues the pass after the work.',
        status: 'PENDING',
        fulfilledAt: null,
        fulfilledById: null,
      },
    ],
    acceptances: [],
    ...overrides,
  };
}

beforeEach(() => {
  getProfile.mockReset();
  updateProfile.mockReset();
  setStatus.mockReset();
  grant.mockReset();
  setBenefit.mockReset();
});

function renderPanel(
  overrides: Partial<Parameters<typeof VolunteerProfilePanel>[0]> = {},
) {
  return render(
    createElement(VolunteerProfilePanel, {
      eventId: 'event_1',
      profileId: 'profile_1',
      timeZone: 'America/New_York',
      interests: [{ id: 'check-in', label: 'Check-in and registration', enabled: true }],
      benefits: [
        {
          id: 'general-conference-pass',
          label: 'Free general conference pass',
          conditions: 'Organizer issues the pass after the work.',
          enabled: true,
        },
      ],
      onClose: () => undefined,
      ...overrides,
    }),
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('volunteer profile panel', () => {
  it('preserves every dirty field and its validation while a deferred status response adopts metadata', async () => {
    const statusResult = deferred<{
      ok: true;
      value: OrganizerVolunteerProfile;
    }>();
    const onStatusUpdated = vi.fn();
    getProfile.mockResolvedValue({ ok: true, value: profile() });
    setStatus.mockReturnValue(statusResult.promise);
    renderPanel({
      interests: [
        { id: 'check-in', label: 'Check-in and registration', enabled: true },
        { id: 'stage', label: 'Stage support', enabled: true },
      ],
      onStatusUpdated,
    });

    await waitFor(() => expect(screen.getByLabelText('Name')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft name' } });
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'not-an-email' } });
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: '  +1 555 0100  ' } });
    fireEvent.click(screen.getByLabelText('Stage support'));
    fireEvent.change(screen.getByLabelText('Other help'), { target: { value: 'Draft other' } });
    fireEvent.change(screen.getByLabelText('Availability'), { target: { value: 'Draft availability' } });
    fireEvent.change(screen.getByLabelText('Skills'), { target: { value: 'Draft skills' } });
    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'Draft notes' } });
    const email = screen.getByLabelText('Email') as HTMLInputElement;
    expect(email.checkValidity()).toBe(false);

    fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'CONTACTED' } });
    const statusButton = screen.getByRole('button', { name: 'Update status' });
    fireEvent.click(statusButton);
    fireEvent.click(statusButton);

    expect(setStatus).toHaveBeenCalledTimes(1);
    expect(setStatus).toHaveBeenCalledWith('event_1', 'profile_1', 'CONTACTED');
    expect(updateProfile).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Profile status') as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /save profile/i }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('Name') as HTMLInputElement).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('Internal notes'), {
      target: { value: 'Draft notes typed while pending' },
    });

    statusResult.resolve({
      ok: true,
      value: profile({
        name: 'Server name',
        email: 'server@example.com',
        phone: '+15559999',
        interests: ['stage'],
        availability: 'Server availability',
        skills: 'Server skills',
        otherHelp: 'Server other',
        internalNotes: 'Server notes',
        status: 'CONTACTED',
        statusUpdatedAt: '2027-06-02T18:30:00.000Z',
        statusUpdatedById: 'organizer_2',
        updatedAt: '2027-06-02T18:30:00.000Z',
      }),
    });

    await waitFor(() => expect(document.body.textContent).toContain('Status updated.'));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Draft name');
    expect(email.value).toBe('not-an-email');
    expect(email.checkValidity()).toBe(false);
    expect((screen.getByLabelText('Phone') as HTMLInputElement).value).toBe('  +1 555 0100  ');
    expect((screen.getByLabelText('Check-in and registration') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Stage support') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Other help') as HTMLTextAreaElement).value).toBe('Draft other');
    expect((screen.getByLabelText('Availability') as HTMLTextAreaElement).value).toBe('Draft availability');
    expect((screen.getByLabelText('Skills') as HTMLTextAreaElement).value).toBe('Draft skills');
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe(
      'Draft notes typed while pending',
    );
    expect(document.body.textContent).toContain('Status: Contacted. Updated 6/2/2027, 2:30:00 PM EDT by organizer_2.');
    expect(onStatusUpdated).toHaveBeenCalledWith({
      id: 'profile_1',
      eventId: 'event_1',
      status: 'CONTACTED',
      statusUpdatedAt: '2027-06-02T18:30:00.000Z',
      statusUpdatedById: 'organizer_2',
      updatedAt: '2027-06-02T18:30:00.000Z',
    });
    expect((screen.getByLabelText('Profile status') as HTMLSelectElement).disabled).toBe(false);
  });

  it('adopts clean fields while preserving dirty fields from the same status response', async () => {
    getProfile.mockResolvedValue({ ok: true, value: profile() });
    setStatus.mockResolvedValue({
      ok: true,
      value: profile({
        name: 'Server name',
        email: 'normalized@example.com',
        availability: 'Server availability',
        internalNotes: 'Server notes',
        status: 'CONTACTED',
      }),
    });
    renderPanel();
    await waitFor(() => expect(screen.getByLabelText('Name')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Local name' } });
    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'Local notes' } });
    fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'CONTACTED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));

    await waitFor(() =>
      expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe(
        'normalized@example.com',
      ),
    );
    expect((screen.getByLabelText('Availability') as HTMLTextAreaElement).value).toBe(
      'Server availability',
    );
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Local name');
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe(
      'Local notes',
    );
  });

  it('keeps missing status metadata unchanged and applies explicit null metadata', async () => {
    const withoutMetadata = profile({ status: 'CONTACTED' }) as Partial<OrganizerVolunteerProfile>;
    delete withoutMetadata.statusUpdatedAt;
    delete withoutMetadata.statusUpdatedById;
    delete withoutMetadata.updatedAt;
    getProfile.mockResolvedValue({ ok: true, value: profile() });
    setStatus
      .mockResolvedValueOnce({ ok: true, value: withoutMetadata })
      .mockResolvedValueOnce({
        ok: true,
        value: profile({
          status: 'APPROVED',
          statusUpdatedAt: null,
          statusUpdatedById: null,
        }),
      });
    renderPanel();
    await waitFor(() => expect(screen.getByLabelText('Profile status')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'CONTACTED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));

    await waitFor(() => expect(document.body.textContent).toContain('Status: Contacted.'));
    expect(document.body.textContent).toContain(
      'Updated 6/1/2027, 11:00:00 AM EDT by organizer_1.',
    );

    fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'APPROVED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
    await waitFor(() => expect(document.body.textContent).toContain('Status: Approved.'));
    expect(document.body.textContent).not.toContain('Updated 6/1/2027');
    expect(document.body.textContent).not.toContain('by organizer_1');
  });

  it('adopts clean normalized fields after status and initializes a different profile without drafts', async () => {
    getProfile
      .mockResolvedValueOnce({ ok: true, value: profile() })
      .mockResolvedValueOnce({
        ok: true,
        value: profile({
          id: 'profile_2',
          name: 'Grace Hopper',
          email: 'grace@example.com',
          phone: '+15550102',
          interests: [],
          availability: 'Evenings',
          skills: 'Logistics',
          otherHelp: 'Setup',
          internalNotes: 'Second profile',
        }),
      });
    setStatus.mockResolvedValue({
      ok: true,
      value: profile({
        name: 'Ada Byron',
        email: 'ada.byron@example.com',
        phone: '+15550101',
        interests: [],
        availability: 'Afternoons',
        skills: 'Welcome desk',
        otherHelp: 'Teardown',
        internalNotes: 'Normalized note',
        status: 'APPROVED',
      }),
    });
    const view = renderPanel();
    await waitFor(() => expect(screen.getByLabelText('Name')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'APPROVED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));

    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ada Byron'));
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('ada.byron@example.com');
    expect((screen.getByLabelText('Phone') as HTMLInputElement).value).toBe('+15550101');
    expect((screen.getByLabelText('Check-in and registration') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByLabelText('Other help') as HTMLTextAreaElement).value).toBe('Teardown');
    expect((screen.getByLabelText('Availability') as HTMLTextAreaElement).value).toBe('Afternoons');
    expect((screen.getByLabelText('Skills') as HTMLTextAreaElement).value).toBe('Welcome desk');
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe('Normalized note');

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Unsaved first profile' } });
    view.rerender(
      createElement(VolunteerProfilePanel, {
        eventId: 'event_1',
        profileId: 'profile_2',
        timeZone: 'America/New_York',
        interests: [{ id: 'check-in', label: 'Check-in and registration', enabled: true }],
        benefits: [],
        onClose: () => undefined,
      }),
    );
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Grace Hopper'));
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe('Second profile');
  });

  it('ignores an old status response after switching profiles', async () => {
    const oldStatus = deferred<{ ok: true; value: OrganizerVolunteerProfile }>();
    getProfile
      .mockResolvedValueOnce({ ok: true, value: profile() })
      .mockResolvedValueOnce({
        ok: true,
        value: profile({ id: 'profile_2', name: 'Grace Hopper', internalNotes: 'Second profile' }),
      });
    setStatus.mockReturnValue(oldStatus.promise);
    const onStatusUpdated = vi.fn();
    const view = renderPanel({ onStatusUpdated });
    await waitFor(() => expect(screen.getByLabelText('Name')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'CONTACTED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
    view.rerender(
      createElement(VolunteerProfilePanel, {
        eventId: 'event_1',
        profileId: 'profile_2',
        timeZone: 'America/New_York',
        interests: [{ id: 'check-in', label: 'Check-in and registration', enabled: true }],
        benefits: [],
        onClose: () => undefined,
        onStatusUpdated,
      }),
    );
    await waitFor(() =>
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Grace Hopper'),
    );
    expect((screen.getByRole('button', { name: 'Save profile' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    await act(async () => {
      oldStatus.resolve({
        ok: true,
        value: profile({ name: 'Old server result', status: 'CONTACTED' }),
      });
      await oldStatus.promise;
    });

    expect(setStatus).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Grace Hopper');
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe(
      'Second profile',
    );
    expect(document.body.textContent).not.toContain('Status updated.');
    expect((screen.getByRole('button', { name: 'Save profile' }) as HTMLButtonElement).disabled).toBe(false);
    expect(onStatusUpdated).not.toHaveBeenCalled();
  });

  it.each(['profile', 'event'] as const)('ignores a superseded status response after returning to the same %s request', async (switchBy) => {
    const oldStatus = deferred<{ ok: true; value: OrganizerVolunteerProfile }>();
    const onStatusUpdated = vi.fn();
    getProfile
      .mockResolvedValueOnce({ ok: true, value: profile() })
      .mockResolvedValueOnce({ ok: true, value: profile({
        id: switchBy === 'profile' ? 'profile_2' : 'profile_1',
        eventId: switchBy === 'event' ? 'event_2' : 'event_1',
        name: 'Other request',
      }) })
      .mockResolvedValueOnce({ ok: true, value: profile({ status: 'APPROVED', internalNotes: 'Newer notes' }) });
    setStatus.mockReturnValue(oldStatus.promise);
    const view = renderPanel({ onStatusUpdated });
    await screen.findByLabelText('Name');
    fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'CONTACTED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
    const props = {
      eventId: 'event_1', profileId: 'profile_1', timeZone: 'America/New_York',
      interests: [{ id: 'check-in', label: 'Check-in and registration', enabled: true }],
      benefits: [], onClose: () => undefined, onStatusUpdated,
    };
    view.rerender(createElement(VolunteerProfilePanel, {
      ...props,
      ...(switchBy === 'profile' ? { profileId: 'profile_2' } : { eventId: 'event_2' }),
    }));
    await waitFor(() => expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Other request'));
    view.rerender(createElement(VolunteerProfilePanel, props));
    await waitFor(() => expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe('Newer notes'));
    await act(async () => {
      oldStatus.resolve({ ok: true, value: profile({ status: 'CONTACTED', internalNotes: 'Old notes' }) });
      await oldStatus.promise;
    });
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe('Newer notes');
    expect((screen.getByLabelText('Profile status') as HTMLSelectElement).value).toBe('APPROVED');
    expect(screen.queryByText('Status updated.')).toBeNull();
    expect((screen.getByRole('button', { name: 'Save profile' }) as HTMLButtonElement).disabled).toBe(false);
    expect(onStatusUpdated).not.toHaveBeenCalled();
  });

  it('flushes a same-profile status response and adopts fresh benefit grants without replacing drafts', async () => {
    const result = deferred<{ ok: true; value: OrganizerVolunteerProfile }>();
    const onStatusUpdated = vi.fn();
    getProfile.mockResolvedValue({ ok: true, value: profile() });
    setStatus.mockReturnValue(result.promise);
    renderPanel({ onStatusUpdated });
    await screen.findByLabelText('Name');
    expect(screen.getByText('Pending')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mark fulfilled' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'Local notes' } });
    fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'CONTACTED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));

    await act(async () => {
      result.resolve({
        ok: true,
        value: profile({
          status: 'CONTACTED',
          internalNotes: 'Server notes',
          grants: [{
            ...profile().grants[0],
            status: 'FULFILLED',
            fulfilledAt: '2027-06-02T18:30:00.000Z',
            fulfilledById: 'organizer_2',
          }],
        }),
      });
      await result.promise;
    });

    expect(screen.getByText('Status updated.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save profile' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe('Local notes');
    expect(onStatusUpdated).toHaveBeenCalledExactlyOnceWith({
      id: 'profile_1',
      eventId: 'event_1',
      status: 'CONTACTED',
      statusUpdatedAt: '2027-06-01T15:00:00.000Z',
      statusUpdatedById: 'organizer_1',
      updatedAt: '2027-06-01T00:00:00.000Z',
    });
    expect(screen.queryByText('Pending')).toBeNull();
    expect(screen.getByText('Fulfilled at 6/2/2027, 2:30:00 PM EDT by organizer_2')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mark fulfilled' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Reset to pending' }) as HTMLButtonElement).disabled).toBe(false);
    expect(updateProfile).not.toHaveBeenCalled();
    expect(setBenefit).not.toHaveBeenCalled();
  });

  it.each([
    { retire: true, serverRemoved: false },
    { retire: false, serverRemoved: false },
    { retire: true, serverRemoved: true },
  ])('preserves persisted interests after unchecking and configuration refresh: %j', async ({ retire, serverRemoved }) => {
    const configured = [
      { id: 'check-in', label: 'Check-in and registration', enabled: true },
      { id: 'stage', label: 'Stage support', enabled: true },
    ];
    getProfile.mockResolvedValue({ ok: true, value: profile({ interests: ['check-in', 'stage'] }) });
    updateProfile.mockResolvedValue({ ok: true, value: profile({ interests: ['stage'] }) });
    setStatus.mockResolvedValue({ ok: true, value: profile({ interests: ['stage'], status: 'CONTACTED' }) });
    const view = renderPanel({ interests: configured });
    await screen.findByLabelText('Name');
    fireEvent.click(screen.getByLabelText('Check-in and registration'));
    expect((screen.getByLabelText('Check-in and registration') as HTMLInputElement).checked).toBe(false);
    if (serverRemoved) {
      fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'CONTACTED' } });
      fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
      await screen.findByText('Status updated.');
    }
    view.rerender(createElement(VolunteerProfilePanel, {
      eventId: 'event_1',
      profileId: 'profile_1',
      timeZone: 'America/New_York',
      interests: retire ? configured.slice(1) : configured,
      benefits: [],
      onClose: () => undefined,
    }));
    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'Updated notes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await screen.findByText('Profile saved.');
    expect(updateProfile).toHaveBeenCalledExactlyOnceWith('event_1', 'profile_1', {
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: null,
      availability: 'Mornings',
      skills: 'Desk',
      otherHelp: '',
      internalNotes: 'Updated notes',
      ...(!retire || serverRemoved ? { interests: ['stage'] } : {}),
    });
    expect((screen.getByLabelText('Stage support') as HTMLInputElement).checked).toBe(true);
    expect(getProfile).toHaveBeenCalledTimes(1);
  });

  it('submits a retired draft-only interest for validation instead of silently omitting it', async () => {
    const configured = [
      { id: 'check-in', label: 'Check-in and registration', enabled: true },
      { id: 'stage', label: 'Stage support', enabled: true },
    ];
    getProfile.mockResolvedValue({ ok: true, value: profile({ interests: ['stage'] }) });
    updateProfile.mockResolvedValue({ ok: false, code: 'interest_invalid', message: 'Choose a configured interest.' });
    const view = renderPanel({ interests: configured });
    await screen.findByLabelText('Name');
    fireEvent.click(screen.getByLabelText('Check-in and registration'));
    view.rerender(createElement(VolunteerProfilePanel, {
      eventId: 'event_1', profileId: 'profile_1', timeZone: 'America/New_York',
      interests: configured.slice(1), benefits: [], onClose: () => undefined,
    }));
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    const alert = await screen.findByRole('alert');
    expect(updateProfile).toHaveBeenCalledExactlyOnceWith('event_1', 'profile_1', {
      name: 'Ada Lovelace', email: 'ada@example.com', phone: null,
      availability: 'Mornings', skills: 'Desk', otherHelp: '', internalNotes: 'Radio',
      interests: ['stage', 'check-in'],
    });
    expect(alert.textContent).toBe('Choose a configured interest.');
    expect(document.activeElement).toBe(alert.parentElement);
    expect(document.body.textContent).not.toContain('Saving keeps those interests unchanged.');
    expect(screen.queryByText('Profile saved.')).toBeNull();
  });

  it('preserves drafts and last status metadata across safe failure, rejection, and retry', async () => {
    const first = deferred<{
      ok: false;
      code: 'conflict';
      message: string;
    }>();
    getProfile.mockResolvedValue({ ok: true, value: profile() });
    setStatus
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({
        ok: true,
        value: profile({
          status: 'CONTACTED',
          statusUpdatedAt: null,
          statusUpdatedById: null,
        }),
      });
    renderPanel();
    await waitFor(() => expect(screen.getByLabelText('Internal notes')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'Unsaved draft' } });
    fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'CONTACTED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
    first.resolve({ ok: false, code: 'conflict', message: 'The exact safe status failure.' });

    let alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The exact safe status failure.');
    expect(document.activeElement).toBe(alert.parentElement);
    expect(document.body.textContent).toContain('Updated 6/1/2027, 11:00:00 AM EDT by organizer_1.');
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe('Unsaved draft');

    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
    alert = await screen.findByRole('alert');
    await waitFor(() =>
      expect(alert.textContent).toContain('Volunteer interest could not be updated. Please try again.'),
    );
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe('Unsaved draft');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Update status' }) as HTMLButtonElement).disabled).toBe(false));

    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
    await waitFor(() => expect(document.body.textContent).toContain('Status updated.'));
    expect(setStatus).toHaveBeenCalledTimes(3);
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe('Unsaved draft');
    expect(document.body.textContent).toContain('Status: Contacted.');
    expect(document.body.textContent).not.toContain('by organizer_1');
  });

  it('keeps edits typed during profile save dirty and submits the existing normalized payload', async () => {
    const saveResult = deferred<{ ok: true; value: OrganizerVolunteerProfile }>();
    getProfile.mockResolvedValue({ ok: true, value: profile() });
    updateProfile.mockReturnValueOnce(saveResult.promise).mockResolvedValueOnce({
      ok: true,
      value: profile({ internalNotes: 'Typed during save' }),
    });
    renderPanel();
    await waitFor(() => expect(screen.getByLabelText('Phone')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: '  +1 555 0100  ' } });
    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'Submitted note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(updateProfile).toHaveBeenCalledWith('event_1', 'profile_1', {
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '+1 555 0100',
      interests: ['check-in'],
      availability: 'Mornings',
      skills: 'Desk',
      otherHelp: '',
      internalNotes: 'Submitted note',
    });
    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'Typed during save' } });
    saveResult.resolve({
      ok: true,
      value: profile({ phone: '+1 555 0100', internalNotes: 'Submitted note' }),
    });
    await waitFor(() => expect(document.body.textContent).toContain('Profile saved.'));
    expect((screen.getByLabelText('Phone') as HTMLInputElement).value).toBe('+1 555 0100');
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe('Typed during save');

    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(2));
    expect(updateProfile.mock.calls[1][2]).toMatchObject({
      phone: '+1 555 0100',
      internalNotes: 'Typed during save',
    });
  });

  it('retains a post-submit inverse edit against the persisted save baseline', async () => {
    const saveResult = deferred<{ ok: true; value: OrganizerVolunteerProfile }>();
    getProfile.mockResolvedValue({
      ok: true,
      value: profile({ internalNotes: 'A' }),
    });
    updateProfile.mockReturnValueOnce(saveResult.promise).mockResolvedValueOnce({
      ok: true,
      value: profile({ availability: 'MORNINGS', internalNotes: 'A' }),
    });
    setStatus
      .mockResolvedValueOnce({
        ok: true,
        value: profile({
          availability: 'MORNINGS',
          internalNotes: 'B',
          status: 'CONTACTED',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        value: profile({
          availability: 'MORNINGS',
          internalNotes: 'Server update after clean',
          status: 'CONTACTED',
        }),
      });
    renderPanel();
    await waitFor(() => expect(screen.getByLabelText('Internal notes')).toBeTruthy());

    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'A' } });
    saveResult.resolve({
      ok: true,
      value: profile({ availability: 'MORNINGS', internalNotes: 'B' }),
    });

    await waitFor(() => expect(document.body.textContent).toContain('Profile saved.'));
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe('A');
    expect((screen.getByLabelText('Availability') as HTMLTextAreaElement).value).toBe('MORNINGS');

    fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'CONTACTED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
    await waitFor(() => expect(document.body.textContent).toContain('Status updated.'));
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe('A');

    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
    await waitFor(() =>
      expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe(
        'Server update after clean',
      ),
    );

    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(2));
    expect(updateProfile.mock.calls[1][2]).toMatchObject({
      availability: 'MORNINGS',
      internalNotes: 'A',
    });
  });

  it('locks name and email after acceptance and keeps edits when save conflicts', async () => {
    getProfile.mockResolvedValue({
      ok: true,
      value: profile({
        acceptances: [
          {
            id: 'acc_1',
            waiverVersionId: 'ver_1',
            version: 1,
            textSnapshot: 'Earlier acceptance wording',
            textSha256: 'abc',
            typedName: 'Ada Lovelace',
            acceptedAt: '2027-06-01T12:00:00.000Z',
          },
        ],
      }),
    });
    updateProfile.mockResolvedValue({
      ok: false,
      code: 'conflict',
      message: 'The profile was updated elsewhere.',
    });
    renderPanel();

    await waitFor(() => expect(screen.getByLabelText('Name')).toBeTruthy());
    const name = screen.getByLabelText('Name') as HTMLInputElement;
    const email = screen.getByLabelText('Email') as HTMLInputElement;
    expect(name.readOnly).toBe(true);
    expect(email.readOnly).toBe(true);
    expect(document.body.textContent).toContain('read-only after a waiver acceptance');
    expect(document.body.textContent).toContain('Earlier acceptance wording');
    expect(screen.queryByRole('button', { name: /delete acceptance/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /edit acceptance/i })).toBeNull();
    expect(document.body.textContent?.toLowerCase()).not.toContain('ticket issued');

    fireEvent.change(screen.getByLabelText('Internal notes'), {
      target: { value: 'Keep this note' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The profile was updated elsewhere.');
    expect(document.activeElement).toBe(alert.parentElement);
    const notes = screen.getByLabelText('Internal notes') as HTMLTextAreaElement;
    expect(notes.value).toBe('Keep this note');
    expect(name.value).toBe('Ada Lovelace');

    notes.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => {
      const again = screen.getByRole('alert');
      expect(again.textContent).toContain('The profile was updated elsewhere.');
      expect(document.activeElement).toBe(again.parentElement);
    });
    expect(updateProfile).toHaveBeenCalledTimes(2);
    expect(notes.value).toBe('Keep this note');
    expect(name.value).toBe('Ada Lovelace');
  });

  it('omits locked identity and retired interests from the exact save payload', async () => {
    getProfile.mockResolvedValue({
      ok: true,
      value: profile({
        interests: ['retired-interest'],
        acceptances: [
          {
            id: 'acc_1',
            waiverVersionId: 'ver_1',
            version: 1,
            textSnapshot: 'Earlier acceptance wording',
            textSha256: 'abc',
            typedName: 'Ada Lovelace',
            acceptedAt: '2027-06-01T12:00:00.000Z',
          },
        ],
      }),
    });
    updateProfile.mockResolvedValue({
      ok: true,
      value: profile({ interests: ['retired-interest'] }),
    });
    renderPanel();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save profile' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(1));
    expect(updateProfile).toHaveBeenCalledWith('event_1', 'profile_1', {
      phone: null,
      availability: 'Mornings',
      skills: 'Desk',
      otherHelp: '',
      internalNotes: 'Radio',
    });
  });

  it('describes a pending benefit without claiming a pass was issued', async () => {
    getProfile.mockResolvedValue({ ok: true, value: profile() });
    renderPanel();
    await waitFor(() => expect(document.body.textContent).toContain('Pending'));
    expect(screen.getByRole('button', { name: 'Mark fulfilled' })).toBeTruthy();
    expect(document.body.textContent).toContain('Neither step issues a ticket.');
    expect(document.body.textContent?.toLowerCase()).not.toContain('ticket issued');
  });

  it('focuses the alert wrapper when the initial profile result fails', async () => {
    getProfile.mockResolvedValue({
      ok: false,
      code: 'not_found',
      message: 'Volunteer profile is not available for this event.',
    });
    renderPanel();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Volunteer profile is not available for this event.');
    expect(document.activeElement).toBe(alert.parentElement);
    expect(getProfile).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Save profile' })).toBeNull();
  });

  it('focuses the alert wrapper when the initial profile load rejects', async () => {
    getProfile.mockRejectedValue(new Error('network down'));
    renderPanel();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Volunteer interest could not be loaded.');
    expect(document.activeElement).toBe(alert.parentElement);
    expect(getProfile).toHaveBeenCalledTimes(1);
  });
});
