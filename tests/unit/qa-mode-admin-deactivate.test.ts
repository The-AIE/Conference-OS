/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** @vitest-environment jsdom */

/**
 * Turning QA mode off from the admin hub also drops the in-memory activation
 * that `?qa=1` may hold in this tab, so the walkthrough panel closes.
 */

import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import { isQaModeActivatedClient, setQaModeClient } from '@/lib/qa/qa-mode';

vi.mock('@/app/(admin)/organizer/admin/qa-mode/actions', () => ({
  activateQaMode: vi.fn(async () => ({ success: true })),
  deactivateQaMode: vi.fn(async () => undefined),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/client-errors', () => ({ captureClientError: vi.fn() }));

const { default: QaModeAdminClient } = await import(
  '@/app/(admin)/organizer/admin/qa-mode/qa-mode-admin-client'
);

describe('QA mode admin deactivate', () => {
  it('clears the in-memory activation as well as the cookie', async () => {
    setQaModeClient();
    expect(isQaModeActivatedClient()).toBe(true);

    render(
      createElement(QaModeAdminClient, { active: true, queryParamAllowed: true, pageCount: 3 }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));

    await waitFor(() => expect(isQaModeActivatedClient()).toBe(false));
  });
});
