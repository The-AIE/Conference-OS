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

const previewBroadcastAudience = vi.fn();
const searchMessagingAttendees = vi.fn();

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/messaging/actions',
  () => ({
    sendBroadcast: vi.fn(),
    sendTestBroadcast: vi.fn(),
    previewBroadcastAudience: (...args: unknown[]) =>
      previewBroadcastAudience(...args),
    searchMessagingAttendees: (...args: unknown[]) =>
      searchMessagingAttendees(...args),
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
      activeCount: 2,
    },
    {
      id: 'tt-vip',
      name: 'VIP',
      isVendor: false,
      isVirtual: false,
      roleKind: 'ATTENDEE',
      activeCount: 1,
    },
    {
      id: 'tt-vol',
      name: 'Volunteer',
      isVendor: false,
      isVirtual: false,
      roleKind: 'VOLUNTEER',
      activeCount: 0,
    },
    {
      id: 'tt-vendor',
      name: 'Exhibitor',
      isVendor: true,
      isVirtual: false,
      roleKind: 'VENDOR',
      activeCount: 0,
    },
  ],
  sponsorTiers: [
    { id: 'tier-gold', name: 'Gold', contactCount: 2 },
    { id: 'tier-silver', name: 'Silver', contactCount: 1 },
  ],
  groupCounts: {
    attendees: 3,
    sponsors: 3,
    volunteers: 0,
  },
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

/**
 * Simulate server-side preview counts for the a11y suite (#450).
 * Ticket filters map to fixed totals so the live region still updates.
 */
function mockPreviewFromAudience(audience: {
  ticketTypeIds?: string[];
  statuses?: string[];
  groups?: string[];
}) {
  const groups = audience.groups ?? ['attendees'];
  if (!groups.includes('attendees')) {
    return { success: true as const, total: 0, smsEligible: 0 };
  }
  const ticketTypeIds = audience.ticketTypeIds ?? [];
  const statuses = audience.statuses ?? [];
  // Mirror the old client fixture: 3 attendees (2 GA, 1 VIP), statuses mixed.
  // GA: Ada (CONFIRMED), Alan (PENDING). VIP: Grace (CONFIRMED).
  type Row = { ticketTypeId: string; status: string; sms: boolean };
  const rows: Row[] = [
    { ticketTypeId: 'tt-ga', status: 'CONFIRMED', sms: true },
    { ticketTypeId: 'tt-vip', status: 'CONFIRMED', sms: false },
    { ticketTypeId: 'tt-ga', status: 'PENDING', sms: true },
  ];
  const matched = rows.filter((r) => {
    if (ticketTypeIds.length && !ticketTypeIds.includes(r.ticketTypeId)) {
      return false;
    }
    if (statuses.length && !statuses.includes(r.status)) return false;
    return true;
  });
  return {
    success: true as const,
    total: matched.length,
    smsEligible: matched.filter((r) => r.sms).length,
  };
}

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

    previewBroadcastAudience.mockImplementation(
      async (input: { audience: Parameters<typeof mockPreviewFromAudience>[0] }) =>
        mockPreviewFromAudience(input.audience ?? {})
    );
    searchMessagingAttendees.mockResolvedValue({
      success: true,
      rows: [],
      hasMore: false,
      nextCursor: null,
      pageSize: 50,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  async function renderClient() {
    await act(async () => {
      root.render(createElement(MessagingClient, baseProps));
    });
    // Flush the debounced preview effect (150ms).
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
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
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    // #178: recipient groups are exposed with pressed state.
    const groups = container.querySelector(
      '[role="group"][aria-labelledby="broadcast-groups-label"]'
    );
    expect(groups).not.toBeNull();
    const attendeesGroup = Array.from(
      groups!.querySelectorAll<HTMLButtonElement>('button')
    ).find((button) =>
      /Attendees/.test(button.textContent?.replace(/\s+/g, ' ') ?? '')
    );
    expect(attendeesGroup).not.toBeUndefined();
    expect(attendeesGroup?.getAttribute('aria-pressed')).toBe('true');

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
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    expect(live?.textContent).toMatch(/1\s*recipients/);

    const confirmed = buttonByText(container, 'Confirmed');
    await act(async () => {
      confirmed?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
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
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    // GA + VIP + CONFIRMED → Ada + Grace
    expect(live?.textContent).toMatch(/2\s*recipients/);
  });
});
