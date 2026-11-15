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

vi.mock(
  '../../src/app/(public)/events/[eventSlug]/volunteers/program-actions',
  () => ({
    submitVolunteerInterestAction: submit,
  }),
);

import VolunteerInterestForm from '../../src/app/(public)/events/[eventSlug]/volunteers/volunteer-interest-form';

const interests = [
  { id: 'check-in', label: 'Check-in and registration' },
  { id: 'other', label: 'Other' },
];

function renderForm(waiver: { version: number; text: string } | null = null) {
  return render(
    createElement(VolunteerInterestForm, {
      eventSlug: 'summit',
      interests,
      waiver,
    }),
  );
}

beforeEach(() => {
  submit.mockReset();
});

describe('VolunteerInterestForm', () => {
  it('omits waiver controls when collection is off', () => {
    renderForm(null);

    expect(screen.queryByText('I accept this waiver wording.')).toBeNull();
    expect(screen.queryByLabelText('Type your name to accept')).toBeNull();
    expect(screen.getByText(/does not assign a role or issue a pass/)).toBeTruthy();
  });

  it('shows the exact waiver text unchecked and reveals Other help', () => {
    const { container } = renderForm({
      version: 1,
      text: 'Synthetic line one.\nSynthetic line two.',
    });

    const waiver = container.querySelector('.whitespace-pre-wrap');
    expect(waiver?.textContent).toBe('Synthetic line one.\nSynthetic line two.');
    const box = screen.getByRole('checkbox', {
      name: 'I accept this waiver wording.',
    });
    expect((box as HTMLInputElement).checked).toBe(false);

    expect(screen.queryByLabelText('How else would you like to help?')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Other' }));
    expect(
      screen.getByLabelText('How else would you like to help?'),
    ).toBeTruthy();
  });

  it('keeps submitted values when validation fails', async () => {
    submit.mockResolvedValue({
      ok: false,
      code: 'invalid_request',
      message: 'Enter a valid email address.',
    });
    renderForm(null);
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Ada Lovelace' },
    });
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'not-an-email' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Check-in and registration' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit interest' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Enter a valid email address.');
    expect(document.activeElement).toBe(alert.parentElement);
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
      'Ada Lovelace',
    );
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe(
      'not-an-email',
    );
  });

  it('replaces a stale waiver and requires acceptance again', async () => {
    submit.mockResolvedValue({
      ok: false,
      code: 'waiver_stale',
      message: 'The waiver changed. Review the current wording and accept it again.',
      waiver: { version: 2, text: 'Current synthetic wording.\nSecond line.' },
    });
    renderForm({ version: 1, text: 'Old wording.' });
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Ada Lovelace' },
    });
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'ada@example.com' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'I accept this waiver wording.' }));
    fireEvent.change(screen.getByLabelText('Type your name to accept'), {
      target: { value: 'Ada Lovelace' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit interest' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The waiver changed.');
    expect(screen.getByText(/Current synthetic wording/)).toBeTruthy();
    expect(
      (
        screen.getByRole('checkbox', {
          name: 'I accept this waiver wording.',
        }) as HTMLInputElement
      ).checked,
    ).toBe(false);
    expect(
      (screen.getByLabelText('Type your name to accept') as HTMLInputElement).value,
    ).toBe('');
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe(
      'Ada Lovelace',
    );
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe(
      'ada@example.com',
    );
  });

  it('announces opaque interest received and does not claim a pass, role, or waiver', async () => {
    submit.mockResolvedValue({ ok: true, value: { status: 'accepted' } });
    renderForm(null);
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'Ada Lovelace' },
    });
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'ada@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit interest' }));

    const status = await screen.findByRole('status');
    expect(status.textContent).toContain(
      'We received your interest. An organizer will follow up.',
    );
    expect(document.activeElement).toBe(status);
    expect(status.textContent).not.toMatch(/ticket|pass|role|waiver/i);
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('');
  });

  it('disables submit while the request is in flight', async () => {
    let finish: (value: unknown) => void = () => undefined;
    submit.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderForm(null);
    const button = screen.getByRole('button', { name: 'Submit interest' });
    fireEvent.click(button);

    await waitFor(() => {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    });
    fireEvent.click(button);
    expect(submit).toHaveBeenCalledTimes(1);

    finish({ ok: true, value: { status: 'accepted' } });
    await screen.findByRole('status');
  });
});
