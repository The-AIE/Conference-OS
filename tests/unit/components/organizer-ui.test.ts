/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EmptyState,
  ErrorBanner,
  LoadingBlock,
  PageHeader,
  StatusBanner,
} from '../../../src/components/organizer';

describe('organizer shared UI primitives', () => {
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

  it('EmptyState renders title, description, and action', () => {
    act(() => {
      root.render(
        createElement(EmptyState, {
          title: 'No items yet',
          description: 'Add your first item to get started.',
          action: createElement(
            'button',
            { type: 'button' },
            'Add item'
          ),
        })
      );
    });

    expect(container.textContent).toContain('No items yet');
    expect(container.textContent).toContain('Add your first item to get started.');
    expect(container.querySelector('button')?.textContent).toBe('Add item');
    expect(container.querySelector('[role="status"]')).toBeTruthy();
  });

  it('ErrorBanner exposes role=alert and dismiss control', () => {
    const onDismiss = vi.fn();
    act(() => {
      root.render(
        createElement(ErrorBanner, {
          message: 'Something failed',
          onDismiss,
        })
      );
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Something failed'
    );
    const dismiss = container.querySelector('button[aria-label="Dismiss"]');
    expect(dismiss).toBeTruthy();
    act(() => {
      dismiss?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('StatusBanner supports success variant', () => {
    act(() => {
      root.render(
        createElement(StatusBanner, {
          variant: 'success',
          message: 'Saved',
        })
      );
    });
    expect(container.textContent).toContain('Saved');
  });

  it('PageHeader renders title hierarchy and actions', () => {
    act(() => {
      root.render(
        createElement(PageHeader, {
          eyebrow: 'Event name',
          title: 'Analytics',
          description: 'Overview metrics',
          actions: createElement('button', { type: 'button' }, 'Export'),
        })
      );
    });

    const h1 = container.querySelector('h1');
    expect(h1?.textContent).toBe('Analytics');
    expect(container.textContent).toContain('Event name');
    expect(container.textContent).toContain('Overview metrics');
    expect(container.querySelector('button')?.textContent).toBe('Export');
  });

  it('LoadingBlock announces busy state', () => {
    act(() => {
      root.render(
        createElement(LoadingBlock, {
          label: 'Loading analytics',
          variant: 'spinner',
        })
      );
    });

    const status = container.querySelector('[role="status"]');
    expect(status?.getAttribute('aria-busy')).toBe('true');
    expect(status?.textContent).toContain('Loading analytics');
  });
});
