/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: ReactNode;
    className?: string;
  }) => createElement('a', { href, className }, children),
}));

vi.mock('@/components/space-background', () => ({
  SpaceBackground: () => null,
}));

vi.mock('@/components/social-icon', () => ({
  SocialIcon: () => null,
}));

import { EventPublicFooter } from '@/components/event-public-footer';

function renderFooter(
  props: Partial<Parameters<typeof EventPublicFooter>[0]> = {}
): HTMLDivElement {
  const markup = renderToStaticMarkup(
    createElement(EventPublicFooter, {
      eventSlug: 'demo',
      eventName: 'Demo Event',
      ...props,
    })
  );
  const container = document.createElement('div');
  container.innerHTML = markup;
  return container;
}

describe('EventPublicFooter override rendering (#1232)', () => {
  it('falls back to hardcoded flat links when override is null', () => {
    const container = renderFooter({ footerNav: null });
    expect(
      container.querySelector('[data-testid="event-footer-default-links"]')
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="event-footer-columns"]')
    ).toBeNull();
    expect(container.textContent).toContain('Overview');
    expect(container.textContent).toContain('Schedule');
    expect(container.textContent).toContain('Speakers');
    expect(container.textContent).toContain('Sponsors');
    expect(container.textContent).toContain('Policies');
    // Branding / legal bar stay present.
    expect(container.textContent).toContain('Demo Event');
    expect(container.textContent).toContain('Powered by ConferenceOS');
  });

  it('renders DB-driven columns when override is present', () => {
    const container = renderFooter({
      footerNav: [
        {
          label: 'Conference',
          children: [
            { href: '/events/demo', label: 'Overview' },
            { href: '/events/demo/schedule', label: 'Agenda' },
          ],
        },
        {
          label: 'Connect',
          children: [{ href: '/events/demo/policies', label: 'Policies' }],
        },
      ],
    });
    expect(
      container.querySelector('[data-testid="event-footer-columns"]')
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid="event-footer-default-links"]')
    ).toBeNull();
    expect(container.textContent).toContain('Conference');
    expect(container.textContent).toContain('Connect');
    expect(container.textContent).toContain('Agenda');
    expect(container.textContent).toContain('Policies');
    // Hardcoded flat list labels that were replaced must not appear as defaults.
    expect(container.textContent).not.toContain('Speakers');
    expect(container.textContent).toContain('Powered by ConferenceOS');
  });

  it('renders nothing in the link area when override is an empty array', () => {
    const container = renderFooter({ footerNav: [] });
    expect(
      container.querySelector('[data-testid="event-footer-default-links"]')
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="event-footer-columns"]')
    ).toBeNull();
    expect(container.textContent).toContain('Powered by ConferenceOS');
  });
});
