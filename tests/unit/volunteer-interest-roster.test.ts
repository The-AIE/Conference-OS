/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import { volunteerRosterToCsv } from '@/lib/volunteer-program-core';
import type { VolunteerRosterPage } from '@/lib/volunteer-program-service';

const list = vi.hoisted(() => vi.fn());
const exportRoster = vi.hoisted(() => vi.fn());
const getProfile = vi.hoisted(() => vi.fn());
const updateProfile = vi.hoisted(() => vi.fn());
const setStatus = vi.hoisted(() => vi.fn());

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/volunteers/program-actions',
  () => ({
    listVolunteerRosterAction: list,
    exportVolunteerRosterAction: exportRoster,
    getOrganizerVolunteerProfileAction: getProfile,
    updateOrganizerVolunteerProfileAction: updateProfile,
    setVolunteerProfileStatusAction: setStatus,
    grantVolunteerBenefitAction: vi.fn(),
    setVolunteerBenefitStatusAction: vi.fn(),
  }),
);

import InterestRoster from '../../src/app/(admin)/organizer/events/[slug]/volunteers/interest-roster';

const serviceCsv = volunteerRosterToCsv(
  [
    {
      id: 'p1',
      name: '=1+1',
      email: 'ada@example.com',
      phone: '\t+cmd',
      status: 'INTERESTED',
      interests: 'Check-in',
      availability: '',
      skills: '\r-x',
      otherHelp: ' @sum',
      createdAt: '2027-06-01T00:00:00.000Z',
    },
  ],
  new Date('2027-06-01T00:00:00.000Z'),
);

const roster: VolunteerRosterPage = {
  page: 1,
  pageSize: 50,
  total: 1,
  profiles: [
    {
      id: 'p1',
      eventId: 'event_1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: null,
      interests: ['check-in'],
      availability: '',
      skills: '',
      otherHelp: '',
      status: 'INTERESTED',
      statusUpdatedAt: null,
      statusUpdatedById: null,
      createdAt: '2027-06-01T00:00:00.000Z',
      updatedAt: '2027-06-01T00:00:00.000Z',
    },
  ],
};

let captured: Blob | null = null;
const originalClick = HTMLAnchorElement.prototype.click;

beforeEach(() => {
  captured = null;
  list.mockReset();
  exportRoster.mockReset();
  getProfile.mockReset();
  updateProfile.mockReset();
  setStatus.mockReset();
  list.mockResolvedValue({ ok: true, value: roster });
  vi.stubGlobal('URL', {
    createObjectURL: (blob: Blob) => {
      captured = blob;
      return 'blob:roster';
    },
    revokeObjectURL: () => undefined,
  });
  HTMLAnchorElement.prototype.click = () => undefined;
});

afterEach(() => {
  HTMLAnchorElement.prototype.click = originalClick;
  vi.unstubAllGlobals();
});

function renderRoster() {
  return render(
    createElement(InterestRoster, {
      eventId: 'event_1',
      slug: 'summit',
      timeZone: 'America/New_York',
      interests: [{ id: 'check-in', label: 'Check-in and registration', enabled: true }],
      benefits: [],
      initialPage: roster,
      initialError: null,
    }),
  );
}

