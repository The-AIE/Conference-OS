/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #27: apply a discount code that arrived in the registration link
 * (`/register?code=CED25`, from a partner page) exactly once.
 *
 * - `pending` is true until that validation settles, so the form can refuse
 *   to submit and nobody is charged full price by clicking early.
 * - `release()` hands the field to the person: once they edit, apply, or
 *   remove a code themselves, `pending` clears at once and a slower link
 *   result is ignored.
 * - A failed validation reports through `onError`, and nothing is applied,
 *   so registration continues at full price.
 * - A check that hangs gives up after `CODE_CHECK_TIMEOUT_MS`, so the form
 *   never waits forever.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export type LinkedCodeResult<T> = { data?: T; error?: string };

/** How long a discount-code check may take before the form stops waiting. */
export const CODE_CHECK_TIMEOUT_MS = 15_000;

/** Rejects if `promise` has not settled within `ms`; a late result is dropped. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    );
  });
}

export function useLinkedDiscountCode<T>({
  linkCode,
  validate,
  onApplied,
  onError,
}: {
  linkCode: string | null;
  validate: (code: string) => Promise<LinkedCodeResult<T>>;
  onApplied: (data: T) => void;
  onError: (message: string) => void;
}): { pending: boolean; release: () => void } {
  const [pending, setPending] = useState(() => linkCode !== null);
  const ownsField = useRef(linkCode !== null);
  const started = useRef(false);
  // The latest callbacks, read when the request settles, so the effect does
  // not re-run (and re-validate) when the parent re-renders.
  const handlers = useRef({ validate, onApplied, onError });
  useEffect(() => {
    handlers.current = { validate, onApplied, onError };
  });

  useEffect(() => {
    if (!linkCode || started.current) return;
    started.current = true;
    withTimeout(handlers.current.validate(linkCode), CODE_CHECK_TIMEOUT_MS)
      .then((result) => {
        if (!ownsField.current) return;
        if (result.error) {
          handlers.current.onError(
            `The discount code in your link didn't work: ${result.error}`
          );
        } else if (result.data) {
          handlers.current.onApplied(result.data);
        }
      })
      .catch(() => {
        if (ownsField.current) {
          handlers.current.onError(
            "We couldn't check the discount code in your link. Apply it below."
          );
        }
      })
      .finally(() => setPending(false));
  }, [linkCode]);

  // Taking over the field also ends the wait, so a slow or hung link check
  // never keeps the form from submitting.
  const release = useCallback(() => {
    ownsField.current = false;
    setPending(false);
  }, []);

  return { pending, release };
}
