/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SessionModal from '../../src/app/(admin)/organizer/events/[slug]/schedule/components/session-modal';
import { MAX_SPEAKER_BLURB_LENGTH } from '@/lib/speaker-blurb';

describe('session recording field', () => {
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

  it('communicates the HTTP(S), length, and clear constraints accessibly', async () => {
    await act(async () => {
      root.render(
        createElement(SessionModal, {
          open: true,
          mode: 'create',
          eventId: 'evt_test',
          tracks: [],
          rooms: [],
          onClose: vi.fn(),
          onCreate: vi.fn(),
          onUpdate: vi.fn(),
        })
      );
    });

    const input = container.querySelector<HTMLInputElement>('input[name="recordingUrl"]');
    expect(input).not.toBeNull();
    expect(input?.type).toBe('url');
    expect(input?.maxLength).toBe(2048);
    expect(input?.getAttribute('aria-describedby')).toBe('recording-url-help');
    expect(input?.labels?.item(0)?.textContent).toContain('Recording URL');

    const guidance = container.querySelector('#recording-url-help');
    expect(guidance?.textContent).toContain('HTTP(S)');
    expect(guidance?.textContent).toContain('Leave blank to remove');
  });

  it('exposes a bounded single-line speaker blurb field to organizers', async () => {
    await act(async () => {
      root.render(
        createElement(SessionModal, {
          open: true,
          mode: 'create',
          eventId: 'evt_test',
          tracks: [],
          rooms: [],
          onClose: vi.fn(),
          onCreate: vi.fn(),
          onUpdate: vi.fn(),
        })
      );
    });

    const input = container.querySelector<HTMLInputElement>('input[name="speakerBlurb"]');
    expect(input).not.toBeNull();
    expect(input?.type).toBe('text');
    expect(input?.maxLength).toBe(MAX_SPEAKER_BLURB_LENGTH);
    expect(input?.getAttribute('aria-describedby')).toBe('speaker-blurb-help');
    expect(input?.labels?.item(0)?.textContent).toContain('Speaker one-liner');
    expect(container.querySelector('#speaker-blurb-help')?.textContent).toContain(
      `${MAX_SPEAKER_BLURB_LENGTH} characters`
    );
  });

  it('reads existing speaker blurb copy into the edit form verbatim', async () => {
    const session = {
      id: 'session-1',
      eventId: 'evt_test',
      title: 'Existing session',
      startTime: '2027-04-08T14:00:00.000Z',
      endTime: '2027-04-08T15:00:00.000Z',
      createdAt: '2027-01-01T00:00:00.000Z',
      sessionType: 'KEYNOTE',
      speakerBlurb: '  Existing organizer copy.  ',
      isPublished: true,
      trackId: null,
      roomId: null,
      track: null,
      room: null,
      capacityOverride: null,
      signupsEnabled: null,
      tags: [],
    } as unknown as NonNullable<ComponentProps<typeof SessionModal>['session']>;

    await act(async () => {
      root.render(
        createElement(SessionModal, {
          open: true,
          mode: 'edit',
          session,
          eventId: 'evt_test',
          tracks: [],
          rooms: [],
          onClose: vi.fn(),
          onCreate: vi.fn(),
          onUpdate: vi.fn(),
        })
      );
    });

    expect(
      container.querySelector<HTMLInputElement>('input[name="speakerBlurb"]')?.value
    ).toBe('  Existing organizer copy.  ');
  });
});
