/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
import { getKeyboardFocusableElements } from '../../src/lib/keyboard-focus';

const replaceMock = vi.fn();

vi.mock('next/navigation', () => ({
  useParams: () => ({ slug: 'demo' }),
  usePathname: () => '/organizer/events/demo',
  useRouter: () => ({ replace: replaceMock, push: vi.fn(), prefetch: vi.fn() }),
}));

function TestIcon(props: { className?: string; 'aria-hidden'?: boolean }) {
  return createElement('svg', props);
}

function renderedKeyboardControls(root: ParentNode): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')
  ).filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(':disabled, input[type="hidden"]') &&
      !element.closest('[hidden], [inert], [aria-hidden="true"]')
  );
}

function addNonFocusableTrapCandidates(dialog: HTMLElement) {
  const makeCandidate = (
    ancestorAttribute: 'hidden' | 'inert' | 'aria-hidden' | null,
    ownAttributes: Record<string, string> = {}
  ) => {
    const wrapper = document.createElement('div');
    if (ancestorAttribute === 'aria-hidden') wrapper.setAttribute(ancestorAttribute, 'true');
    else if (ancestorAttribute) wrapper.setAttribute(ancestorAttribute, '');

    const candidate = document.createElement('button');
    candidate.type = 'button';
    candidate.dataset.trapDecoy = ancestorAttribute ?? 'own';
    for (const [name, value] of Object.entries(ownAttributes)) {
      candidate.setAttribute(name, value);
    }
    wrapper.appendChild(candidate);
    return wrapper;
  };

  dialog.prepend(makeCandidate(null, { hidden: '' }));
  dialog.prepend(makeCandidate('hidden'));
  dialog.append(makeCandidate('inert'));
  dialog.append(makeCandidate('aria-hidden'));
  dialog.append(makeCandidate(null, { tabindex: '-1' }));
}

