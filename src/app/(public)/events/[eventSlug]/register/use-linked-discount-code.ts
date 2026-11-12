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
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export type LinkedCodeResult<T> = { data?: T; error?: string };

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
    handlers.current
      .validate(linkCode)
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
