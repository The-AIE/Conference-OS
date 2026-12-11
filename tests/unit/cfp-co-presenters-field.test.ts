/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { useForm } from 'react-hook-form';
import { fireEvent, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import { zodResolver } from '@hookform/resolvers/zod';
import { CFP_MAX_CO_PRESENTERS, cfpSubmissionSchema, type CfpSubmissionFormInput } from '@/lib/cfp-validation';
import { CfpCoPresentersField } from '@/app/(public)/events/[eventSlug]/cfp/cfp-co-presenters-field';

const onSubmit = vi.fn();

function Harness() {
  const { control, register, handleSubmit, formState } = useForm<CfpSubmissionFormInput>();
  return createElement(
    'form',
    { onSubmit: handleSubmit((data) => onSubmit(data.coPresenters)) },
    createElement(CfpCoPresentersField, { control, register, errors: formState.errors }),
    createElement('button', { type: 'submit' }, 'Submit')
  );
}

it('starts with no rows, adds and removes co-presenters, and submits what was typed', async () => {
  render(createElement(Harness));
  expect(screen.queryByText('Co-presenter 1')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Add a co-presenter' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add another co-presenter' }));
  const names = screen.getAllByLabelText('Full name *');
  fireEvent.change(names[0], { target: { value: 'Removed Person' } });
  fireEvent.change(names[1], { target: { value: 'Grace Hopper' } });
  fireEvent.change(screen.getAllByLabelText('Organization')[1], { target: { value: 'US Navy' } });

  fireEvent.click(screen.getByRole('button', { name: 'Remove co-presenter 1' }));
  expect(screen.getAllByLabelText('Full name *')).toHaveLength(1);

  fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
  await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
  expect(onSubmit.mock.calls[0][0]).toEqual([
    expect.objectContaining({ name: 'Grace Hopper', organization: 'US Navy' }),
  ]);
});

it(`stops offering another row at ${CFP_MAX_CO_PRESENTERS} co-presenters`, () => {
  render(createElement(Harness));
  fireEvent.click(screen.getByRole('button', { name: 'Add a co-presenter' }));
  for (let added = 1; added < CFP_MAX_CO_PRESENTERS; added += 1) {
    fireEvent.click(screen.getByRole('button', { name: 'Add another co-presenter' }));
  }

  expect(screen.getAllByLabelText('Full name *')).toHaveLength(CFP_MAX_CO_PRESENTERS);
  expect(screen.queryByRole('button', { name: /Add (a|another) co-presenter/ })).toBeNull();
});

function ValidatedHarness() {
  const { control, register, handleSubmit, formState } = useForm<CfpSubmissionFormInput>({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(cfpSubmissionSchema) as any,
  });
  return createElement(
    'form',
    { onSubmit: handleSubmit(() => undefined) },
    createElement(CfpCoPresentersField, { control, register, errors: formState.errors }),
    createElement('button', { type: 'submit' }, 'Submit')
  );
}

it('marks the name required and ties a validation error to its input', async () => {
  render(createElement(ValidatedHarness));
  fireEvent.click(screen.getByRole('button', { name: 'Add a co-presenter' }));
  const name = screen.getByLabelText('Full name *');
  expect(name.getAttribute('aria-required')).toBe('true');
  expect(screen.getByLabelText('Organization').getAttribute('aria-required')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
  const alert = await screen.findByText('Co-presenter name is required (200 characters max)');

  expect(name.getAttribute('aria-invalid')).toBe('true');
  expect(name.getAttribute('aria-describedby')).toBe(alert.id);
  expect(alert.id).toBe('cfp-co-presenter-0-name-error');
});
