/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const { searchForm } = vi.hoisted(() => ({
  searchForm: vi.fn((_props: Record<string, unknown>) => createElement('input')),
}));
vi.mock('@/components/search-form', () => ({ SearchForm: searchForm }));
vi.mock('next/navigation', () => ({}));
import { SearchToggle } from '@/components/search-toggle';

it('owns the keyboard shortcut instead of binding the inner form', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  act(() => root.render(createElement(SearchToggle, { action: '/search' })));
  act(() => container.querySelector('button')?.click());
  // React 19 calls function components with (props, undefined); assert the props only.
  expect(searchForm).toHaveBeenCalled();
  expect(searchForm.mock.calls.at(-1)?.[0]).toMatchObject({ enableShortcut: false });
  act(() => root.unmount());
});
