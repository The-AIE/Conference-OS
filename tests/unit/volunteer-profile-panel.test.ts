/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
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

function renderPanel() {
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
    }),
  );
}

describe('volunteer profile panel', () => {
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
