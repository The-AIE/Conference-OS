/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
}));

type UploadHandlers = {
  onClientUploadComplete?: (
    res: Array<{
      serverData?: { ok?: boolean; url?: string; error?: string };
      ufsUrl?: string;
      url?: string;
    }>
  ) => void;
  onUploadError?: (error: Error) => void;
};

const uploadHandlers = vi.hoisted(() => ({
  latest: null as UploadHandlers | null,
}));

vi.mock('sonner', () => ({
  toast,
}));

vi.mock('@/lib/uploadthing', () => ({
  UploadButton: (props: UploadHandlers) => {
    uploadHandlers.latest = props;
    return createElement(
      'button',
      {
        type: 'button',
        'data-testid': 'hosted-image-upload',
      },
      'Upload'
    );
  },
}));

import { HostedImageField } from '@/components/hosted-image-field';
import { HOSTED_IMAGE_DATA_URI_REJECTION } from '@/lib/hosted-image-field';

describe('HostedImageField component (#1220)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let value: string;
  const onChange = vi.fn<(next: string) => void>();

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    value = 'https://utfs.io/f/prior-logo';
    onChange.mockReset();
    onChange.mockImplementation((next: string) => {
      value = next;
    });
    toast.error.mockReset();
    toast.success.mockReset();
    uploadHandlers.latest = null;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function renderField(override?: { value?: string }): Promise<void> {
    await act(async () => {
      root.render(
        createElement(HostedImageField, {
          eventId: 'event_abc123',
          kind: 'logo',
          value: override?.value ?? value,
          onChange,
          label: 'Logo',
          id: 'test-logo-url',
        }) as ReactNode
      );
    });
  }

  function input(): HTMLInputElement {
    const el = container.querySelector<HTMLInputElement>('#test-logo-url');
    if (!el) throw new Error('logo input missing');
    return el;
  }

  function typeIntoUrlField(next: string) {
    const el = input();
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value'
    )?.set;
    if (!setter) throw new Error('HTMLInputElement value setter missing');
    setter.call(el, next);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  it('renders a pasteable URL field plus an upload control', async () => {
    await renderField();
    expect(input().value).toBe('https://utfs.io/f/prior-logo');
    expect(container.querySelector('[data-testid="hosted-image-upload"]')).not.toBeNull();
    expect(container.textContent).toMatch(/PNG, JPG, or WebP/i);
    expect(container.textContent).toMatch(/SVG is not accepted/i);
    expect(container.textContent).toMatch(/4MB/);
  });

  it('keeps URL paste usable for an HTTPS address', async () => {
    await renderField();
    await act(async () => {
      typeIntoUrlField('https://cdn.example/new.png');
    });
    expect(onChange).toHaveBeenCalledWith('https://cdn.example/new.png');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('rejects a data: URI paste and leaves the prior value intact', async () => {
    await renderField();
    await act(async () => {
      typeIntoUrlField('data:image/png;base64,abc');
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(HOSTED_IMAGE_DATA_URI_REJECTION);
    expect(container.textContent).toContain('data: URI');
    // Controlled input still shows the prior hosted URL.
    expect(input().value).toBe('https://utfs.io/f/prior-logo');
  });

  it('does not change the prior value when upload fails', async () => {
    await renderField();
    expect(uploadHandlers.latest?.onUploadError).toBeTypeOf('function');
    await act(async () => {
      uploadHandlers.latest?.onUploadError?.(new Error('network down'));
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('network down');
    expect(input().value).toBe('https://utfs.io/f/prior-logo');
  });

  it('does not change the prior value when the server rejects the file', async () => {
    await renderField();
    await act(async () => {
      uploadHandlers.latest?.onClientUploadComplete?.([
        { serverData: { ok: false, error: 'File type not allowed' } },
      ]);
    });
    expect(onChange).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('File type not allowed');
    expect(input().value).toBe('https://utfs.io/f/prior-logo');
  });

  it('writes the hosted UploadThing URL on a successful upload', async () => {
    await renderField();
    await act(async () => {
      uploadHandlers.latest?.onClientUploadComplete?.([
        {
          serverData: { ok: true, url: 'https://utfs.io/f/new-hosted' },
          ufsUrl: 'https://utfs.io/f/new-hosted',
          url: 'https://utfs.io/f/new-hosted',
        },
      ]);
    });
    expect(onChange).toHaveBeenCalledWith('https://utfs.io/f/new-hosted');
    expect(toast.success).toHaveBeenCalledWith('Logo uploaded');
  });
});
