/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SessionModal from '../../src/app/(admin)/organizer/events/[slug]/schedule/components/session-modal';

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
});
