/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/support/actions',
  () => ({
    deleteSupportViewAction: vi.fn(),
    saveSupportViewAction: vi.fn(),
  }),
);

import SupportQueueToolbar from '../../src/app/(admin)/organizer/events/[slug]/support/queue-toolbar';

const baseProps = {
  slug: 'ata',
  queueFilter: 'general',
  statusFilter: 'open' as const,
  assigneeFilter: 'all',
  tagFilter: '',
  snoozedFilter: 'hide' as const,
  priorityFilter: 'HIGH_OR_URGENT' as const,
  slaFilter: 'breached' as const,
  sortField: 'priority' as const,
  sortDir: 'desc' as const,
  members: [
    { userId: 'user-1', email: 'one@example.com', role: 'ORGANIZER' },
    { userId: 'user-2', email: 'two@example.com', role: 'STAFF' },
  ],
  savedViews: [
    { id: 'view-1', name: 'Urgent', shared: false },
    { id: 'view-2', name: 'Pending tickets', shared: true },
  ],
  currentViewId: 'view-1',
};

describe('support queue toolbar rendered filters (#1602)', () => {
  it('renders canonical priority and SLA controls with hydrated values', () => {
    const html = renderToStaticMarkup(
      createElement(SupportQueueToolbar, {
        ...baseProps,
        members: [],
        savedViews: [],
        currentViewId: null,
      }),
    );

    expect(html).toContain('name="priority"');
    expect(html).toContain('value="HIGH_OR_URGENT" selected=""');
    expect(html).toContain('HIGH + URGENT');
    expect(html).toContain('name="sla"');
    expect(html).toContain('value="breached" selected=""');
    expect(html).toContain('value="not_breached"');
    expect(html).toContain('name="sort" value="priority"');
    expect(html).toContain('name="dir" value="desc"');
  });

  it('rehydrates same-mount controls and submits the new state without a view id', () => {
    const { container, rerender } = render(
      createElement(SupportQueueToolbar, baseProps),
    );
    const toolbarNode = container.firstElementChild;
    const originalForm = screen.getByRole('search', { name: 'Filter cases' });

    expect((screen.getByLabelText('Priority') as HTMLSelectElement).value).toBe(
      'HIGH_OR_URGENT',
    );
    expect((screen.getByLabelText('SLA') as HTMLSelectElement).value).toBe(
      'breached',
    );
    expect(
      (screen.getByLabelText('Saved views') as HTMLSelectElement).value,
    ).toBe('view-1');

    rerender(
      createElement(SupportQueueToolbar, {
        ...baseProps,
        queueFilter: 'tickets',
        statusFilter: 'PENDING',
        assigneeFilter: 'user-2',
        tagFilter: 'renewal',
        snoozedFilter: 'only',
        priorityFilter: 'URGENT',
        slaFilter: 'not_breached',
        sortField: 'createdAt',
        sortDir: 'asc',
        currentViewId: 'view-2',
      }),
    );

    const hydratedForm = screen.getByRole('search', { name: 'Filter cases' });
    expect(container.firstElementChild).toBe(toolbarNode);
    expect(hydratedForm).not.toBe(originalForm);
    expect((screen.getByLabelText('Status') as HTMLSelectElement).value).toBe(
      'PENDING',
    );
    expect((screen.getByLabelText('Assignee') as HTMLSelectElement).value).toBe(
      'user-2',
    );
    expect((screen.getByLabelText('Tag') as HTMLInputElement).value).toBe(
      'renewal',
    );
    expect((screen.getByLabelText('Snoozed') as HTMLSelectElement).value).toBe(
      'only',
    );
    expect((screen.getByLabelText('Priority') as HTMLSelectElement).value).toBe(
      'URGENT',
    );
    expect((screen.getByLabelText('SLA') as HTMLSelectElement).value).toBe(
      'not_breached',
    );
    expect(
      (screen.getByLabelText('Saved views') as HTMLSelectElement).value,
    ).toBe('view-2');

    let submitted: Record<string, FormDataEntryValue> | null = null;
    hydratedForm.addEventListener('submit', (event) => {
      event.preventDefault();
      submitted = Object.fromEntries(
        new FormData(hydratedForm as HTMLFormElement),
      );
    });
    fireEvent.submit(hydratedForm);

    expect(submitted).toEqual({
      queue: 'tickets',
      sort: 'createdAt',
      dir: 'asc',
      status: 'PENDING',
      assignee: 'user-2',
      tag: 'renewal',
      snoozed: 'only',
      priority: 'URGENT',
      sla: 'not_breached',
    });
    expect(submitted).not.toHaveProperty('view');
  });
});
