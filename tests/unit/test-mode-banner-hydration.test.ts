/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 * @vitest-environment jsdom
 */

import { act, createElement, type ComponentType } from 'react';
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
const ICON_CLASS_NAME = 'lucide lucide-flask-conical h-4 w-4 shrink-0';
type RefreshedBannerProps = { serverCookieValue: string | null };
const RefreshableTestModeBanner = TestModeBanner as ComponentType<RefreshedBannerProps>;

function bannerElement(serverCookieValue: string | null) {
  return createElement(RefreshableTestModeBanner, { serverCookieValue });
}

function renderServerTree(serverCookieValue: string | null): string {
  const browserDocument = globalThis.document;
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: undefined,
  });

  try {
    return renderToString(bannerElement(serverCookieValue));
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
  const serverHtml = renderServerTree(cookieValue ?? null);
  container.innerHTML = serverHtml;
  document.body.append(container);

  const recoverableErrors: unknown[] = [];
  const consoleError = vi.spyOn(console, 'error');
  let root: Root | undefined;

  await act(async () => {
    root = hydrateRoot(container, bannerElement(cookieValue ?? null), {
      onRecoverableError: (error) => recoverableErrors.push(error),
    });
    await Promise.resolve();
  });

  const refresh = async (nextCookieValue?: string) => {
    document.cookie = `${TEST_MODE_UI_COOKIE}=; path=/; max-age=0`;
    if (nextCookieValue !== undefined) {
      document.cookie = `${TEST_MODE_UI_COOKIE}=${nextCookieValue}; path=/`;
    }

    await act(async () => {
      root!.render(bannerElement(nextCookieValue ?? null));
      await Promise.resolve();
    });
  };

  return {
    consoleError,
    container,
    recoverableErrors,
    refresh,
    root: root!,
    serverHtml,
  };
}

function expectExactBanner(container: HTMLElement, label: string) {
  const banner = container.querySelector('[role="status"]');
  expect(banner).not.toBeNull();
  expect(banner?.className).toBe(BANNER_CLASS_NAME);
  expect(banner?.textContent).toBe(
    `TEST MODE — acting as ${label}. Not a real user.`
  );

  const icon = banner?.querySelector('svg');
  expect(icon?.getAttribute('aria-hidden')).toBe('true');
  expect(icon?.getAttribute('class')).toBe(ICON_CLASS_NAME);
}

afterEach(() => {
  document.cookie = `${TEST_MODE_UI_COOKIE}=; path=/; max-age=0`;
  vi.restoreAllMocks();
  cleanup();
});

describe('TestModeBanner hydration', () => {
  it('hydrates without errors and shows the exact existing banner after reading a valid cookie', async () => {
    const { consoleError, container, recoverableErrors, root, serverHtml } =
      await hydrateBanner('speaker');

    expect(serverHtml).toBe('');
    expect(consoleError).not.toHaveBeenCalled();
    expect(recoverableErrors).toEqual([]);
    expectExactBanner(container, 'Test Speaker');

    await act(async () => root.unmount());
  });

  it('hydrates without errors and remains empty when the cookie is missing', async () => {
    const { consoleError, container, recoverableErrors, root, serverHtml } =
      await hydrateBanner();

    expect(serverHtml).toBe('');
    expect(consoleError).not.toHaveBeenCalled();
    expect(recoverableErrors).toEqual([]);
    expect(container.innerHTML).toBe('');

    await act(async () => root.unmount());
  });

  it('remains empty for an invalid display cookie', async () => {
    const { consoleError, container, recoverableErrors, root, serverHtml } =
      await hydrateBanner('site-admin');

    expect(serverHtml).toBe('');
    expect(consoleError).not.toHaveBeenCalled();
    expect(recoverableErrors).toEqual([]);
    expect(container.innerHTML).toBe('');

    await act(async () => root.unmount());
  });

  it('shows the selected persona after activation refresh preserves the mounted component', async () => {
    const { consoleError, container, recoverableErrors, refresh, root } =
      await hydrateBanner();

    await refresh('speaker');

    expectExactBanner(container, 'Test Speaker');
    expect(consoleError).not.toHaveBeenCalled();
    expect(recoverableErrors).toEqual([]);

    await act(async () => root.unmount());
  });

  it('removes the existing banner after deactivation refresh preserves the mounted component', async () => {
    const { consoleError, container, recoverableErrors, refresh, root } =
      await hydrateBanner('speaker');

    expectExactBanner(container, 'Test Speaker');
    await refresh();

    expect(container.innerHTML).toBe('');
    expect(consoleError).not.toHaveBeenCalled();
    expect(recoverableErrors).toEqual([]);

    await act(async () => root.unmount());
  });

  it('updates the exact label after persona-change refresh preserves the mounted component', async () => {
    const { consoleError, container, recoverableErrors, refresh, root } =
      await hydrateBanner('speaker');

    expectExactBanner(container, 'Test Speaker');
    await refresh('sponsor');

    expectExactBanner(container, 'Test Sponsor');
    expect(consoleError).not.toHaveBeenCalled();
    expect(recoverableErrors).toEqual([]);

    await act(async () => root.unmount());
  });
});
