/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FieldHelp,
  fieldHelpDescribedById,
} from '../../src/components/field-help';
import {
  OPEN_CONTEXTUAL_HELP_EVENT,
  type OpenContextualHelpDetail,
} from '../../src/lib/contextual-help';

describe('FieldHelp component', () => {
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

  it('renders catalog-sourced hint override without a registry entry', async () => {
    await act(async () => {
      root.render(
        createElement(FieldHelp, {
          fieldKey: 'karma.refer_click',
          label: 'Referral click',
          hint: 'Referral click: 5 points. A unique visitor lands via your referral.',
        })
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Help for Referral click"]'
    );
    expect(trigger).not.toBeNull();
    const description = container.querySelector(
      `#${fieldHelpDescribedById('karma.refer_click')}`
    );
    expect(description?.textContent).toContain('5 points');
    expect(description?.textContent).toContain('Referral click');
  });

  it('renders a keyboard-reachable help affordance and wires aria-describedby', async () => {
    const fieldKey = 'event-settings.name';
    const describedBy = fieldHelpDescribedById(fieldKey);

    await act(async () => {
      root.render(
        createElement(
          'div',
          null,
          createElement('label', { htmlFor: 'name-input' }, [
            'Event Name',
            createElement(FieldHelp, {
              key: 'help',
              fieldKey,
              label: 'Event Name',
            }),
          ]),
          createElement('input', {
            id: 'name-input',
            'aria-describedby': describedBy,
          })
        )
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Help for Event Name"]'
    );
    expect(trigger).not.toBeNull();
    expect(trigger?.type).toBe('button');
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');

    const description = container.querySelector(`#${describedBy}`);
    expect(description).not.toBeNull();
    expect(description?.classList.contains('sr-only')).toBe(true);
    expect(description?.textContent).toContain('Public name');

    const input = container.querySelector('#name-input');
    expect(input?.getAttribute('aria-describedby')).toBe(describedBy);
  });

  it('opens on activation and dismisses with Escape, restoring focus', async () => {
    await act(async () => {
      root.render(
        createElement(FieldHelp, {
          fieldKey: 'event-settings.ticketSaleOpen',
          label: 'Ticket Sales Open',
        })
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Help for Ticket Sales Open"]'
    );
    expect(trigger).not.toBeNull();

    // Focus alone opens (progressive disclosure; not hover-only).
    await act(async () => {
      trigger?.focus();
    });

    expect(trigger?.getAttribute('aria-expanded')).toBe('true');
    const tooltip = container.querySelector('[role="tooltip"]');
    expect(tooltip).not.toBeNull();
    expect(tooltip?.textContent).toContain('public site accepts ticket purchases');
    expect(tooltip?.textContent).toContain('Learn more');

    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
    });

    expect(container.querySelector('[role="tooltip"]')).toBeNull();
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('Learn more deep-links to the manual and dispatches the contextual-help open event', async () => {
    const received: OpenContextualHelpDetail[] = [];
    const listener = (event: Event) => {
      received.push((event as CustomEvent<OpenContextualHelpDetail>).detail ?? {});
    };
    window.addEventListener(OPEN_CONTEXTUAL_HELP_EVENT, listener);

    await act(async () => {
      root.render(
        createElement(FieldHelp, {
          fieldKey: 'event-settings.cfpOpen',
          label: 'Call for Papers Open',
        })
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Help for Call for Papers Open"]'
    );
    await act(async () => {
      trigger?.click();
    });

    const learnMore = container.querySelector<HTMLAnchorElement>(
      '[role="tooltip"] a[href]'
    );
    expect(learnMore?.textContent).toBe('Learn more');
    expect(learnMore?.getAttribute('href')).toBe(
      '/help/program-operations#understand-how-the-program-workflow-works'
    );

    await act(async () => {
      learnMore?.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true })
      );
    });

    expect(received).toEqual([{ feature: 'event-program' }]);
    expect(container.querySelector('[role="tooltip"]')).toBeNull();

    window.removeEventListener(OPEN_CONTEXTUAL_HELP_EVENT, listener);
  });

  it('renders nothing for an unknown field key', async () => {
    await act(async () => {
      root.render(
        createElement(FieldHelp, {
          fieldKey: 'event-settings.unknown-field',
          label: 'Missing',
        })
      );
    });

    expect(container.querySelector('button')).toBeNull();
    expect(container.textContent).toBe('');
  });
});
