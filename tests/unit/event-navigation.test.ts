/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  default as EventWorkspaceShell,
  getFocusWrapTarget,
  NavContent,
  type NavItem,
} from '../../src/app/(admin)/organizer/events/[slug]/event-workspace-shell';

const replaceMock = vi.fn();

vi.mock('next/navigation', () => ({
  useParams: () => ({ slug: 'demo' }),
  usePathname: () => '/organizer/events/demo',
  useRouter: () => ({ replace: replaceMock, push: vi.fn(), prefetch: vi.fn() }),
}));

function TestIcon(props: { className?: string; 'aria-hidden'?: boolean }) {
  return createElement('svg', props);
}

describe('event navigation', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.stubGlobal(
      'requestAnimationFrame',
      (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 0)
    );
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => window.clearTimeout(handle));
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('preserves accessible link names and current-page state when collapsed', () => {
    const items: NavItem[] = [
      {
        name: 'Overview',
        href: '/organizer/events/demo',
        icon: TestIcon,
        isActive: true,
      },
      {
        name: 'Schedule',
        href: '/organizer/events/demo/schedule',
        icon: TestIcon,
        isActive: false,
      },
    ];

    const markup = renderToStaticMarkup(
      createElement(NavContent, {
        id: 'event-desktop-navigation',
        ariaLabel: 'Event pages',
        items,
        collapsed: true,
        onItemClick: () => {},
      })
    );

    expect(markup).toContain('id="event-desktop-navigation"');
    expect(markup).toContain('aria-label="Event pages"');
    expect(markup).toContain('aria-current="page"');
    expect(markup).toContain('<span class="sr-only">Overview</span>');
    expect(markup).toContain('<span class="sr-only">Schedule</span>');
  });

  it('wraps keyboard focus at both ends of the mobile drawer', () => {
    expect(getFocusWrapTarget(2, 3, false)).toBe(0);
    expect(getFocusWrapTarget(0, 3, true)).toBe(2);
    expect(getFocusWrapTarget(-1, 3, false)).toBe(0);
    expect(getFocusWrapTarget(1, 3, false)).toBeNull();
    expect(getFocusWrapTarget(1, 3, true)).toBeNull();
    expect(getFocusWrapTarget(0, 0, false)).toBeNull();
  });

  it('manages mobile keyboard focus and desktop disclosure state', async () => {
    await act(async () => {
      root.render(
        createElement(
          EventWorkspaceShell,
          {
            eventName: 'Demo Conference',
            eventSlug: 'demo',
          } as ComponentProps<typeof EventWorkspaceShell>,
          createElement('p', null, 'Event content')
        )
      );
    });

    const openButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Open navigation"]'
    );
    expect(openButton).not.toBeNull();
    expect(openButton?.getAttribute('aria-expanded')).toBe('false');
    expect(openButton?.getAttribute('aria-controls')).toBe('event-mobile-navigation-dialog');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector('main')).toBeNull();

    openButton?.focus();
    act(() => {
      openButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    const dialog = container.querySelector<HTMLElement>('#event-mobile-navigation-dialog');
    const closeButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Close navigation"]'
    );
    const mobileLinks = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('#event-mobile-navigation a')
    );
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(openButton?.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(closeButton);
    expect(dialog?.textContent).toContain('All events');
    expect(dialog?.textContent).toContain('Demo Conference');

    const lastLink = mobileLinks.at(-1);
    lastLink?.focus();
    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(document.activeElement).toBe(closeButton);

    act(() => {
      dialog?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true })
      );
    });
    expect(document.activeElement).toBe(lastLink);

    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(openButton?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(openButton);

    const collapseButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Collapse navigation"]'
    );
    expect(collapseButton?.getAttribute('aria-expanded')).toBe('true');
    act(() => {
      collapseButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const expandButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Expand navigation"]'
    );
    expect(expandButton?.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('#event-desktop-navigation a span')?.className).toBe('sr-only');
    expect(container.querySelector('#event-desktop-navigation a[aria-current="page"]')).not.toBeNull();
    expect(
      container.querySelector<HTMLAnchorElement>(
        'a[href="/organizer/events/demo/integrations"]'
      )?.textContent
    ).toContain('Integrations');
  });

  it('labels the event workspace and links back to the sitewide events list', async () => {
    await act(async () => {
      root.render(
        createElement(
          EventWorkspaceShell,
          {
            eventName: 'All Things AI',
            eventSlug: 'all-things-ai',
          } as ComponentProps<typeof EventWorkspaceShell>,
          createElement('p', null, 'Event content')
        )
      );
    });

    const backLinks = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('a[href="/organizer/events"]')
    );
    expect(backLinks.length).toBeGreaterThan(0);
    expect(container.textContent).toContain('All Things AI');
    expect(container.textContent).toContain('Event workspace');
  });

  it('hides all organizer nav (including CFP) for mode:member EventMembers', async () => {
    replaceMock.mockReset();
    await act(async () => {
      root.render(
        createElement(
          EventWorkspaceShell,
          {
            eventName: 'Member Event',
            eventSlug: 'member-event',
            workspaceMode: 'member',
            eventMemberRole: 'REVIEWER',
            reviewerOnly: true,
          } as ComponentProps<typeof EventWorkspaceShell>,
          createElement('p', null, 'Event content')
        )
      );
    });

    const desktopLinks = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('#event-desktop-navigation a')
    );
    expect(desktopLinks).toHaveLength(0);
    expect(
      container.querySelector('a[href="/organizer/events/member-event/cfp"]')
    ).toBeNull();
    // Client fallback: pure REVIEWER off non-CFP path → /reviewer
    expect(replaceMock).toHaveBeenCalledWith('/reviewer');
  });

  it('keeps organizer nav for admin workspace mode', async () => {
    await act(async () => {
      root.render(
        createElement(
          EventWorkspaceShell,
          {
            eventName: 'Admin Event',
            eventSlug: 'admin-event',
            workspaceMode: 'admin',
          } as ComponentProps<typeof EventWorkspaceShell>,
          createElement('p', null, 'Event content')
        )
      );
    });

    const desktopLinks = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('#event-desktop-navigation a')
    );
    expect(desktopLinks.length).toBeGreaterThan(0);
    expect(
      container.querySelector('a[href="/organizer/events/admin-event/cfp"]')
    ).not.toBeNull();
  });
});
