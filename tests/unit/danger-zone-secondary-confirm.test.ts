/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1751 — Permanently Delete Event must open a second, distinct
 * confirmation dialog before deleteEvent() runs. Canceling that dialog
 * keeps the already-typed event name (the retype step stays satisfied).
 */

import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Event } from '@prisma/client';
import { render, screen, within } from '../helpers/component-render';
import { toast } from 'sonner';
import { DELETE_REFUSAL } from '@/app/(admin)/organizer/events/[slug]/settings/settings-adapters';
import { SETTINGS_UNCERTAIN } from '@/app/(admin)/organizer/events/[slug]/settings/action-result';

const deleteEvent = vi.hoisted(() =>
  vi.fn(
    async (): Promise<
      { ok: true } | { ok: false; code: 'volunteer_records'; message: string }
    > => ({ ok: true }),
  ),
);
const push = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh: vi.fn() }),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('@/lib/client-errors', () => ({
  captureClientError: vi.fn(),
}));

vi.mock('@/app/(admin)/organizer/events/[slug]/settings/actions', () => ({
  deleteEvent,
}));

const { default: DangerZoneSection } = await import(
  '@/app/(admin)/organizer/events/[slug]/settings/sections/danger-zone'
);

const EVENT_NAME = 'Orbital Summit 2026';

function eventFixture(): Event {
  return { id: 'evt_orbital', name: EVENT_NAME } as Event;
}

function expandRetypePanel() {
  fireEvent.click(screen.getByRole('button', { name: 'Delete Event' }));
}

function typeEventName() {
  fireEvent.change(screen.getByPlaceholderText(/Type the event name/), {
    target: { value: EVENT_NAME },
  });
}

