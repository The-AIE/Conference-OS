/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 * @vitest-environment jsdom
 */

import { act, createElement } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestModeBanner } from '@/components/test-mode-banner';
import { TEST_MODE_UI_COOKIE } from '@/lib/test-mode';
import { cleanup } from '../helpers/component-render';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const BANNER_CLASS_NAME =
  'sticky top-0 z-[60] flex items-center justify-center gap-2 bg-fuchsia-700 px-3 py-1.5 text-center text-sm font-semibold text-white';

function renderServerTree(): string {
  const browserDocument = globalThis.document;
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: undefined,
  });

  try {
    return renderToString(createElement(TestModeBanner));
  } finally {
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: browserDocument,
    });
  }
}

async function hydrateBanner(cookieValue?: string) {
  document.cookie = `${TEST_MODE_UI_COOKIE}=; path=/; max-age=0`;
  if (cookieValue !== undefined) {
    document.cookie = `${TEST_MODE_UI_COOKIE}=${cookieValue}; path=/`;
  }

  const container = document.createElement('div');
  container.innerHTML = renderServerTree();
  document.body.append(container);

  const recoverableErrors: unknown[] = [];
  const consoleError = vi.spyOn(console, 'error');
  let root: Root | undefined;

  await act(async () => {
    root = hydrateRoot(container, createElement(TestModeBanner), {
      onRecoverableError: (error) => recoverableErrors.push(error),
    });
    await Promise.resolve();
  });

  return { consoleError, container, recoverableErrors, root: root! };
}

afterEach(() => {
  document.cookie = `${TEST_MODE_UI_COOKIE}=; path=/; max-age=0`;
  vi.restoreAllMocks();
  cleanup();
});

describe('TestModeBanner hydration', () => {
  it('hydrates without errors and shows the exact existing banner after reading a valid cookie', async () => {
    const { consoleError, container, recoverableErrors, root } =
      await hydrateBanner('speaker');

    expect(consoleError).not.toHaveBeenCalled();
    expect(recoverableErrors).toEqual([]);

    const banner = container.querySelector('[role="status"]');
    expect(banner).not.toBeNull();
    expect(banner?.className).toBe(BANNER_CLASS_NAME);
    expect(banner?.textContent).toBe(
      'TEST MODE — acting as Test Speaker. Not a real user.'
    );

    await act(async () => root.unmount());
  });

  it('hydrates without errors and remains empty when the cookie is missing', async () => {
    const { consoleError, container, recoverableErrors, root } =
      await hydrateBanner();

    expect(consoleError).not.toHaveBeenCalled();
    expect(recoverableErrors).toEqual([]);
    expect(container.innerHTML).toBe('');

    await act(async () => root.unmount());
  });
});
