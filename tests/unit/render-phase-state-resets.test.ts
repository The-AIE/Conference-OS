/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** @vitest-environment jsdom */

/**
 * The helpers that replaced `useEffect(() => setState(...), deps)` under the
 * react-hooks set-state-in-effect rule: state resets when its inputs change,
 * local edits stick otherwise, and the reset is visible in the same render.
 */

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import '../helpers/component-render';
import { useResettableState, useSyncedState } from '@/lib/hooks/use-synced-state';
import {
  useReviewForm,
  type CfpSubmissionForReview,
} from '@/app/(admin)/organizer/events/[slug]/cfp/review/review-content';
import {
  QA_MODE_COOKIE,
  clearQaModeClient,
  isQaModeActivatedClient,
  isQaModeCookieActive,
  readCookie,
  setQaModeClient,
  subscribeQaModeClient,
} from '@/lib/qa/qa-mode';

describe('useSyncedState', () => {
  it('keeps local edits until the source changes, then shows the new source in that render', () => {
    const first = ['a'];
    const second = ['b'];
    const { result, rerender } = renderHook(({ rows }) => useSyncedState(rows), {
      initialProps: { rows: first },
    });
    expect(result.current[0]).toBe(first);

    act(() => result.current[1](['edited']));
    rerender({ rows: first });
    expect(result.current[0]).toEqual(['edited']);

    rerender({ rows: second });
    expect(result.current[0]).toBe(second);
  });

  it('also resets when the reset key changes with the same source', () => {
    const shared: string[] = [];
    const { result, rerender } = renderHook(
      ({ rows, key }) => useSyncedState(rows, key),
      { initialProps: { rows: shared, key: 'session-a' } },
    );
    act(() => result.current[1](['added on a']));
    rerender({ rows: shared, key: 'session-a' });
    expect(result.current[0]).toEqual(['added on a']);

    rerender({ rows: shared, key: 'session-b' });
    expect(result.current[0]).toBe(shared);
  });
});

describe('function-valued state', () => {
  it('stores a function source as a value instead of calling it as an updater', () => {
    const first = () => 'first';
    const second = () => 'second';
    const { result, rerender } = renderHook(({ fn }) => useSyncedState(fn), {
      initialProps: { fn: first },
    });
    expect(result.current[0]).toBe(first);
    rerender({ fn: second });
    expect(result.current[0]).toBe(second);
    rerender({ fn: second });
    expect(result.current[0]).toBe(second);
  });
});

describe('useResettableState', () => {
  it('recomputes only when a dep changes', () => {
    const compute = vi.fn((name: string) => ({ name }));
    const { result, rerender } = renderHook(
      ({ name, open }) => useResettableState(() => compute(name), [name, open]),
      { initialProps: { name: 'Ada', open: true } },
    );
    expect(result.current[0]).toEqual({ name: 'Ada' });

    act(() => result.current[1]({ name: 'typed' }));
    rerender({ name: 'Ada', open: true });
    expect(result.current[0]).toEqual({ name: 'typed' });

    rerender({ name: 'Ada', open: false });
    expect(result.current[0]).toEqual({ name: 'Ada' });

    rerender({ name: 'Grace', open: false });
    expect(result.current[0]).toEqual({ name: 'Grace' });
  });
});

describe('useReviewForm', () => {
  const scored = {
    scores: [{ relevance: 5, clarity: 4, speakerCred: 3, overall: 2, notes: 'saved' }],
  } as unknown as CfpSubmissionForReview;
  const unscored = { scores: [] } as unknown as CfpSubmissionForReview;

  it('re-hydrates from the saved score when the reviewer moves, and keeps edits otherwise', () => {
    const items = [unscored, scored];
    const { result, rerender } = renderHook(
      ({ list, index }) => useReviewForm(list, index),
      { initialProps: { list: items, index: 0 } },
    );
    expect(result.current.notes).toBe('');

    act(() => result.current.setNotes('draft'));
    rerender({ list: items, index: 0 });
    expect(result.current.notes).toBe('draft');

    rerender({ list: items, index: 1 });
    expect(result.current.notes).toBe('saved');
    expect(result.current.scores).toEqual({ relevance: 5, clarity: 4, speakerCred: 3, overall: 2 });

    rerender({ list: [unscored, unscored], index: 1 });
    expect(result.current.notes).toBe('');
  });
});

describe('QA mode cookie store', () => {
  it('notifies subscribers when the cookie is set or cleared, until they unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeQaModeClient(listener);

    setQaModeClient();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(isQaModeCookieActive(readCookie(QA_MODE_COOKIE))).toBe(true);

    clearQaModeClient();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(isQaModeCookieActive(readCookie(QA_MODE_COOKIE))).toBe(false);

    unsubscribe();
    setQaModeClient();
    expect(listener).toHaveBeenCalledTimes(2);
    clearQaModeClient();
  });

  it('sets and clears a custom cookie name, leaving the default cookie alone', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeQaModeClient(listener);

    setQaModeClient('custom-qa');
    expect(isQaModeCookieActive(readCookie('custom-qa'))).toBe(true);
    expect(isQaModeCookieActive(readCookie(QA_MODE_COOKIE))).toBe(false);

    clearQaModeClient('custom-qa');
    expect(isQaModeCookieActive(readCookie('custom-qa'))).toBe(false);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('stays on in memory when the browser drops the cookie, until cleared', () => {
    const descriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')!;
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: () => '',
      set: () => {},
    });
    try {
      setQaModeClient();
      expect(readCookie(QA_MODE_COOKIE)).toBeNull();
      expect(isQaModeActivatedClient()).toBe(true);
      clearQaModeClient();
      expect(isQaModeActivatedClient()).toBe(false);
    } finally {
      Object.defineProperty(document, 'cookie', descriptor);
      delete (document as unknown as Record<string, unknown>).cookie;
    }
  });
});