async function openSecondaryDialog() {
  expandRetypePanel();
  typeEventName();
  fireEvent.click(
    screen.getByRole('button', { name: 'Permanently Delete Event' })
  );
  await waitFor(() => {
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
}

describe('DangerZoneSection secondary delete confirmation (#1751)', () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    vi.stubGlobal('location', { pathname: '/organizer/events/conference/settings', assign: vi.fn() });
    deleteEvent.mockReset();
    deleteEvent.mockResolvedValue({ ok: true });
    push.mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  it('opens a dialog after a valid retype and does not call deleteEvent', async () => {
    render(createElement(DangerZoneSection, { event: eventFixture() }));
    await openSecondaryDialog();

    expect(
      screen.getByRole('dialog', {
        name: 'Last chance — this delete is irreversible',
      })
    ).toBeTruthy();
    expect(
      screen.getByText(/no undo, no trash, and no recovery/i)
    ).toBeTruthy();
    expect(deleteEvent).not.toHaveBeenCalled();
  });

  it('calls deleteEvent exactly once when the dialog is confirmed', async () => {
    render(createElement(DangerZoneSection, { event: eventFixture() }));
    await openSecondaryDialog();

    fireEvent.click(
      screen.getByRole('button', { name: 'Yes, delete this event forever' })
    );

    await waitFor(() => {
      expect(deleteEvent).toHaveBeenCalledTimes(1);
    });
    expect(deleteEvent).toHaveBeenCalledWith('evt_orbital');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => {
      expect(push).toHaveBeenCalledWith('/organizer/events');
    });
    expect(toast.success).toHaveBeenCalledWith('Event deleted successfully');
  });

  it('does not call deleteEvent on cancel and keeps the retyped name valid', async () => {
    render(createElement(DangerZoneSection, { event: eventFixture() }));
    await openSecondaryDialog();

    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' })
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(deleteEvent).not.toHaveBeenCalled();

    const retypeInput = screen.getByPlaceholderText(
      /Type the event name/
    ) as HTMLInputElement;
    expect(retypeInput.value).toBe(EVENT_NAME);

    const commitButton = screen.getByRole('button', {
      name: 'Permanently Delete Event',
    }) as HTMLButtonElement;
    expect(commitButton.disabled).toBe(false);
  });

  it('is reachable as a dialog and dismissible via Escape without deleting', async () => {
    render(createElement(DangerZoneSection, { event: eventFixture() }));
    await openSecondaryDialog();

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Yes, delete this event forever' })
    ).toBeTruthy();

    fireEvent.keyDown(dialog, { key: 'Escape', bubbles: true });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(deleteEvent).not.toHaveBeenCalled();

    const retypeInput = screen.getByPlaceholderText(
      /Type the event name/
    ) as HTMLInputElement;
    expect(retypeInput.value).toBe(EVENT_NAME);
  });

  it('shows a volunteer-record refusal in place and does not navigate', async () => {
    deleteEvent.mockResolvedValue({
      ok: false,
      code: 'volunteer_records',
      message:
        DELETE_REFUSAL,
    });
    render(createElement(DangerZoneSection, { event: eventFixture() }));
    await openSecondaryDialog();

    fireEvent.click(
      screen.getByRole('button', { name: 'Yes, delete this event forever' })
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(DELETE_REFUSAL);
    expect(toast.error).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(location.assign).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Permanently Delete Event' })
    ).toBeTruthy();
    const retypeInput = screen.getByPlaceholderText(
      /Type the event name/
    ) as HTMLInputElement;
    expect(retypeInput.value).toBe(EVENT_NAME);
  });

  it('drops a volunteer-record refusal when the name changes or cancel closes the prompt', async () => {
    deleteEvent
      .mockResolvedValueOnce({
        ok: false,
        code: 'volunteer_records',
        message: DELETE_REFUSAL,
      })
      .mockRejectedValueOnce(new Error('SECOND_REFUSAL_SENTINEL'))
      .mockResolvedValueOnce({ ok: false, code: 'volunteer_records', message: DELETE_REFUSAL });
    render(createElement(DangerZoneSection, { event: eventFixture() }));
    await openSecondaryDialog();

    fireEvent.click(
      screen.getByRole('button', { name: 'Yes, delete this event forever' }),
    );

    expect((await screen.findByRole('alert')).textContent).toContain(
      DELETE_REFUSAL,
    );
    const input = screen.getByPlaceholderText(
      /Type the event name/,
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { value: `${EVENT_NAME}x` } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(DELETE_REFUSAL)).toBeNull();
    expect(input.value).toBe(`${EVENT_NAME}x`);

    fireEvent.change(input, { target: { value: EVENT_NAME } });
    expect(screen.queryByText(DELETE_REFUSAL)).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Permanently Delete Event' }),
    );
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeTruthy();
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Yes, delete this event forever' }),
    );

    await waitFor(() => expect(toast.error).toHaveBeenCalledExactlyOnceWith(SETTINGS_UNCERTAIN));
    expect(screen.queryByRole('alert')).toBeNull(); expect(screen.queryByText(DELETE_REFUSAL)).toBeNull();
    expect(document.body.textContent).not.toContain('SECOND_REFUSAL_SENTINEL');
    expect(deleteEvent).toHaveBeenCalledTimes(2);
    expect(push).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Permanently Delete Event' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, delete this event forever' }));
    expect((await screen.findByRole('alert')).textContent).toBe(DELETE_REFUSAL);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(DELETE_REFUSAL)).toBeNull();
    expect(screen.queryByPlaceholderText(/Type the event name/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Event' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(DELETE_REFUSAL)).toBeNull();
    expect(screen.queryByText('SECOND_REFUSAL_SENTINEL')).toBeNull();
    expect(
      (screen.getByPlaceholderText(/Type the event name/) as HTMLInputElement).value,
    ).toBe('');
    expect(deleteEvent).toHaveBeenCalledTimes(3);
  });

  it.each(['throws', 'ineffective', 'ordinary'])('leaves an acknowledged delete through navigation or full fallback: %s', async kind => {
    push.mockImplementation(() => { if (kind === 'throws') throw new Error('navigation failure');  });
    render(createElement(DangerZoneSection, { event: eventFixture() })); await openSecondaryDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete this event forever' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledExactlyOnceWith('Event deleted successfully'));
    expect(push).toHaveBeenCalledExactlyOnceWith('/organizer/events');
    expect(location.assign).toHaveBeenCalledTimes(kind === 'throws' ? 1 : 0);
    if (kind === 'throws') expect(location.assign).toHaveBeenCalledWith('/organizer/events?deleted=1');
    else expect(screen.getByRole('link', { name: 'Event deleted successfully — continue to events' }).getAttribute('href')).toBe('/organizer/events?deleted=1');
    expect(deleteEvent).toHaveBeenCalledTimes(1); expect(toast.error).not.toHaveBeenCalled();
  });
  it('does not navigate when deletion fails unexpectedly', async () => {
    deleteEvent.mockRejectedValue(new Error('database unavailable'));
    render(createElement(DangerZoneSection, { event: eventFixture() }));
    await openSecondaryDialog();

    fireEvent.click(
      screen.getByRole('button', { name: 'Yes, delete this event forever' })
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(SETTINGS_UNCERTAIN);
    });
    expect(push).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(location.assign).not.toHaveBeenCalled();
  });
});
