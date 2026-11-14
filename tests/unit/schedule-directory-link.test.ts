/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement, type ReactNode } from 'react';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installClerkConfiguredEnv,
  resetMockUseUser,
  setMockUseUser,
} from '../helpers/clerk-use-user';
import { render, screen } from '../helpers/component-render';

vi.mock('@clerk/nextjs', async () => {
  const { createClerkNextjsMock } = await import('../helpers/clerk-use-user');
  return createClerkNextjsMock();
});

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    ...rest
  }: {
    children: ReactNode;
    href: string;
    [key: string]: unknown;
  }) => createElement('a', { href, ...rest }, children),
}));

const restoreClerkEnv = installClerkConfiguredEnv();
const { default: ScheduleClient } = await import(
  '../../src/app/(public)/events/[eventSlug]/schedule/schedule-client'
);

afterAll(() => {
  restoreClerkEnv();
});

describe('schedule directory browse link', () => {
  beforeEach(() => {
    resetMockUseUser();
  });

  it('hides the directory link for signed-out visitors when the flag is on', () => {
    setMockUseUser({ isLoaded: true, isSignedIn: false });
    render(
      createElement(ScheduleClient, {
        eventSlug: 'nebula-summit',
        timezone: 'UTC',
        tracks: [],
        sessions: [],
        directoryEnabled: true,
      })
    );
    expect(
      screen.queryByRole('link', { name: 'Browse attendee directory' })
    ).toBeNull();
  });

  it('renders the directory link for signed-in visitors when the flag is on', () => {
    setMockUseUser({ isLoaded: true, isSignedIn: true, user: { id: 'user_1' } });
    render(
      createElement(ScheduleClient, {
        eventSlug: 'nebula-summit',
        timezone: 'UTC',
        tracks: [],
        sessions: [],
        directoryEnabled: true,
      })
    );
    const link = screen.getByRole('link', { name: 'Browse attendee directory' });
    expect(link.getAttribute('href')).toBe('/events/nebula-summit/directory');
  });

  it('does not render the link while Clerk auth state is still loading', () => {
    setMockUseUser({ isLoaded: false, isSignedIn: true, user: { id: 'user_1' } });
    render(
      createElement(ScheduleClient, {
        eventSlug: 'nebula-summit',
        timezone: 'UTC',
        tracks: [],
        sessions: [],
        directoryEnabled: true,
      })
    );
    expect(
      screen.queryByRole('link', { name: 'Browse attendee directory' })
    ).toBeNull();
  });
});
