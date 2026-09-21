/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { act, createElement, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
import { SearchForm } from '@/components/search-form';
import { SearchToggle } from '@/components/search-toggle';

/**
 * #2078: the parent bar pairs an inline SearchForm (visible at xl) with a
 * SearchToggle (visible below xl). Exactly one owns ⌘/Ctrl+K at each width.
 */
describe('parent-bar search shortcut across breakpoints', () => {
  let root: Root;
  let container: HTMLDivElement;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  /** Renders both controls; `wide` mimics xl, where the toggle is display:none and the form shows. */
  async function renderBar(wide: boolean) {
    await act(async () =>
      root.render(
        createElement(
          Fragment,
          null,
          createElement(
            'div',
            { 'data-testid': 'inline-wrap', style: { display: wide ? 'flex' : 'none' } },
            createElement(SearchForm, { action: '/search', placeholder: 'Search', compact: true, enableShortcut: true })
          ),
          createElement(
            'div',
            { 'data-testid': 'toggle-wrap', style: { display: wide ? 'none' : 'block' } },
            createElement(SearchToggle, { action: '/search', placeholder: 'Search' })
          )
        )
      )
    );
  }

  it.each([['metaKey'], ['ctrlKey']])('focuses the inline field at xl (%s)', async (key) => {
    await renderBar(true);
    const event = new KeyboardEvent('keydown', { key: 'k', [key]: true, cancelable: true });
    await act(async () => window.dispatchEvent(event));
    const inline = container.querySelector('[data-testid="inline-wrap"] input');
    expect(document.activeElement).toBe(inline);
    expect(event.defaultPrevented).toBe(true);
    expect(container.querySelector('[data-testid="toggle-wrap"] input')).toBeNull();
  });

  it('a breakpoint-hidden form with the shortcut enabled neither focuses nor swallows ⌘K', async () => {
    await act(async () =>
      root.render(
        createElement(
          'div',
          { style: { display: 'none' } },
          createElement(SearchForm, { action: '/search', placeholder: 'Search', enableShortcut: true })
        )
      )
    );
    const event = new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true });
    await act(async () => window.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(container.querySelector('input'));
  });

  it('leaves the shortcut to the toggle below xl, where the inline form is hidden', async () => {
    await renderBar(false);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true })));
    const toggleInput = container.querySelector('[data-testid="toggle-wrap"] input');
    expect(toggleInput).not.toBeNull();
    expect(document.activeElement).toBe(toggleInput);
  });
});
