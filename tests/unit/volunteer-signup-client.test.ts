/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

const submit = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));

vi.mock(
  '../../src/app/(public)/events/[eventSlug]/volunteers/actions',
  () => ({
    submitVolunteerSignup: submit,
  }),
);

import VolunteerSignupClient from '../../src/app/(public)/events/[eventSlug]/volunteers/volunteer-signup-client';

const needs = [
  {
    id: 'need_1',
    title: 'Registration desk',
    description: 'Welcome attendees.',
    slotsNeeded: 4,
    location: 'Lobby',
    startTime: null,
    endTime: null,
    shiftLabel: null,
    activeCount: 0,
  },
];

function renderSignup() {
  return render(
    createElement(VolunteerSignupClient, {
      eventSlug: 'summit',
      eventName: 'Summit',
      timezone: 'America/New_York',
      needs,
    }),
  );
}

function fillNeedForm() {
  fireEvent.change(screen.getByRole('textbox', { name: /^Name/ }), {
    target: { value: 'Ada Lovelace' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: /^Email/ }), {
    target: { value: 'ada@example.com' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: /^Notes/ }), {
    target: { value: 'Morning desk only' },
  });
  fireEvent.click(screen.getByRole('checkbox', { name: /photograph and\/or record/ }));
}

beforeEach(() => {
  submit.mockReset();
  refresh.mockReset();
});

describe('VolunteerSignupClient error focus', () => {
  it('focuses a failed need signup again and keeps the entered fields', async () => {
    submit.mockResolvedValue({ success: false, error: 'That need is full.' });
    renderSignup();
    fillNeedForm();
    fireEvent.click(screen.getByRole('button', { name: 'Sign up to volunteer' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('That need is full.');
    expect(document.activeElement).toBe(alert);
    expect((screen.getByRole('textbox', { name: /^Name/ }) as HTMLInputElement).value).toBe(
      'Ada Lovelace',
    );
    expect((screen.getByRole('textbox', { name: /^Email/ }) as HTMLInputElement).value).toBe(
      'ada@example.com',
    );
    expect((screen.getByRole('textbox', { name: /^Notes/ }) as HTMLTextAreaElement).value).toBe(
      'Morning desk only',
    );
    expect(
      (screen.getByRole('checkbox', { name: /photograph and\/or record/ }) as HTMLInputElement)
        .checked,
    ).toBe(true);

    screen.getByRole('textbox', { name: /^Name/ }).focus();
    // The error DOM can commit before the pending transition ends, so the
    // control may still be the disabled "Submitting…" button at this point.
    const retry = await screen.findByRole('button', { name: 'Sign up to volunteer' });
    expect((retry as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(retry);
    await waitFor(() => {
      const again = screen.getByRole('alert');
      expect(again.textContent).toContain('That need is full.');
      expect(document.activeElement).toBe(again);
    });
    expect(submit).toHaveBeenCalledTimes(2);
    expect((screen.getByRole('textbox', { name: /^Name/ }) as HTMLInputElement).value).toBe(
      'Ada Lovelace',
    );
    expect(refresh).not.toHaveBeenCalled();
  });
});
