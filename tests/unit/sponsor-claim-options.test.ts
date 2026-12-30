/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { act, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import SponsorClaimClient from '@/app/(public)/events/[eventSlug]/sponsor-claim/[claimToken]/claim-client';
import { validateRegistrationAnswers, type PublicRegistrationQuestion } from '@/lib/registration-questions';

const claim = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/app/(public)/events/[eventSlug]/sponsor-claim/actions', () => ({
  claimSponsorCompTicketAction: claim,
}));

// Implicit option values collapse whitespace. The collapsed text may even
// match a *different* configured choice, so checking only for success misses it.
for (const type of ['SELECT', 'MULTISELECT'] as const) {
  it(`submits the exact ${type} training choice when option text differs only in spacing`, async () => {
    claim.mockReset().mockResolvedValue({ data: {} });
    const options = ['Track B', 'Track  B'];
    const question: PublicRegistrationQuestion = {
      id: 'training', label: 'Training', type, options, required: true, displayOrder: 0,
      helpText: null, ticketTypeIds: ['pass'], conditionalQuestionId: null, conditionalEquals: null,
    };
    render(createElement(SponsorClaimClient, { seat: {
      claimToken: 'synthetic', status: 'SENT', claimTokenExpiresAt: null, unavailable: null,
      ticketTypeId: 'pass', ticketTypeName: 'Training pass', sponsorCompanyName: 'Example',
      event: { slug: 'fixture', name: 'Fixture', registrationQuestions: [question] },
    } }));
    const select = screen.getByLabelText(/Training/) as HTMLSelectElement;
    expect(Array.from(select.options, option => option.value).filter(Boolean)).toEqual(options);
    const last = select.options[select.options.length - 1];
    last.selected = true;
    fireEvent.change(select);
    fireEvent.change(screen.getByPlaceholderText('First name'), { target: { value: 'Test' } });
    fireEvent.change(screen.getByPlaceholderText('Last name'), { target: { value: 'Guest' } });
    fireEvent.change(screen.getByPlaceholderText('Email'), { target: { value: 'test@example.test' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Claim complimentary pass' })); });
    expect(claim).toHaveBeenCalledTimes(1);
    const answers = claim.mock.calls[0][0].answers;
    const value = type === 'SELECT' ? options[1] : [options[1]];
    expect(answers).toEqual({ training: value });
    expect(validateRegistrationAnswers([question], 'pass', answers)).toEqual({
      ok: true, values: [{ questionId: 'training', value }],
    });
  });
}

it('allows the exact decimal parent answer needed to reveal mandatory training', async () => {
  claim.mockReset().mockResolvedValue({ data: {} });
  const parent: PublicRegistrationQuestion = {
    id: 'hours', label: 'Hours', type: 'NUMBER', options: [], required: false, displayOrder: 0,
    helpText: null, ticketTypeIds: ['pass'], conditionalQuestionId: null, conditionalEquals: null,
  };
  const training: PublicRegistrationQuestion = {
    ...parent, id: 'training', label: 'Training', type: 'SELECT', options: ['East', 'West'],
    displayOrder: 1, required: true, conditionalQuestionId: parent.id, conditionalEquals: '1.5',
  };
  const registrationQuestions = [parent, training];
  render(createElement(SponsorClaimClient, { seat: {
    claimToken: 'synthetic', status: 'SENT', claimTokenExpiresAt: null, unavailable: null,
    ticketTypeId: 'pass', ticketTypeName: 'Training pass', sponsorCompanyName: 'Example',
    event: { slug: 'fixture', name: 'Fixture', registrationQuestions },
  } }));
  const hours = screen.getByLabelText('Hours') as HTMLInputElement;
  fireEvent.change(hours, { target: { value: '1.5' } });
  fireEvent.change(screen.getByLabelText(/Training/), { target: { value: 'East' } });
  expect(hours.validity.stepMismatch).toBe(false);
  fireEvent.change(screen.getByPlaceholderText('First name'), { target: { value: 'Test' } });
  fireEvent.change(screen.getByPlaceholderText('Last name'), { target: { value: 'Guest' } });
  fireEvent.change(screen.getByPlaceholderText('Email'), { target: { value: 'test@example.test' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Claim complimentary pass' })); });
  expect(claim).toHaveBeenCalledTimes(1);
  const answers = claim.mock.calls[0][0].answers;
  expect(answers).toEqual({ hours: '1.5', training: 'East' });
  expect(validateRegistrationAnswers(registrationQuestions, 'pass', answers).ok).toBe(true);
});
