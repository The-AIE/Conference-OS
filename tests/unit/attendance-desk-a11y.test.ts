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

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/attendance/actions',
  () => ({
    correctEvidenceAction: vi.fn(),
    loadSessionRosterAction: vi.fn(),
    recordSessionScanAction: vi.fn(),
    resolveExceptionAction: vi.fn(),
    runDetectorsAction: vi.fn(),
    searchRegistrationsAction: vi.fn(),
    syncVirtualEvidenceAction: vi.fn(),
  })
);

import { AttendanceDeskClient } from '../../src/app/(admin)/organizer/events/[slug]/attendance/attendance-client';

const baseProps = {
  event: {
    id: 'evt-1',
    slug: 'ata-2026',
    name: 'All Things AI 2026',
    timezone: 'America/New_York',
  },
  exceptions: [
    {
      id: 'ex-1',
      kind: 'SCAN_AND_LEAVE',
      status: 'OPEN' as const,
      sessionId: 'sess-1',
      sessionTitle: 'Opening keynote',
      registrationId: 'reg-1',
      attendeeName: 'Ada Lovelace',
      attendeeEmail: 'ada@example.com',
      eventCheckInAt: null,
      detail: { message: 'Exit within 5 minutes of entry' },
      resolutionNote: null,
      resolvedByClerkId: null,
      resolvedAt: null,
      createdAt: '2026-08-08T12:00:00.000Z',
    },
  ],
  sessions: [
    {
      id: 'sess-1',
      title: 'Opening keynote',
      startTime: '2026-08-08T14:00:00.000Z',
      endTime: '2026-08-08T15:00:00.000Z',
      isPublished: true,
    },
  ],
  openCount: 1,
  initialStatusFilter: 'OPEN' as const,
  initialSessionId: 'sess-1',
};

describe('Attendance desk accessible names and plain labels (#1214)', () => {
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
    vi.clearAllMocks();
  });

  async function renderClient(
    props: Partial<Parameters<typeof AttendanceDeskClient>[0]> = {}
  ) {
    await act(async () => {
      root.render(
        createElement(AttendanceDeskClient, { ...baseProps, ...props })
      );
    });
  }

  it('associates labels with session, attendance type, and find-attendee controls', async () => {
    await renderClient();

    const session = container.querySelector<HTMLSelectElement>(
      '#attendance-session'
    );
    const attendanceType = container.querySelector<HTMLSelectElement>(
      '#attendance-type'
    );
    const findAttendee = container.querySelector<HTMLInputElement>(
      '#attendance-find-attendee'
    );
    const correctType = container.querySelector<HTMLSelectElement>(
      '#attendance-correct-type'
    );

    expect(session).not.toBeNull();
    expect(attendanceType).not.toBeNull();
    expect(findAttendee).not.toBeNull();
    expect(correctType).not.toBeNull();

    const sessionLabel = container.querySelector(
      'label[for="attendance-session"]'
    );
    const typeLabel = container.querySelector('label[for="attendance-type"]');
    const findLabel = container.querySelector(
      'label[for="attendance-find-attendee"]'
    );
    const correctTypeLabel = container.querySelector(
      'label[for="attendance-correct-type"]'
    );

    expect(sessionLabel?.textContent).toMatch(/Session/);
    expect(typeLabel?.textContent).toMatch(/Attendance type/);
    expect(findLabel?.textContent).toMatch(/Find attendee/);
    expect(correctTypeLabel?.textContent).toMatch(/New attendance type/);

    // Accessible name via associated label text.
    expect(session?.labels?.[0]?.textContent).toMatch(/Session/);
    expect(attendanceType?.labels?.[0]?.textContent).toMatch(/Attendance type/);
    expect(findAttendee?.labels?.[0]?.textContent).toMatch(/Find attendee/);
  });

  it('renders plain-language attendance type options (not raw enum tokens)', async () => {
    await renderClient();

    const typeSelect = container.querySelector<HTMLSelectElement>(
      '#attendance-type'
    );
    expect(typeSelect).not.toBeNull();
    const labels = Array.from(typeSelect!.options).map((o) => o.textContent);
    const values = Array.from(typeSelect!.options).map((o) => o.value);

    expect(values).toEqual([
      'ENTRY_SCAN',
      'EXIT_SCAN',
      'CHECKPOINT',
      'MANUAL',
    ]);
    expect(labels).toContain('Arrived (scan badge)');
    expect(labels).toContain('Left (scan badge)');
    expect(labels).toContain('Mid-session check');
    expect(labels).toContain(
      'Manual entry (lost badge, device issue, etc.)'
    );
    // Raw enum tokens must not be the visible option text.
    for (const raw of values) {
      expect(labels).not.toContain(raw);
    }
  });

  it('renders renamed headings and primary actions', async () => {
    await renderClient();
    const text = container.textContent ?? '';

    expect(text).toContain('Session attendance');
    expect(text).toContain('Record attendance');
    expect(text).toContain('Problems to review');
    expect(text).toContain('Fix a record');
    expect(text).toContain('Who attended');
    expect(text).toContain('Sync online attendance');
    expect(text).toContain('Check for problems');
    expect(text).toContain('Save attendance');
    expect(text).toContain('Save correction');
    expect(text).toContain('Show list');

    // Jargon that should no longer appear as user-facing copy.
    expect(text).not.toContain('Evidence kind');
    expect(text).not.toContain('Exception queue');
    expect(text).not.toContain('Re-run detectors');
    expect(text).not.toContain('Sync virtual evidence');
    expect(text).not.toContain('Supersede evidence id');
    expect(text).not.toContain('Record evidence');
    expect(text).not.toContain('ENTRY_SCAN');
  });

  it('shows plain exception kind and status labels, not raw enum tokens', async () => {
    await renderClient();
    const text = container.textContent ?? '';

    expect(text).toContain('Left right after scanning in');
    expect(text).toContain('Open');
    expect(text).not.toMatch(/\bSCAN_AND_LEAVE\b/);
    expect(text).not.toMatch(/\bOPEN\b/);
  });

  it('exposes status filter chips with accessible pressed state', async () => {
    await renderClient();

    const group = container.querySelector(
      '[role="group"][aria-label="Filter by status"]'
    );
    expect(group).not.toBeNull();

    const open = Array.from(group!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Open'
    );
    const all = Array.from(group!.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'All'
    );

    expect(open?.getAttribute('aria-pressed')).toBe('true');
    expect(all?.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      all?.click();
    });
    expect(open?.getAttribute('aria-pressed')).toBe('false');
    expect(all?.getAttribute('aria-pressed')).toBe('true');
  });

  it('uses explicit dark text classes on selects so shell text-gray-100 cannot wash out', async () => {
    await renderClient();
    const session = container.querySelector('#attendance-session');
    expect(session?.className).toMatch(/text-gray-900/);
    expect(session?.className).toMatch(/border-gray-600/);
    expect(session?.className).toMatch(/bg-white/);
    expect(session?.className).toMatch(/focus-visible:ring-blue-600/);
  });
});
