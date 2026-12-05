/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ refresh: vi.fn(), error: vi.fn(), export: vi.fn(), erase: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('sonner', () => ({ toast: { error: mocks.error } }));
vi.mock('@/app/(admin)/organizer/compliance/data-requests/actions', () => ({ exportDataSubjectAction: mocks.export, eraseDataSubjectAction: mocks.erase }));
import { DataRequestsClient } from '@/app/(admin)/organizer/compliance/data-requests/data-requests-client';
afterEach(() => { cleanup(); vi.clearAllMocks(); });
it('shows the failed request ID in the toast and refreshes its ledger without downloading', async () => {
  mocks.export.mockResolvedValue({ success: false, requestId: 'request_1', error: 'Export failed. No artifact was returned. Request ID: request_1.' });
  const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click');
  render(createElement(DataRequestsClient, { requests: [] }));
  fireEvent.change(screen.getByLabelText('Subject email', { selector: '#export-email' }), { target: { value: 'ada@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Export JSON + CSV' }));
  await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('Export failed. No artifact was returned. Request ID: request_1.'));
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(clicked).not.toHaveBeenCalled();
  clicked.mockRestore();
});
it('refreshes the ledger after a failed erasure', async () => {
  mocks.erase.mockResolvedValue({ success: false, error: 'Erasure failed.' });
  render(createElement(DataRequestsClient, { requests: [] }));
  fireEvent.change(screen.getByLabelText('Subject email', { selector: '#erase-email' }), { target: { value: 'ada@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Start erasure…' }));
  fireEvent.change(screen.getByLabelText('Confirmation phrase'), { target: { value: 'ERASE ada@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Erase permanently' }));
  await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('Erasure failed.'));
  expect(mocks.refresh).toHaveBeenCalledOnce();
});
