/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  getFocusWrapTarget,
  NavContent,
  type NavItem,
} from '../../src/app/(admin)/organizer/events/[slug]/layout';

function TestIcon(props: { className?: string; 'aria-hidden'?: boolean }) {
  return createElement('svg', props);
}

describe('event navigation', () => {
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
});
