/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useLinkedDiscountCode } from '../../src/app/(public)/events/[eventSlug]/register/use-linked-discount-code';

type Code = { id: string; discountPercent: number };

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('useLinkedDiscountCode (#27 ?code= on /register)', () => {
  it('applies the link code once and is pending until it settles', async () => {
    const pendingResult = deferred<{ data?: Code; error?: string }>();
    const validate = vi.fn(() => pendingResult.promise);
    const onApplied = vi.fn();
    const onError = vi.fn();

    const { result, rerender } = renderHook(() =>
      useLinkedDiscountCode<Code>({ linkCode: 'CED25', validate, onApplied, onError })
    );
    rerender();
    rerender();

    expect(validate).toHaveBeenCalledTimes(1);
    expect(validate).toHaveBeenCalledWith('CED25');
    expect(result.current.pending).toBe(true);

    await act(async () => {
      pendingResult.resolve({ data: { id: 'dc_1', discountPercent: 25 } });
    });

    expect(onApplied).toHaveBeenCalledWith({ id: 'dc_1', discountPercent: 25 });
    expect(onError).not.toHaveBeenCalled();
    expect(result.current.pending).toBe(false);
  });

  it('reports a bad code and applies nothing, so full price stands', async () => {
    const validate = vi.fn(async () => ({ error: 'Discount code not found' }));
    const onApplied = vi.fn();
    const onError = vi.fn();

    const { result } = renderHook(() =>
      useLinkedDiscountCode<Code>({ linkCode: 'NOPE25', validate, onApplied, onError })
    );

    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(onApplied).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(
      "The discount code in your link didn't work: Discount code not found"
    );
  });

  it('ignores a slow link result once the person takes over the field', async () => {
    const pendingResult = deferred<{ data?: Code; error?: string }>();
    const onApplied = vi.fn();
    const onError = vi.fn();

    const { result } = renderHook(() =>
      useLinkedDiscountCode<Code>({
        linkCode: 'CED25',
        validate: () => pendingResult.promise,
        onApplied,
        onError,
      })
    );

    act(() => result.current.release());
    // The form can submit right away, before the slow check settles.
    expect(result.current.pending).toBe(false);
    await act(async () => {
      pendingResult.resolve({ data: { id: 'dc_1', discountPercent: 25 } });
    });

    expect(onApplied).not.toHaveBeenCalled();
    expect(result.current.pending).toBe(false);
  });

  it('a link check that never settles does not block the form after release', () => {
    const { result } = renderHook(() =>
      useLinkedDiscountCode<Code>({
        linkCode: 'CED25',
        validate: () => new Promise(() => undefined),
        onApplied: vi.fn(),
        onError: vi.fn(),
      })
    );
    expect(result.current.pending).toBe(true);
    act(() => result.current.release());
    expect(result.current.pending).toBe(false);
  });

  it('ignores a slow link error once the person takes over the field', async () => {
    const pendingResult = deferred<{ data?: Code; error?: string }>();
    const onApplied = vi.fn();
    const onError = vi.fn();

    const { result } = renderHook(() =>
      useLinkedDiscountCode<Code>({
        linkCode: 'CED25',
        validate: () => pendingResult.promise,
        onApplied,
        onError,
      })
    );

    act(() => result.current.release());
    await act(async () => {
      pendingResult.resolve({ error: 'Discount code not found' });
    });

    // The person's own code (or full price) stands; no stale error appears.
    expect(onError).not.toHaveBeenCalled();
    expect(onApplied).not.toHaveBeenCalled();
    expect(result.current.pending).toBe(false);
  });

  it('does nothing without a link code', () => {
    const validate = vi.fn();
    const { result } = renderHook(() =>
      useLinkedDiscountCode<Code>({
        linkCode: null,
        validate,
        onApplied: vi.fn(),
        onError: vi.fn(),
      })
    );
    expect(validate).not.toHaveBeenCalled();
    expect(result.current.pending).toBe(false);
  });

  it('a network failure leaves full price and says so', async () => {
    const onError = vi.fn();
    const { result } = renderHook(() =>
      useLinkedDiscountCode<Code>({
        linkCode: 'CED25',
        validate: () => Promise.reject(new Error('offline')),
        onApplied: vi.fn(),
        onError,
      })
    );
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(onError).toHaveBeenCalledWith(
      "We couldn't check the discount code in your link. Apply it below."
    );
  });
});
