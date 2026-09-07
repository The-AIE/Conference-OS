/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HomepageConfigAdminRow } from '@/app/(admin)/organizer/organization/homepage/homepage-config-admin-core';
import { render, screen } from '../helpers/component-render';

const mocks = vi.hoisted(() => ({
  saveHomepageConfig: vi.fn(),
  saveHomepageOrder: vi.fn(),
}));

vi.mock('@/app/(admin)/organizer/organization/homepage/actions', () => mocks);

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
    updatedAt: '2026-09-07T12:00:00.000Z',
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
    updatedAt: '2026-09-07T12:01:00.000Z',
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

describe('HomepageOrderClient config editor boundary (#1861)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.saveHomepageConfig.mockResolvedValue({
      ok: true,
      row: {
        id: 'section_hero',
        key: 'hero',
        type: 'HERO',
        orderIndex: 0,
        isVisible: true,
        updatedAt: '2026-09-07T12:05:00.000Z',
        config: { slides: [] },
      },
    });
    mocks.saveHomepageOrder.mockResolvedValue({
      ok: true,
      rows: rows.map(({ config: _config, configEditable: _editable, acceptedConfigShape: _shape, configJson: _json, normalizedConfigJson: _normalized, ...row }) => row),
    });
  });

  it('renders an accessible registered editor with 44px controls outside the order form', () => {
    renderClient();

    const textarea = screen.getByRole('textbox', { name: 'Configuration JSON for hero' });
    const configSave = screen.getByRole('button', { name: 'Save configuration for hero' });
    const orderSave = screen.getByRole('button', { name: 'Save homepage order' });

    expect(textarea.getAttribute('aria-invalid')).toBe('false');
    expect(textarea.getAttribute('aria-describedby')).toBeTruthy();
    expect(configSave.getAttribute('type')).toBe('button');
    expect(configSave.className).toContain('min-h-11');
    expect(configSave.closest('form')).toBeNull();
    expect(orderSave.closest('form')).not.toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Configuration JSON for news' })).toBeNull();
    expect(screen.getByText('View read-only configuration')).toBeTruthy();
  });

  it('does not import the server-only registry into the Client Component', () => {
    const source = readFileSync(
      join(
        process.cwd(),
        'src/app/(admin)/organizer/organization/homepage/homepage-order-client.tsx',
      ),
      'utf8',
    );

    expect(source).not.toContain('@/lib/homepage-config-schema');
    expect(source).not.toContain('getHomepageSectionConfigSchema');
    expect(source).not.toContain('parseHomepageSectionConfig');
  });

  it('reports syntax errors accessibly and never calls the Server Action', () => {
    renderClient();
    const textarea = screen.getByRole('textbox', { name: 'Configuration JSON for hero' });

    fireEvent.change(textarea, { target: { value: '{' } });
    expect(textarea.getAttribute('aria-invalid')).toBe('true');
    expect(textarea.getAttribute('aria-describedby')).toContain('-feedback');
    expect(screen.getByRole('alert').textContent).toMatch(/valid json/i);

    fireEvent.click(screen.getByRole('button', { name: 'Save configuration for hero' }));
    expect(mocks.saveHomepageConfig).not.toHaveBeenCalled();
  });

  it('sends only the exact config payload and replaces preview plus updatedAt from success', async () => {
    mocks.saveHomepageConfig.mockResolvedValueOnce({
      ok: true,
      row: {
        id: 'section_hero',
        key: 'hero',
        type: 'HERO',
        orderIndex: 0,
        isVisible: true,
        updatedAt: '2026-09-07T12:05:00.000Z',
        config: {
          slides: [{ imageUrl: '/hero.webp', alt: 'People learning' }],
        },
      },
    });
    renderClient();
    const textarea = screen.getByRole('textbox', { name: 'Configuration JSON for hero' });
    const submitted = '{"slides":[{"imageUrl":"/hero.webp","alt":"People learning"}],"unknown":true}';

    fireEvent.change(textarea, { target: { value: submitted } });
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration for hero' }));

    await waitFor(() => expect(mocks.saveHomepageConfig).toHaveBeenCalledTimes(1));
    expect(mocks.saveHomepageConfig).toHaveBeenCalledWith({
      organizationId: 'org_1',
      id: 'section_hero',
      key: 'hero',
      type: 'HERO',
      updatedAt: '2026-09-07T12:00:00.000Z',
      configJson: submitted,
    });
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/configuration saved/i));
    expect((textarea as HTMLTextAreaElement).value).toBe(
      '{\n  "slides": [\n    {\n      "imageUrl": "/hero.webp",\n      "alt": "People learning"\n    }\n  ]\n}',
    );
    expect(screen.getByLabelText('Normalized configuration for hero').textContent).not.toContain(
      'unknown',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Save homepage order' }));
    await waitFor(() => expect(mocks.saveHomepageOrder).toHaveBeenCalledTimes(1));
    expect(mocks.saveHomepageOrder.mock.calls[0]![0].rows[0]).toEqual({
      id: 'section_hero',
      key: 'hero',
      type: 'HERO',
      isVisible: true,
      updatedAt: '2026-09-07T12:05:00.000Z',
    });
    expect(mocks.saveHomepageOrder.mock.calls[0]![0].rows[0]).not.toHaveProperty('config');
  });

  it('keeps unsaved config text out of the unchanged order payload', async () => {
    renderClient();
    fireEvent.change(screen.getByRole('textbox', { name: 'Configuration JSON for hero' }), {
      target: { value: '{"slides":[],"unsaved":true}' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save homepage order' }));

    await waitFor(() => expect(mocks.saveHomepageOrder).toHaveBeenCalledTimes(1));
    expect(mocks.saveHomepageConfig).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.saveHomepageOrder.mock.calls[0]![0])).not.toContain('unsaved');
    expect(JSON.stringify(mocks.saveHomepageOrder.mock.calls[0]![0])).not.toContain('config');
  });

  it('surfaces fixed action failures as assertive feedback', async () => {
    mocks.saveHomepageConfig.mockResolvedValueOnce({
      ok: false,
      code: 'invalid',
      message: 'Invalid homepage configuration.',
    });
    renderClient();
    fireEvent.click(screen.getByRole('button', { name: 'Save configuration for hero' }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/invalid/i));
  });
});