describe('interest roster export', () => {
  it('updates status fields in the roster without remounting the open draft panel', async () => {
    const detail = {
      ...roster.profiles[0],
      internalNotes: '',
      grants: [],
      acceptances: [],
    };
    getProfile.mockResolvedValue({ ok: true, value: detail });
    setStatus.mockResolvedValue({
      ok: true,
      value: {
        ...detail,
        status: 'CONTACTED',
        statusUpdatedAt: '2027-06-02T18:30:00.000Z',
        statusUpdatedById: 'organizer_2',
        updatedAt: '2027-06-02T18:30:00.000Z',
      },
    });
    renderRoster();
    fireEvent.click(screen.getByRole('button', { name: 'Open profile for Ada Lovelace' }));
    await waitFor(() => expect(screen.getByLabelText('Internal notes')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'Open draft' } });
    fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'CONTACTED' } });
    const callsBeforeStatus = list.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));

    await waitFor(() => expect(document.body.textContent).toContain('Contacted. Interests:'));
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe('Open draft');
    expect(getProfile).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledTimes(callsBeforeStatus);
    expect(screen.getByRole('heading', { name: 'Ada Lovelace' })).toBeTruthy();
  });

  it('keeps the newer roster status when a closed panel completes after reopening the same row', async () => {
    const detail = { ...roster.profiles[0], internalNotes: '', grants: [], acceptances: [] };
    let resolveOld!: (value: unknown) => void;
    let resolveNew!: (value: unknown) => void;
    const oldResult = new Promise((resolve) => { resolveOld = resolve; });
    const newResult = new Promise((resolve) => { resolveNew = resolve; });
    getProfile.mockResolvedValue({ ok: true, value: detail });
    setStatus.mockReturnValueOnce(oldResult).mockReturnValueOnce(newResult);
    renderRoster();
    fireEvent.click(screen.getByRole('button', { name: 'Open profile for Ada Lovelace' }));
    await screen.findByLabelText('Internal notes');
    fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'CONTACTED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close profile' }));
    expect(screen.queryByLabelText('Internal notes')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open profile for Ada Lovelace' }));
    await screen.findByLabelText('Internal notes');
    fireEvent.change(screen.getByLabelText('Internal notes'), { target: { value: 'Reopened draft' } });
    fireEvent.change(screen.getByLabelText('Profile status'), { target: { value: 'APPROVED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
    await act(async () => {
      resolveNew({ ok: true, value: { ...detail, status: 'APPROVED' } });
      await newResult;
    });
    expect(document.body.textContent).toContain('Approved. Interests:');
    await act(async () => {
      resolveOld({ ok: true, value: { ...detail, status: 'CONTACTED' } });
      await oldResult;
    });
    expect(document.body.textContent).toContain('Approved. Interests:');
    expect(document.body.textContent).not.toContain('Contacted. Interests:');
    expect((screen.getByLabelText('Profile status') as HTMLSelectElement).value).toBe('APPROVED');
    expect((screen.getByLabelText('Internal notes') as HTMLTextAreaElement).value).toBe('Reopened draft');
    expect((screen.getByRole('button', { name: 'Save profile' }) as HTMLButtonElement).disabled).toBe(false);
    expect(setStatus.mock.calls).toEqual([
      ['event_1', 'p1', 'CONTACTED'],
      ['event_1', 'p1', 'APPROVED'],
    ]);
    expect(getProfile).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledExactlyOnceWith('event_1', { page: 1, pageSize: 50 });
  });

  it('downloads the service csv bytes, including neutralized formula cells', async () => {
    exportRoster.mockResolvedValue({
      ok: true,
      value: { csv: serviceCsv, rowCount: 1 },
    });
    renderRoster();
    fireEvent.change(screen.getByLabelText('Search name or email'), {
      target: { value: 'not-yet-applied' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Export filtered roster' }));

    await waitFor(() => expect(exportRoster).toHaveBeenCalledTimes(1));
    expect(exportRoster.mock.calls[0][1]).toEqual({});
    if (!captured) {
      throw new Error('export did not capture a file');
    }
    // Blob.text() sniffs and strips a leading UTF-8 BOM. Compare the file bytes
    // so the download still proves the service string, including that BOM.
    const bytes = new Uint8Array(await captured.arrayBuffer());
    const expected = new TextEncoder().encode(serviceCsv);
    expect(Array.from(bytes)).toEqual(Array.from(expected));
    expect(bytes[0]).toBe(0xef);
    expect(bytes[1]).toBe(0xbb);
    expect(bytes[2]).toBe(0xbf);
    const decoded = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    expect(decoded).toBe(serviceCsv);
    expect(decoded.charCodeAt(0)).toBe(0xfeff);
    expect(decoded).toContain("'=1+1");
    expect(decoded).toContain("'\t+cmd");
    expect(decoded).toContain("' @sum");
  });

  it('shows the export limit and does not download a partial file', async () => {
    exportRoster.mockResolvedValue({
      ok: false,
      code: 'export_limit',
      message:
        'Roster export is limited to 10000 rows. Narrow the filters and try again.',
    });
    renderRoster();
    fireEvent.click(screen.getByRole('button', { name: 'Export filtered roster' }));

    await waitFor(() =>
      expect(document.body.textContent).toContain(
        'Roster export is limited to 10000 rows. Narrow the filters and try again.',
      ),
    );
    expect(captured).toBeNull();
  });

  it('passes the applied filters and resets to the first page', async () => {
    renderRoster();
    fireEvent.change(screen.getByLabelText('Search name or email'), {
      target: { value: 'ada@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search roster' }));
    fireEvent.change(screen.getByLabelText('Roster status'), {
      target: { value: 'CONTACTED' },
    });

    await waitFor(() => expect(list).toHaveBeenCalled());
    const last = list.mock.calls[list.mock.calls.length - 1];
    expect(last[0]).toBe('event_1');
    expect(last[1]).toEqual({
      search: 'ada@example.com',
      status: 'CONTACTED',
      page: 1,
      pageSize: 50,
    });
  });

  it('shows a saved name and drops a row the current status filter excludes', async () => {
    const detail = {
      id: 'p1',
      eventId: 'event_1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: null,
      interests: ['check-in'],
      availability: '',
      skills: '',
      otherHelp: '',
      internalNotes: '',
      status: 'INTERESTED' as const,
      statusUpdatedAt: null,
      statusUpdatedById: null,
      createdAt: '2027-06-01T00:00:00.000Z',
      updatedAt: '2027-06-01T00:00:00.000Z',
      grants: [],
      acceptances: [],
    };
    let excludeInterested = false;
    list.mockImplementation(async (_eventId: string, query: { status?: string }) => {
      if (query.status === 'INTERESTED' && excludeInterested) {
        return {
          ok: true,
          value: { page: 1, pageSize: 50, total: 0, profiles: [] },
        };
      }
      if (query.status === 'CONTACTED') {
        return {
          ok: true,
          value: {
            page: 1,
            pageSize: 50,
            total: 1,
            profiles: [{ ...roster.profiles[0], name: 'Ada Byron', status: 'CONTACTED' }],
          },
        };
      }
      return { ok: true, value: roster };
    });
    getProfile.mockResolvedValue({ ok: true, value: detail });
    updateProfile.mockResolvedValue({
      ok: true,
      value: { ...detail, name: 'Ada Byron' },
    });
    setStatus.mockResolvedValue({
      ok: true,
      value: { ...detail, name: 'Ada Byron', status: 'CONTACTED' },
    });

    renderRoster();
    fireEvent.change(screen.getByLabelText('Roster status'), {
      target: { value: 'INTERESTED' },
    });
    await waitFor(() => expect(list).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Open profile for Ada Lovelace' }));
    await waitFor(() => expect(screen.getByLabelText('Name')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada Byron' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(document.body.textContent).toContain('Profile saved.'));
    fireEvent.change(screen.getByLabelText('Profile status'), {
      target: { value: 'CONTACTED' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }));
    await waitFor(() => expect(document.body.textContent).toContain('Status updated.'));

    const callsBeforeClose = list.mock.calls.length;
    excludeInterested = true;
    fireEvent.click(screen.getByRole('button', { name: 'Close profile' }));
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(callsBeforeClose));
    expect(list.mock.calls.at(-1)?.[1]).toEqual({
      status: 'INTERESTED',
      page: 1,
      pageSize: 50,
    });
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        'No volunteer interest profiles match these filters.',
      ),
    );
    expect(screen.queryByRole('button', { name: 'Open profile for Ada Lovelace' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Ada Byron' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Roster status'), {
      target: { value: 'CONTACTED' },
    });
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Ada Byron' })).toBeTruthy(),
    );
    expect(document.body.textContent).toContain('Contacted. Interests:');
  });
});
