/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import type { ClientOrganizerVolunteerProgram } from '../../src/app/(admin)/organizer/events/[slug]/volunteers/program-actions';

const save = vi.hoisted(() => vi.fn());

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/volunteers/program-actions',
  () => ({
    saveVolunteerProgramAction: save,
  }),
);

import ProgramSettingsForm from '../../src/app/(admin)/organizer/events/[slug]/volunteers/program-settings-form';

function program(
  overrides: Partial<ClientOrganizerVolunteerProgram> = {},
): ClientOrganizerVolunteerProgram {
  return {
    enabled: false,
    signupOpen: false,
    deadline: null,
    intro: '',
    eligibility: '',
    interests: [],
    benefits: [],
    waiverRequired: false,
    currentWaiverVersionId: null,
    persisted: true,
    versions: [],
    ...overrides,
  };
}

function bannerTarget(text: string): HTMLElement {
  const alert = screen
    .getAllByRole('alert')
    .find((node) => node.textContent?.includes(text));
  const target = alert?.parentElement;
  if (!alert || !target) {
    throw new Error(`Missing focus target for ${text}`);
  }
  return target;
}

function expectBannerFocused(text: string) {
  expect(document.activeElement).toBe(bannerTarget(text));
}

function renderForm(value: ClientOrganizerVolunteerProgram) {
  return render(
    createElement(ProgramSettingsForm, {
      eventId: 'event_1',
      timeZone: 'America/New_York',
      program: value,
      onSaved: () => undefined,
    }),
  );
}

beforeEach(() => {
  save.mockReset();
  save.mockResolvedValue({
    ok: true,
    value: program({ persisted: true }),
  });
});

