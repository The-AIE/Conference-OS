/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '../helpers/component-render';
import type { HomepageConfigAdminRow } from '@/app/(admin)/organizer/organization/homepage/homepage-config-admin-core';

const saveHomepageOrder = vi.hoisted(() => vi.fn());
const saveHomepageConfig = vi.hoisted(() => vi.fn());

vi.mock('@/app/(admin)/organizer/organization/homepage/actions', () => ({
  saveHomepageConfig,
  saveHomepageOrder,
}));

const { default: HomepageOrderClient } = await import(
  '@/app/(admin)/organizer/organization/homepage/homepage-order-client'
);

const rows: HomepageConfigAdminRow[] = [
  {
    id: 'section_hero',
    key: 'hero',
    type: 'HERO',
    orderIndex: 0,
    isVisible: true,
    updatedAt: '2026-09-06T12:00:00.000Z',
    config: { slides: [] },
    configEditable: true,
    acceptedConfigShape: '{ slides?: Array<{ imageUrl: string; alt: string }> (max 8) }',
    configJson: '{\n  "slides": []\n}',
    normalizedConfigJson: '{\n  "slides": []\n}',
  },
  {
    id: 'section_news',
    key: 'news',
    type: 'NEWS',
    orderIndex: 1,
    isVisible: true,
    updatedAt: '2026-09-06T12:05:00.000Z',
    config: { limit: 3 },
    configEditable: false,
    acceptedConfigShape: null,
    configJson: '{}',
    normalizedConfigJson: null,
  },
];

function renderClient() {
  return render(
    createElement(HomepageOrderClient, {
      organizationId: 'org_1',
      organizationName: 'ConferenceOS',
      initialRows: rows,
    }),
  );
}

describe('HomepageOrderClient controls and accessibility (#1866)', () => {
  beforeEach(() => {
    saveHomepageOrder.mockReset();
    saveHomepageConfig.mockReset();
    saveHomepageOrder.mockResolvedValue({
      ok: true,
      rows: rows.map(({ config: _config, ...row }) => row),
    });
  });

  it('uses labelled native buttons and a labelled ordered-list landmark', () => {
    renderClient();

    const list = screen.getByRole('list', {
      name: 'Homepage sections in display order',
    });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    const moveDown = screen.getByRole('button', { name: 'Move hero down' });
    const visibility = screen.getByRole('button', { name: 'Visibility for hero' });
    expect(moveDown.tagName).toBe('BUTTON');
    expect(moveDown.getAttribute('type')).toBe('button');
    expect(visibility.getAttribute('aria-pressed')).toBe('true');
    expect(visibility.textContent).toMatch(/Visible/);
    expect(
      (screen.getByRole('button', { name: 'Move hero up' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Move news down' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('keeps up/down and visibility controls keyboard-focusable through native button semantics', () => {
    renderClient();

    const moveDown = screen.getByRole('button', { name: 'Move hero down' });
    moveDown.focus();
    expect(document.activeElement).toBe(moveDown);
    fireEvent.click(moveDown);

    const visibility = screen.getByRole('button', { name: 'Visibility for hero' });
    visibility.focus();
    expect(document.activeElement).toBe(visibility);
    fireEvent.click(visibility);

    expect(screen.getByText('news').closest('li')?.textContent).toMatch(/Position 1/);
    expect(
      screen.getByRole('button', { name: 'Visibility for hero' }).getAttribute('aria-pressed'),
    ).toBe('false');
    expect(screen.getByRole('button', { name: 'Visibility for hero' }).textContent).toMatch(
      /Hidden/,
    );
  });

  it('submits the entire reordered set, omitting config and normalizing by array order', async () => {
    renderClient();
    fireEvent.click(screen.getByRole('button', { name: 'Move hero down' }));
    fireEvent.click(screen.getByRole('button', { name: 'Visibility for hero' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save homepage order' }));

    await waitFor(() => expect(saveHomepageOrder).toHaveBeenCalledTimes(1));
    expect(saveHomepageOrder).toHaveBeenCalledWith({
      organizationId: 'org_1',
      rows: [
        {
          id: 'section_news',
          key: 'news',
          type: 'NEWS',
          isVisible: true,
          updatedAt: '2026-09-06T12:05:00.000Z',
        },
        {
          id: 'section_hero',
          key: 'hero',
          type: 'HERO',
          isVisible: false,
          updatedAt: '2026-09-06T12:00:00.000Z',
        },
      ],
    });
    expect(screen.getByRole('status').textContent).toMatch(/saved/i);
  });

  it('keeps unregistered config read-only while registered config uses its editor', () => {
    renderClient();
    fireEvent.click(screen.getByText('View read-only configuration'));

    expect(screen.getByText(/"limit": 3/)).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Configuration JSON for hero' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Configuration JSON for news' })).toBeNull();
  });

  it('surfaces a stale-tab result as an assertive error', async () => {
    saveHomepageOrder.mockResolvedValueOnce({
      ok: false,
      code: 'stale',
      message: 'These homepage sections changed in another tab. Reload the page before saving.',
    });
    renderClient();
    fireEvent.click(screen.getByRole('button', { name: 'Save homepage order' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('alert').textContent).toMatch(/another tab.*reload/i);
  });
});
