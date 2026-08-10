/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1250 review round 2 MUST-FIX: hasAnyEnriched gated the entire definition
 * list, so when the no-op provider is default (no enrichment row) an admin
 * with entered company/title saw an empty panel and lost sight of data they
 * typed in themselves.
 *
 * This test would FAIL against the pre-fix panel: with only entered values
 * the old code rendered the "No enriched values yet" empty state instead of
 * the side-by-side list.
 */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/crm/actions',
  () => ({
    reEnrichCrmContactAction: vi.fn(),
  }),
);

import CrmEnrichmentPanel from '../../src/app/(admin)/organizer/events/[slug]/crm/people/[kind]/[id]/enrichment-panel';

const ENTERED_ONLY_ROWS = [
  {
    field: 'companyName',
    label: 'Company',
    entered: 'Acme Inc',
    enriched: null as string | null,
  },
  {
    field: 'jobTitle',
    label: 'Job title',
    entered: 'Engineer',
    enriched: null as string | null,
  },
  {
    field: 'linkedInUrl',
    label: 'LinkedIn',
    entered: null as string | null,
    enriched: null as string | null,
  },
];

describe('CrmEnrichmentPanel — entered values without enrichment (#1250 round 2)', () => {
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
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('renders the entered column when zero enrichment values are present', async () => {
    await act(async () => {
      root.render(
        createElement(CrmEnrichmentPanel, {
          slug: 'evt',
          kind: 'SPEAKER',
          subjectId: 'spk_1',
          contactId: 'contact_1',
          sideBySide: ENTERED_ONLY_ROWS,
          provider: null,
          fetchedAt: null,
        }),
      );
    });

    const text = container.textContent ?? '';

    // Regression: old code hid the definition list behind hasAnyEnriched and
    // showed only this empty-state copy when every enriched cell was null.
    expect(text).not.toMatch(/No enriched values yet/i);

    // Entered source-of-truth values must be visible side-by-side.
    expect(text).toContain('entered:');
    expect(text).toContain('Acme Inc');
    expect(text).toContain('Engineer');
    expect(text).toContain('enriched:');
    // Enriched column present but empty (em dash), not merged into entered.
    expect(text).toMatch(/entered:\s*Acme Inc/);
    expect(text).toMatch(/enriched:\s*[—-]/);
  });

  it('still shows both columns when enrichment is present', async () => {
    await act(async () => {
      root.render(
        createElement(CrmEnrichmentPanel, {
          slug: 'evt',
          kind: 'SPEAKER',
          subjectId: 'spk_1',
          contactId: 'contact_1',
          sideBySide: [
            {
              field: 'companyName',
              label: 'Company',
              entered: 'Acme Inc',
              enriched: 'Acme Incorporated',
            },
          ],
          provider: 'fixture',
          fetchedAt: '2026-08-09T12:00:00.000Z',
        }),
      );
    });

    const text = container.textContent ?? '';
    expect(text).toContain('Acme Inc');
    expect(text).toContain('Acme Incorporated');
    expect(text).toContain('entered:');
    expect(text).toContain('enriched:');
  });
});
