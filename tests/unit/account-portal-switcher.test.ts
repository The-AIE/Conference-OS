// @vitest-environment jsdom
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement, isValidElement, type ReactNode } from 'react';
import { act, fireEvent } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen, within } from '../helpers/component-render';
import type { PortalDestination } from '@/lib/account-menu';
import { AccountUserButton } from '@/components/account-user-button';

const state = vi.hoisted(() => ({ id: '', path: '/', read: vi.fn() }));
vi.mock('@/app/(public)/profile/portal-actions', () => ({ readAccountPortalsAction: state.read }));
vi.mock('next/navigation', () => ({ usePathname: () => state.path }));
vi.mock('@clerk/nextjs', () => {
  function MenuItems({ children }: { children: ReactNode }) {
    return createElement('div', { 'data-testid': 'account' }, children);
  }
  // Clerk discovers only its own direct MenuItems children.
  function UserButton({ children }: { children: ReactNode }) {
    return isValidElement(children) && children.type === MenuItems ? children : null;
  }
  function Link({ label, href }: { label: string; href: string }) {
    return createElement('a', { href }, label);
  }
  return {
    UserButton: Object.assign(UserButton, { MenuItems, Link }),
    useUser: () => ({ isLoaded: true, isSignedIn: Boolean(state.id),
      user: state.id ? { id: state.id, publicMetadata: { role: 'sponsor' } } : null }),
  };
});

const portals: PortalDestination[] = [
  { kind: 'speaker', label: 'Speaker portal', href: '/speaker' },
  { kind: 'sponsor', label: 'Garden · Forum', href: '/sponsor/garden' },
  { kind: 'sponsor', label: 'Forest · Summit', href: '/sponsor/forest' },
];
const menu = () => within(screen.getByTestId('account'));
const control = () => createElement(AccountUserButton);
beforeEach(() => {
  state.id = 'first';
  state.path = '/';
  state.read.mockReset().mockResolvedValue(portals);
});

it('renders the same destinations in Clerk and the switcher, then refreshes on open, focus and navigation', async () => {
  const view = render(control());
  const button = await screen.findByRole('button', { name: 'Switch portal' });
  const nav = screen.getByRole('navigation', { hidden: true });
  expect(button.getAttribute('popovertarget')).toBe(nav.id);
  const switcher = within(nav);
  for (const { href, label } of portals) {
    expect(menu().getByText(label).getAttribute('href')).toBe(href);
    expect(switcher.getByText(label).closest('a')?.getAttribute('href')).toBe(href);
  }
  state.read.mockResolvedValue(portals.slice(0, 2));
  await act(async () => { fireEvent.click(button); });
  expect(screen.queryAllByText(portals[2].label)).toHaveLength(0);
  expect(menu().getByText(portals[1].label)).toBeTruthy();
  state.read.mockResolvedValue([portals[0]]);
  await act(async () => { fireEvent.focus(window); });
  expect(screen.queryByRole('button', { name: 'Switch portal' })).toBeNull();
  expect(menu().queryByText(portals[1].label)).toBeNull();
  state.read.mockRejectedValue(new Error('offline'));
  state.path = '/profile';
  await act(async () => { view.rerender(control()); });
  expect(menu().queryByText(portals[0].label)).toBeNull();
  expect(menu().getByText('Profile')).toBeTruthy();
});

it('discards delayed responses across account changes and reloads on sign-out and return', async () => {
  let resolveOld!: (destinations: PortalDestination[]) => void;
  state.read.mockReturnValueOnce(new Promise<PortalDestination[]>(resolve => { resolveOld = resolve; }));
  const view = render(control());
  expect(state.read).toHaveBeenCalledWith('first');
  state.id = 'other';
  state.read.mockResolvedValue([portals[0]]);
  view.rerender(control());
  expect(await menu().findByText(portals[0].label)).toBeTruthy();
  expect(state.read).toHaveBeenLastCalledWith('other');
  await act(async () => { resolveOld(portals); });
  expect(screen.queryAllByText(portals[1].label)).toHaveLength(0);
  state.id = '';
  view.rerender(control());
  expect(screen.queryByTestId('account')).toBeNull();
  state.id = 'first';
  state.read.mockResolvedValue(portals);
  view.rerender(control());
  expect(menu().queryByText(portals[1].label)).toBeNull();
  expect(await menu().findByText(portals[1].label)).toBeTruthy();
  state.read.mockResolvedValue([]);
  await act(async () => { window.dispatchEvent(new Event('pageshow')); });
  expect(menu().queryByText(portals[1].label)).toBeNull();
});