describe('program settings form', () => {
  it('ignores unsaved suggestions until an explicit load into empty fields', () => {
    renderForm(
      program({
        persisted: false,
        intro: 'SUGGESTED_SENTINEL_INTRO',
        eligibility: 'SUGGESTED_SENTINEL_ELIGIBILITY',
        interests: [{ id: 'check-in', label: 'Check-in and registration', enabled: true }],
        benefits: [
          {
            id: 'shirt',
            label: 'Volunteer shirt',
            conditions: 'while supplies last',
            enabled: false,
          },
        ],
      }),
    );

    expect(document.body.textContent).not.toContain('SUGGESTED_SENTINEL_INTRO');
    expect(document.body.textContent).not.toContain('Check-in and registration');
    expect(document.body.textContent).not.toContain('Volunteer shirt');

    fireEvent.click(screen.getByRole('button', { name: 'Load suggestions' }));

    const interestLabels = () =>
      screen
        .getAllByLabelText(/Interest label/)
        .map((element) => (element as HTMLInputElement).value);
    const benefitLabels = () =>
      screen
        .getAllByLabelText(/Benefit label/)
        .map((element) => (element as HTMLInputElement).value);
    expect(interestLabels()).toContain('Check-in and registration');
    expect(benefitLabels()).toContain('Free general conference pass');
    expect(
      (screen.getByLabelText('Introduction') as HTMLTextAreaElement).value.length,
    ).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Load suggestions' }));
    expect(interestLabels().filter((label) => label === 'Check-in and registration')).toHaveLength(
      1,
    );
  });

  it('keeps a saved empty list and an existing introduction', () => {
    renderForm(program({ intro: 'Kept intro', interests: [], benefits: [] }));
    expect(document.body.textContent).toContain('No interests saved.');
    expect(document.body.textContent).not.toContain('Check-in and registration');

    fireEvent.click(screen.getByRole('button', { name: 'Load suggestions' }));

    expect((screen.getByLabelText('Introduction') as HTMLTextAreaElement).value).toBe(
      'Kept intro',
    );
    expect(
      screen
        .getAllByLabelText(/Interest label/)
        .map((element) => (element as HTMLInputElement).value),
    ).toContain('Check-in and registration');
  });

  it('keeps a new id when the label changes and removes only unsaved rows', () => {
    renderForm(
      program({
        interests: [{ id: 'check-in', label: 'Desk', enabled: true }],
      }),
    );
    expect(screen.queryByRole('button', { name: 'Remove interest' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Add interest' }));
    const created = document.querySelector(
      'input[id$="-interest-id-1"]',
    ) as HTMLInputElement | null;
    if (!created) {
      throw new Error('new interest id field was not rendered');
    }
    const id = created.value;
    expect(id).toMatch(/^[a-z0-9-]{1,64}$/);
    expect(created.readOnly).toBe(true);

    fireEvent.change(screen.getByLabelText('Interest label 2'), {
      target: { value: 'Door' },
    });
    expect(
      (document.querySelector('input[id$="-interest-id-1"]') as HTMLInputElement).value,
    ).toBe(id);
    expect(screen.getAllByRole('button', { name: 'Remove interest' })).toHaveLength(1);
  });

  it('saves an ISO deadline and does not send a waiver pointer', async () => {
    renderForm(program());
    fireEvent.change(screen.getByLabelText('Application deadline'), {
      target: { value: '2027-06-15T09:00' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save program settings' }));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const payload = save.mock.calls[0][1] as Record<string, unknown>;
    expect(save.mock.calls[0][0]).toBe('event_1');
    expect(payload.deadline).toBe('2027-06-15T13:00:00.000Z');
    expect(payload.interests).toEqual([]);
    expect(payload.benefits).toEqual([]);
    expect(payload).not.toHaveProperty('currentWaiverVersionId');
  });

  it('keeps a stored deadline when its displayed wall time is unchanged', async () => {
    const stored = '2027-11-07T05:30:00.000Z';
    renderForm(program({ deadline: stored }));
    expect((screen.getByLabelText('Application deadline') as HTMLInputElement).value).toBe(
      '2027-11-07T01:30',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save program settings' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect((save.mock.calls[0][1] as { deadline: string }).deadline).toBe(stored);
  });

  it('rejects a newly typed ambiguous deadline', async () => {
    renderForm(program({ deadline: null }));
    fireEvent.change(screen.getByLabelText('Application deadline'), {
      target: { value: '2027-11-07T01:30' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save program settings' }));
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        'Enter a valid deadline in America/New_York, or leave it empty.',
      ),
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps typed values when the save fails', async () => {
    save.mockResolvedValue({
      ok: false,
      code: 'conflict',
      message: 'Could not save the program.',
    });
    renderForm(program());
    fireEvent.change(screen.getByLabelText('Introduction'), {
      target: { value: 'Still here' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save program settings' }));

    await waitFor(() =>
      expect(document.body.textContent).toContain('Could not save the program.'),
    );
    expectBannerFocused('Could not save the program.');
    expect((screen.getByLabelText('Introduction') as HTMLTextAreaElement).value).toBe(
      'Still here',
    );

    screen.getByLabelText('Introduction').focus();
    expect(document.activeElement).not.toBe(bannerTarget('Could not save the program.'));
    fireEvent.click(screen.getByRole('button', { name: 'Save program settings' }));
    await waitFor(() => expectBannerFocused('Could not save the program.'));
    expect(save).toHaveBeenCalledTimes(2);
    expect((screen.getByLabelText('Introduction') as HTMLTextAreaElement).value).toBe(
      'Still here',
    );
  });

  it('focuses the validation banner again when the same fields are still invalid', () => {
    renderForm(program());
    fireEvent.change(screen.getByLabelText('Introduction'), {
      target: { value: 'x'.repeat(5001) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save program settings' }));

    expectBannerFocused('Fix the highlighted fields before saving.');
    expect(save).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Introduction') as HTMLTextAreaElement).value).toHaveLength(
      5001,
    );

    screen.getByLabelText('Introduction').focus();
    fireEvent.click(screen.getByRole('button', { name: 'Save program settings' }));
    expectBannerFocused('Fix the highlighted fields before saving.');
    expect(save).not.toHaveBeenCalled();
  });

  it('focuses a rejected save without clearing the typed introduction', async () => {
    save.mockRejectedValue(new Error('database unavailable'));
    renderForm(program());
    fireEvent.change(screen.getByLabelText('Introduction'), {
      target: { value: 'Keep this introduction' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save program settings' }));

    await waitFor(() =>
      expectBannerFocused('Volunteer interest could not be updated. Please try again.'),
    );
    expect((screen.getByLabelText('Introduction') as HTMLTextAreaElement).value).toBe(
      'Keep this introduction',
    );

    screen.getByLabelText('Introduction').focus();
    fireEvent.click(screen.getByRole('button', { name: 'Save program settings' }));
    await waitFor(() =>
      expectBannerFocused('Volunteer interest could not be updated. Please try again.'),
    );
    expect(save).toHaveBeenCalledTimes(2);
    expect((screen.getByLabelText('Introduction') as HTMLTextAreaElement).value).toBe(
      'Keep this introduction',
    );
  });

  it('keeps waiver collection unavailable until an approved version is current', () => {
    const { unmount } = renderForm(program({ waiverRequired: false }));
    const off = screen.getByRole('checkbox', {
      name: /Require the current approved waiver/,
    }) as HTMLInputElement;
    expect(off.disabled).toBe(true);
    expect(off.checked).toBe(false);
    unmount();

    renderForm(
      program({
        waiverRequired: true,
        currentWaiverVersionId: 'ver_old',
        versions: [
          {
            id: 'ver_old',
            version: 1,
            text: 'Earlier wording',
            textSha256: 'abc',
            createdById: 'organizer_1',
            createdAt: '2027-01-01T00:00:00.000Z',
            approvedAt: null,
            approvedById: null,
          },
        ],
      }),
    );
    const on = screen.getByRole('checkbox', {
      name: /Require the current approved waiver/,
    }) as HTMLInputElement;
    expect(on.checked).toBe(true);
    expect(on.disabled).toBe(false);
  });
});
