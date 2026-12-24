/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { act, fireEvent } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import SponsorLeadsPanel from '@/app/(public)/sponsor/[eventSponsorId]/sponsor-leads-panel';

const download = vi.hoisted(() => vi.fn());
vi.mock('@/app/(public)/sponsor/[eventSponsorId]/lead-export-actions', () => ({
  exportSponsorLeadsAction: download,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  download.mockReset();
});

it('leaves the control out of a demo or read-only panel', () => {
  render(createElement(SponsorLeadsPanel, { leads: [] }));
  expect(screen.queryByRole('button')).toBeNull();
  expect(download).not.toHaveBeenCalled();
});

it('downloads only a successful audited response and shows its actual count independently of pagination', async () => {
  vi.useFakeTimers();
  const createObjectURL = vi.fn(() => 'blob:synthetic');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  render(createElement(SponsorLeadsPanel, {
    leads: [], exportSponsorId: 'sponsorship',
    pagination: { page: 1, pageSize: 50, total: 205, basePath: '/sponsor/sponsorship' },
  }));
  const submit = () => act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Download leads CSV' }));
  });
  download.mockResolvedValueOnce({ success: false, error: 'Access denied' });
  await submit();
  expect(screen.getByRole('alert').textContent).toBe('Access denied');
  expect(createObjectURL).not.toHaveBeenCalled();
  expect(click).not.toHaveBeenCalled();
  download.mockResolvedValueOnce({ success: true, csv: 'First name\r\nJo', count: 1 });
  await submit();
  expect(download).toHaveBeenLastCalledWith('sponsorship');
  expect(screen.getByRole('status').textContent).toBe('Download started for 1 lead.');
  expect(createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: 'text/csv;charset=utf-8' }));
  expect(click).toHaveBeenCalledOnce();
  vi.runAllTimers();
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:synthetic');
});
