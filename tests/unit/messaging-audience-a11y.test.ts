/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/messaging/actions',
  () => ({
    sendBroadcast: vi.fn(),
    sendTestBroadcast: vi.fn(),
  })
);

vi.mock('@/components/messaging/rich-text-editor', () => ({
  default: function MockRichTextEditor() {
    return createElement('div', { 'data-testid': 'mock-rich-text-editor' });
  },
}));

import MessagingClient from '../../src/app/(admin)/organizer/events/[slug]/messaging/messaging-client';

const baseProps = {
  event: { id: 'evt-1', name: 'All Things AI 2026', slug: 'ata-2026' },
  ticketTypes: [
    {
      id: 'tt-ga',
      name: 'General Admission',
      isVendor: false,
      isVirtual: false,
      roleKind: 'ATTENDEE',
    },
    {
      id: 'tt-vip',
      name: 'VIP',
      isVendor: false,
      isVirtual: false,
      roleKind: 'ATTENDEE',
    },
    {
      id: 'tt-vol',
      name: 'Volunteer',
      isVendor: false,
      isVirtual: false,
      roleKind: 'VOLUNTEER',
    },
    {
      id: 'tt-vendor',
      name: 'Exhibitor',
      isVendor: true,
      isVirtual: false,
      roleKind: 'VENDOR',
    },
  ],
  attendees: [
    {
      id: 'a1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      smsEligible: true,
      status: 'CONFIRMED',
      checkedIn: false,
      ticketTypeId: 'tt-ga',
    },
    {
      id: 'a2',
      name: 'Grace Hopper',
      email: 'grace@example.com',
      smsEligible: false,
      status: 'CONFIRMED',
      checkedIn: true,
      ticketTypeId: 'tt-vip',
    },
    {
      id: 'a3',
      name: 'Alan Turing',
      email: 'alan@example.com',
      smsEligible: true,
      status: 'PENDING',
      checkedIn: false,
      ticketTypeId: 'tt-ga',
    },
  ],
  savedSegments: [
    {
      id: 'seg-vip',
      name: 'VIP confirmed',
      recipientCount: 2,
      smsEligibleCount: 1,
      compileError: null,
    },
  ],
  broadcasts: [],
  emailEnabled: true,
  smsEnabled: true,
};

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement | null {
  return (
    Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent?.replace(/\s+/g, ' ').trim() === text
    ) ?? null
  );
}

describe('broadcast audience selection accessibility', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderClient() {
    await act(async () => {
      root.render(createElement(MessagingClient, baseProps));
    });
  }

  it('exposes selected state on channel, mode, status, and check-in controls', async () => {
    await renderClient();

    const channelGroup = container.querySelector(
      '[role="radiogroup"][aria-labelledby="broadcast-channel-heading"]'
    );
    expect(channelGroup).not.toBeNull();

    const email = buttonByText(container, 'Email');
    const text = buttonByText(container, 'Text');
    expect(email?.getAttribute('role')).toBe('radio');
    expect(email?.getAttribute('aria-checked')).toBe('true');
    expect(text?.getAttribute('aria-checked')).toBe('false');

    await act(async () => {
      text?.click();
    });
    expect(email?.getAttribute('aria-checked')).toBe('false');
    expect(text?.getAttribute('aria-checked')).toBe('true');

    const modeGroup = container.querySelector(
      '[role="radiogroup"][aria-label="Audience mode"]'
    );
    expect(modeGroup).not.toBeNull();
    const byClass = buttonByText(container, 'By class');
    const individuals = buttonByText(container, 'Individuals');
    expect(byClass?.getAttribute('role')).toBe('radio');
    expect(byClass?.getAttribute('aria-checked')).toBe('true');
    expect(individuals?.getAttribute('aria-checked')).toBe('false');

    await act(async () => {
      individuals?.click();
    });
    expect(byClass?.getAttribute('aria-checked')).toBe('false');
    expect(individuals?.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      byClass?.click();
    });

    const statusGroup = container.querySelector(
      '[role="group"][aria-labelledby="broadcast-status-label"]'
    );
    expect(statusGroup).not.toBeNull();
    const confirmed = buttonByText(container, 'Confirmed');
    expect(confirmed?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      confirmed?.click();
    });
    expect(confirmed?.getAttribute('aria-pressed')).toBe('true');

    const checkInGroup = container.querySelector<HTMLElement>(
      '[role="radiogroup"][aria-labelledby="broadcast-checkin-label"]'
    );
    expect(checkInGroup).not.toBeNull();
    const everyone = buttonByText(checkInGroup!, 'Everyone');
    const checkedInFilter = buttonByText(checkInGroup!, 'Checked in');
    expect(everyone?.getAttribute('role')).toBe('radio');
    expect(everyone?.getAttribute('aria-checked')).toBe('true');
    expect(checkedInFilter?.getAttribute('aria-checked')).toBe('false');

    await act(async () => {
      checkedInFilter?.click();
    });
    expect(everyone?.getAttribute('aria-checked')).toBe('false');
    expect(checkedInFilter?.getAttribute('aria-checked')).toBe('true');
  });

  it('announces the matching audience count in an aria-live region', async () => {
    await renderClient();

    const live = container.querySelector<HTMLElement>(
      '[data-testid="broadcast-audience-live"]'
    );
    expect(live).not.toBeNull();
    expect(live?.getAttribute('aria-live')).toBe('polite');
    expect(live?.getAttribute('aria-atomic')).toBe('true');
    expect(live?.textContent).toMatch(/3\s*recipients/);

    const vipCheckbox = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    ).find((input) => input.closest('label')?.textContent?.includes('VIP'));
    expect(vipCheckbox).not.toBeUndefined();

    await act(async () => {
      vipCheckbox?.click();
    });

    expect(live?.textContent).toMatch(/1\s*recipients/);

    const confirmed = buttonByText(container, 'Confirmed');
    await act(async () => {
      confirmed?.click();
    });
    // VIP + CONFIRMED → still Grace only
    expect(live?.textContent).toMatch(/1\s*recipients/);

    const gaCheckbox = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    ).find((input) =>
      input.closest('label')?.textContent?.includes('General Admission')
    );
    await act(async () => {
      gaCheckbox?.click();
    });
    // GA + VIP + CONFIRMED → Ada + Grace
    expect(live?.textContent).toMatch(/2\s*recipients/);
  });
});