describe('event navigation', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.localStorage.clear();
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
    window.localStorage.clear();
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

  it('retains rendered native controls in keyboard order', () => {
    const fixture = document.createElement('div');
    fixture.innerHTML = `
      <a id="link" href="/example">Example</a>
      <button id="button" type="button">Button</button>
      <input id="input">
      <select id="select"><option>One</option></select>
      <textarea id="textarea"></textarea>
      <button id="disabled" type="button" disabled>Disabled</button>
      <input id="hidden-input" type="hidden" tabindex="0">
      <button id="negative" type="button" tabindex="-1">Negative</button>
      <div hidden><button id="hidden-ancestor" type="button">Hidden</button></div>
      <div inert><button id="inert-ancestor" type="button">Inert</button></div>
      <div aria-hidden="true"><button id="aria-hidden-ancestor" type="button">ARIA hidden</button></div>
    `;

    expect(getKeyboardFocusableElements(fixture).map((element) => element.id)).toEqual([
      'link',
      'button',
      'input',
      'select',
      'textarea',
    ]);
  });

  it.each([
    ['closed', false],
    ['open', true],
  ] as const)(
    'wraps mobile drawer focus across rendered controls when groups are %s',
    async (_state, openGroups) => {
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
      act(() => {
        openButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });

      const dialog = container.querySelector<HTMLElement>('#event-mobile-navigation-dialog');
      expect(dialog).not.toBeNull();
      const groupToggles = Array.from(
        dialog!.querySelectorAll<HTMLButtonElement>('#event-mobile-navigation button[aria-expanded]')
      );
      expect(groupToggles.length).toBeGreaterThan(0);
      expect(groupToggles.every((toggle) => toggle.getAttribute('aria-expanded') === 'false')).toBe(
        true
      );

      if (openGroups) {
        act(() => {
          for (const toggle of groupToggles) {
            toggle.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          }
        });
        expect(groupToggles.every((toggle) => toggle.getAttribute('aria-expanded') === 'true')).toBe(
          true
        );
      }

      addNonFocusableTrapCandidates(dialog!);
      const expectedControls = renderedKeyboardControls(dialog!);
      const first = expectedControls.at(0);
      const last = expectedControls.at(-1);
      expect(first).toBeDefined();
      expect(last).toBeDefined();
      expect(dialog!.querySelectorAll('[data-trap-decoy]')).toHaveLength(5);
      expect(expectedControls.some((element) => element.dataset.trapDecoy)).toBe(false);

      last?.focus();
      act(() => {
        dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      });
      expect(document.activeElement).toBe(first);

      first?.focus();
      act(() => {
        dialog?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true })
        );
      });
      expect(document.activeElement).toBe(last);
    }
  );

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
    const mobileGroupToggles = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '#event-mobile-navigation button[aria-expanded="false"]'
      )
    );
    act(() => {
      for (const toggle of mobileGroupToggles) {
        toggle.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      }
    });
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
    // #730 — Integrations lives under Site Admin, not event Operations nav.
    expect(
      container.querySelector<HTMLAnchorElement>(
        'a[href="/organizer/events/demo/integrations"]'
      )
    ).toBeNull();
    expect(container.textContent).not.toContain('Integrations');
  });

  it('labels the event workspace and links back to the sitewide events list', async () => {
    await act(async () => {
      root.render(
        createElement(
          EventWorkspaceShell,
          {
            eventName: 'Example Conf',
            eventSlug: 'example-conf',
          } as ComponentProps<typeof EventWorkspaceShell>,
          createElement('p', null, 'Event content')
        )
      );
    });

    const backLinks = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('a[href="/organizer/events"]')
    );
    expect(backLinks.length).toBeGreaterThan(0);
    expect(container.textContent).toContain('Example Conf');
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

  it('shows EventMember admins only event-scoped pages and no sitewide events link (#233)', async () => {
    await act(async () => {
      root.render(
        createElement(
          EventWorkspaceShell,
          {
            eventName: 'Member Event',
            eventSlug: 'member-event',
            workspaceMode: 'member',
            eventMemberRole: 'ADMIN',
          } as ComponentProps<typeof EventWorkspaceShell>,
          createElement('p', null, 'Event content')
        )
      );
    });

    const desktopHrefs = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('#event-desktop-navigation a')
    ).map((link) => link.getAttribute('href'));
    expect(desktopHrefs).toEqual([
      '/organizer/events/member-event/speaker-cards',
      '/organizer/events/member-event/community-applications',
      '/organizer/events/member-event/projects',
    ]);
    expect(container.querySelector('a[href="/organizer/events"]')).toBeNull();
    expect(container.textContent).toContain('Event admin');
    expect(container.textContent).not.toContain('All events');
    expect(container.textContent).not.toContain('Tickets');
    expect(container.textContent).not.toContain('Revenue');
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

describe('event navigation collapsible groups (#655)', () => {
  const GROUP_STATE_KEY = 'cos.organizer.navGroups';

  let container: HTMLDivElement;
  let root: Root;
  let storage: Record<string, string>;

  const sampleItems: NavItem[] = [
    {
      name: 'Overview',
      href: '/organizer/events/demo',
      icon: TestIcon,
      isActive: false,
    },
    {
      name: 'Schedule',
      href: '/organizer/events/demo/schedule',
      icon: TestIcon,
      isActive: true,
      group: 'program',
    },
    {
      name: 'CFP',
      href: '/organizer/events/demo/cfp',
      icon: TestIcon,
      isActive: false,
      group: 'program',
    },
    {
      name: 'Tickets',
      href: '/organizer/events/demo/tickets',
      icon: TestIcon,
      isActive: false,
      group: 'audience',
    },
    {
      name: 'Budget',
      href: '/organizer/events/demo/expenses',
      icon: TestIcon,
      isActive: false,
      group: 'money',
    },
    {
      // No group — must still render above sections (un-migrated feature guard).
      name: 'Orphan Tab',
      href: '/organizer/events/demo/orphan',
      icon: TestIcon,
      isActive: false,
    },
  ];

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    storage = {};
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage[key] ?? null,
      setItem: (key: string, value: string) => {
        storage[key] = value;
      },
      removeItem: (key: string) => {
        delete storage[key];
      },
      clear: () => {
        storage = {};
      },
    });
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

  function renderNav(items: NavItem[] = sampleItems, collapsed = false) {
    act(() => {
      root.render(
        createElement(NavContent, {
          id: 'event-desktop-navigation',
          ariaLabel: 'Event pages',
          items,
          collapsed,
          onItemClick: () => {},
        })
      );
    });
  }

  it('pins ungrouped tabs above collapsible sections and marks the active page', () => {
    renderNav();

    const nav = container.querySelector('#event-desktop-navigation');
    expect(nav).not.toBeNull();

    const topLevelLinks = Array.from(
      nav!.querySelectorAll<HTMLAnchorElement>(':scope > a')
    );
    expect(topLevelLinks.map((a) => a.textContent)).toEqual([
      'Overview',
      'Orphan Tab',
    ]);

    const active = container.querySelector('a[aria-current="page"]');
    expect(active?.textContent).toContain('Schedule');
  });

  it('renders real group toggle buttons with aria-expanded and aria-controls', () => {
    renderNav();

    const programToggle = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')
    ).find((b) => b.textContent?.includes('Program'));
    expect(programToggle).toBeDefined();
    expect(programToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(programToggle?.type).toBe('button');

    const panelId = programToggle?.getAttribute('aria-controls');
    expect(panelId).toBe('event-desktop-navigation-group-program');
    const panel = container.querySelector(`#${panelId}`);
    expect(panel).not.toBeNull();
    expect(panel?.hasAttribute('hidden')).toBe(false);
    expect(panel?.textContent).toContain('Schedule');
    expect(panel?.textContent).toContain('CFP');

    // Groups without the active tab default closed when unset in storage.
    const audienceToggle = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')
    ).find((b) => b.textContent?.includes('Audience'));
    expect(audienceToggle?.getAttribute('aria-expanded')).toBe('false');
    const audiencePanel = container.querySelector(
      `#${audienceToggle?.getAttribute('aria-controls')}`
    );
    expect(audiencePanel?.hasAttribute('hidden')).toBe(true);
  });

  it('toggles a group open/closed and persists the choice to localStorage', () => {
    renderNav();

    const audienceToggle = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')
    ).find((b) => b.textContent?.includes('Audience'));
    expect(audienceToggle?.getAttribute('aria-expanded')).toBe('false');

    act(() => {
      audienceToggle?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(audienceToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(JSON.parse(storage[GROUP_STATE_KEY] ?? '{}')).toMatchObject({
      audience: true,
    });

    act(() => {
      audienceToggle?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(audienceToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(JSON.parse(storage[GROUP_STATE_KEY] ?? '{}')).toMatchObject({
      audience: false,
    });
  });

  it('restores expanded/collapsed group state from localStorage on mount', () => {
    storage[GROUP_STATE_KEY] = JSON.stringify({ program: false, audience: true });
    renderNav();

    const programToggle = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')
    ).find((b) => b.textContent?.includes('Program'));
    const audienceToggle = Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')
    ).find((b) => b.textContent?.includes('Audience'));

    // Explicit stored false wins over the active-group default.
    expect(programToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(audienceToggle?.getAttribute('aria-expanded')).toBe('true');
  });

  it('renders a flat link list when the icon rail is collapsed', () => {
    renderNav(sampleItems, true);

    expect(container.querySelector('button[aria-expanded]')).toBeNull();
    const links = Array.from(
      container.querySelectorAll<HTMLAnchorElement>('#event-desktop-navigation a')
    );
    expect(links.map((a) => a.textContent)).toEqual([
      'Overview',
      'Schedule',
      'CFP',
      'Tickets',
      'Budget',
      'Orphan Tab',
    ]);
    expect(
      container.querySelector('a[aria-current="page"] span')?.className
    ).toBe('sr-only');
  });
});
