/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #27: the registration form never submits while a discount code is being
 * checked, whether the check came from the partner link (?code=) or from the
 * Apply button, and a failed check frees the form so full price still works.
 * `fireEvent.submit` is the Enter-key path; the disabled button is the click
 * path.
 */

import { createElement, type ReactNode } from 'react';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Event } from '@prisma/client';
import { render, screen } from '../helpers/component-render';

const mocks = vi.hoisted(() => ({
  validateDiscountCode: vi.fn(),
  createRegistration: vi.fn(),
  requestInvoiceRegistration: vi.fn(),
  push: vi.fn(),
  search: { value: '' },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
  useSearchParams: () => new URLSearchParams(mocks.search.value),
}));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) =>
    createElement('a', { href }, children),
}));
vi.mock('@/components/stripe-test-mode', () => ({
  StripeTestModeBanner: () => null,
  StripeTestCardHelp: () => null,
}));
vi.mock('@/components/field-help', () => ({
  FieldHelp: () => null,
  fieldHelpDescribedById: () => undefined,
}));
vi.mock('../../src/app/(public)/events/[eventSlug]/register/actions', () => ({
  validateDiscountCode: mocks.validateDiscountCode,
  createRegistration: mocks.createRegistration,
  requestInvoiceRegistration: mocks.requestInvoiceRegistration,
}));

import RegisterClient from '../../src/app/(public)/events/[eventSlug]/register/register-client';

type Code = { id: string; discountPercent: number | null; discountAmount: number | null };

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const event = {
  id: 'event_1',
  slug: 'ata-2027',
  name: 'All Things AI 2027',
  status: 'PUBLISHED',
  startDate: new Date('2030-04-18T13:00:00.000Z'),
  endDate: new Date('2030-04-20T21:00:00.000Z'),
  timezone: 'America/New_York',
} as unknown as Event;

const ticketTypes = [
  {
    id: 'tt_1',
    name: 'Conference pass',
    description: null,
    price: 10000,
    quantity: 10,
    sold: 0,
    held: 0,
    remaining: 10,
    purchasable: true,
  },
] as unknown as Parameters<typeof RegisterClient>[0]['ticketTypes'];

function renderForm() {
  const view = render(
    createElement(RegisterClient, {
      event,
      ticketTypes,
      registrationCount: 0,
      totalCapacity: 10,
      questions: [],
      termsDocumentUpdatedAt: 'template',
    })
  );
  fireEvent.change(screen.getByPlaceholderText('John'), { target: { value: 'Pat' } });
  fireEvent.change(screen.getByPlaceholderText('Doe'), { target: { value: 'Partner' } });
  fireEvent.change(screen.getByPlaceholderText('john@example.com'), {
    target: { value: 'pat@example.com' },
  });
  fireEvent.click(screen.getByRole('checkbox', { name: /Terms of Service/i }));
  const form = view.container.querySelector('form');
  if (!form) throw new Error('registration form not rendered');
  return form;
}

const submitButton = () =>
  screen.getByRole('button', {
    name: /Applying your discount|Proceed to Checkout/,
  }) as HTMLButtonElement;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.search.value = '';
  mocks.createRegistration.mockResolvedValue({ error: 'stopped in test' });
});

describe('RegisterClient holds submit while a discount code is checked (#27)', () => {
  it('blocks button and Enter-key submits during a manual Apply, then submits with the code', async () => {
    const check = deferred<{ data?: Code; error?: string }>();
    mocks.validateDiscountCode.mockReturnValueOnce(check.promise);
    const form = renderForm();

    fireEvent.change(screen.getByPlaceholderText('Enter discount code'), {
      target: { value: 'ced25' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(submitButton().disabled).toBe(true);
    expect(submitButton().textContent).toContain('Applying your discount…');
    fireEvent.submit(form);
    expect(mocks.createRegistration).not.toHaveBeenCalled();

    await act(async () => {
      check.resolve({ data: { id: 'dc_1', discountPercent: 25, discountAmount: null } });
    });

    expect(submitButton().disabled).toBe(false);
    expect(screen.getByText('$75.00')).toBeTruthy();
    fireEvent.submit(form);
    await waitFor(() => expect(mocks.createRegistration).toHaveBeenCalledTimes(1));
    expect(mocks.createRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ discountCodeId: 'dc_1' })
    );
  });

  it('keeps blocking when Apply is clicked while the link check is still running', async () => {
    mocks.search.value = 'code=CED25';
    const manual = deferred<{ data?: Code; error?: string }>();
    mocks.validateDiscountCode
      .mockReturnValueOnce(new Promise(() => undefined)) // link check hangs
      .mockReturnValueOnce(manual.promise); // then Apply
    const form = renderForm();

    expect(submitButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    // Releasing the link check must not open a full-price window.
    expect(submitButton().disabled).toBe(true);
    fireEvent.submit(form);
    expect(mocks.createRegistration).not.toHaveBeenCalled();

    await act(async () => {
      manual.resolve({ data: { id: 'dc_1', discountPercent: 25, discountAmount: null } });
    });
    expect(submitButton().disabled).toBe(false);
  });

  it('a check that fails frees the form so the person can register at full price', async () => {
    mocks.validateDiscountCode.mockRejectedValueOnce(new Error('offline'));
    const form = renderForm();

    fireEvent.change(screen.getByPlaceholderText('Enter discount code'), {
      target: { value: 'CED25' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    });

    await waitFor(() =>
      expect(
        screen.getByText("We couldn't check that code. Try again, or register without it.")
      ).toBeTruthy()
    );
    expect(submitButton().disabled).toBe(false);
    fireEvent.submit(form);
    await waitFor(() => expect(mocks.createRegistration).toHaveBeenCalledTimes(1));
    expect(mocks.createRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ discountCodeId: undefined })
    );
  });

  it('a malformed ?code= says so, leaves the field empty, and still registers at full price', async () => {
    mocks.search.value = 'code=CED%2025';
    const form = renderForm();

    expect(mocks.validateDiscountCode).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        "The discount code in your link didn't work. Type your code below and apply it."
      )
    ).toBeTruthy();
    expect((screen.getByPlaceholderText('Enter discount code') as HTMLInputElement).value).toBe('');
    expect(submitButton().disabled).toBe(false);

    fireEvent.submit(form);
    await waitFor(() => expect(mocks.createRegistration).toHaveBeenCalledTimes(1));
    expect(mocks.createRegistration).toHaveBeenCalledWith(
      expect.objectContaining({ discountCodeId: undefined })
    );
  });
});
