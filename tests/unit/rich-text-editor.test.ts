/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RichTextEditor from '@/components/messaging/rich-text-editor';

describe('rich email editor', () => {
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

  it('exposes an accessible formatting toolbar and labelled editing surface', async () => {
    await act(async () => {
      root.render(
        createElement(RichTextEditor, {
          value: '<p>Hello</p>',
          onChange: vi.fn(),
        })
      );
    });

    expect(
      container.querySelector('[role="toolbar"][aria-label="Email formatting"]')
    ).not.toBeNull();
    const textbox = container.querySelector<HTMLElement>(
      '[role="textbox"][aria-label="Email body"]'
    );
    expect(textbox).not.toBeNull();
    expect(textbox?.getAttribute('aria-multiline')).toBe('true');
    expect(textbox?.textContent).toBe('Hello');

    for (const label of [
      'Bold',
      'Italic',
      'Heading 2',
      'Heading 3',
      'Bulleted list',
      'Numbered list',
      'Add or edit link',
      'Horizontal rule',
    ]) {
      const button = container.querySelector<HTMLButtonElement>(
        `button[aria-label="${label}"]`
      );
      expect(button).not.toBeNull();
      expect(button?.type).toBe('button');
    }
  });

  it('opens a labelled inline link form instead of a prompt dialog', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        createElement(RichTextEditor, {
          value: '<p>Hello</p>',
          onChange,
        })
      );
    });

    const linkButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Add or edit link"]'
    );
    await act(async () => linkButton?.click());

    const input = container.querySelector<HTMLInputElement>('#broadcast-link-url');
    expect(input).not.toBeNull();
    expect(input?.labels?.item(0)?.textContent).toContain('Link URL');
    expect(container.textContent).toContain('Apply');
    expect(container.textContent).toContain('Cancel');

    await act(async () => {
      if (input) {
        input.value = 'javascript:alert(1)';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    const apply = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (button) => button.textContent === 'Apply'
    );
    await act(async () => apply?.click());
    const error = container.querySelector('#broadcast-link-error');
    expect(error?.getAttribute('role')).toBe('alert');
    expect(input?.getAttribute('aria-invalid')).toBe('true');
    expect(input?.getAttribute('aria-describedby')).toBe('broadcast-link-error');

    await act(async () => {
      root.render(
        createElement(RichTextEditor, {
          value: '<p>Hello</p>',
          onChange,
          disabled: true,
        })
      );
    });
    expect(container.querySelector<HTMLInputElement>('#broadcast-link-url')?.disabled).toBe(
      true
    );
    expect(apply?.disabled).toBe(true);
    expect(
      Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
        (button) => button.textContent === 'Cancel'
      )?.disabled
    ).toBe(true);
  });

  it('responds to an external reset after a successful send', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        createElement(RichTextEditor, {
          value: '<p>Hello</p>',
          onChange,
        })
      );
    });
    expect(container.querySelector('[role="textbox"]')?.textContent).toBe('Hello');

    await act(async () => {
      root.render(
        createElement(RichTextEditor, {
          value: '',
          onChange,
        })
      );
    });
    expect(container.querySelector('[role="textbox"]')?.textContent).toBe('');
  });

  it('counts document text content without structural block separators', async () => {
    await act(async () => {
      root.render(
        createElement(RichTextEditor, {
          value: `<p>${'a'.repeat(10_000)}</p><p>${'b'.repeat(10_000)}</p>`,
          onChange: vi.fn(),
        })
      );
    });
    expect(container.textContent).toContain('20,000 / 20,000 text characters');
  });
});
