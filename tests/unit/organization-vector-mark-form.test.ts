/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  uploadButton: vi.fn((_props: { endpoint: string }) => null),
}));

vi.mock('../../src/app/(admin)/organizer/organization/actions', () => ({
  saveOrganization: vi.fn(),
}));

vi.mock('@/lib/uploadthing', () => ({
  UploadButton: mocks.uploadButton,
}));

import OrganizationClient from '../../src/app/(admin)/organizer/organization/organization-client';

describe('organization vector mark form (#1883)', () => {
  it('renders the labelled manual URL field and external-image preview from initial state', () => {
    mocks.uploadButton.mockClear();
    const html = renderToStaticMarkup(
      createElement(OrganizationClient, {
        organization: {
          name: 'Test Org',
          markSvgUrl: '/brand/vector-mark.svg',
        } as never,
        events: [],
      }),
    );

    expect(html).toContain('<label for="markSvgUrl"');
    expect(html).toContain('Vector mark URL');
    expect(html).toContain('id="markSvgUrl"');
    expect(html).toContain('value="/brand/vector-mark.svg"');
    expect(html).toContain('<img src="/brand/vector-mark.svg" alt=""');
    expect(mocks.uploadButton).toHaveBeenCalledTimes(7);
    expect(
      mocks.uploadButton.mock.calls.filter(([props]) => props.endpoint === 'organizationImage'),
    ).toHaveLength(5);
  });

  it('normalizes a schemeless preview URL and does not render hostile inline SVG', () => {
    const schemeless = renderToStaticMarkup(
      createElement(OrganizationClient, {
        organization: {
          name: 'Test Org',
          markSvgUrl: 'marks.example.com/vector-mark.svg',
        } as never,
        events: [],
      }),
    );
    expect(schemeless).toContain(
      '<img src="https://marks.example.com/vector-mark.svg" alt=""',
    );

    const hostile = renderToStaticMarkup(
      createElement(OrganizationClient, {
        organization: {
          name: 'Test Org',
          markSvgUrl: 'data:image/svg+xml;base64,PHN2Zy8+',
        } as never,
        events: [],
      }),
    );
    expect(hostile).not.toContain('<img src="data:image/svg+xml');
  });
});
