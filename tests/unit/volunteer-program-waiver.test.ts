/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '../helpers/component-render';
import type { ClientOrganizerVolunteerProgram } from '../../src/app/(admin)/organizer/events/[slug]/volunteers/program-actions';

const drafts = vi.hoisted(() => vi.fn());
const approve = vi.hoisted(() => vi.fn());
const selectCurrent = vi.hoisted(() => vi.fn());
const reload = vi.hoisted(() => vi.fn());

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/volunteers/program-actions',
  () => ({
    createVolunteerWaiverDraftAction: drafts,
    approveVolunteerWaiverVersionAction: approve,
    selectCurrentVolunteerWaiverVersionAction: selectCurrent,
    getOrganizerVolunteerProgramAction: reload,
  }),
);

import ProgramWaiverPanel from '../../src/app/(admin)/organizer/events/[slug]/volunteers/program-waiver-panel';

const program: ClientOrganizerVolunteerProgram = {
  enabled: true,
  signupOpen: true,
  deadline: null,
  intro: '',
  eligibility: '',
  interests: [],
  benefits: [],
  waiverRequired: false,
  currentWaiverVersionId: 'ver_approved',
  persisted: true,
  versions: [
    {
      id: 'ver_approved',
      version: 1,
      text: 'Approved current wording',
      textSha256: 'aaa',
      createdById: 'organizer_1',
      createdAt: '2027-01-01T00:00:00.000Z',
      approvedAt: '2027-01-02T00:00:00.000Z',
      approvedById: 'organizer_1',
    },
    {
      id: 'ver_draft',
      version: 2,
      text: 'Unapproved draft wording',
      textSha256: 'bbb',
      createdById: 'organizer_1',
      createdAt: '2027-02-01T00:00:00.000Z',
      approvedAt: null,
      approvedById: null,
    },
  ],
};

beforeEach(() => {
  drafts.mockReset();
  approve.mockReset();
  selectCurrent.mockReset();
  reload.mockReset();
  reload.mockResolvedValue({ ok: true, value: program });
});

describe('waiver panel', () => {
  it('starts from an empty editor and does not approve or select on save', async () => {
    drafts.mockResolvedValue({
      ok: true,
      value: { id: 'ver_new', version: 3 },
    });
    render(
      createElement(ProgramWaiverPanel, {
        eventId: 'event_1',
        timeZone: 'America/New_York',
        program,
        onProgram: () => undefined,
      }),
    );

    const editor = screen.getByLabelText('New waiver draft') as HTMLTextAreaElement;
    expect(editor.value).toBe('');
    expect(document.body.textContent).toContain('Approved current wording');
    expect(document.body.textContent).toContain('Unapproved draft wording');
    expect(screen.queryByRole('button', { name: 'Make version 2 current' })).toBeNull();
    expect(
      (screen.getByRole('button', { name: 'Approve version 2' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.change(editor, { target: { value: 'Fixture draft only' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save as new draft' }));

    await waitFor(() => expect(drafts).toHaveBeenCalledWith('event_1', { text: 'Fixture draft only' }));
    expect(approve).not.toHaveBeenCalled();
    expect(selectCurrent).not.toHaveBeenCalled();
    expect((screen.getByLabelText('New waiver draft') as HTMLTextAreaElement).value).toBe('');
    expect(document.body.textContent).toContain('Approved current wording');
  });

  it('requires a separate attestation before approval', async () => {
    approve.mockResolvedValue({ ok: true, value: { id: 'ver_draft' } });
    render(
      createElement(ProgramWaiverPanel, {
        eventId: 'event_1',
        timeZone: 'America/New_York',
        program,
        onProgram: () => undefined,
      }),
    );

    const attestation = screen.getByRole('checkbox', {
      name: /I attest that I am authorized/,
    }) as HTMLInputElement;
    expect(attestation.checked).toBe(false);
    fireEvent.click(attestation);
    fireEvent.click(screen.getByRole('button', { name: 'Approve version 2' }));

    await waitFor(() => expect(approve).toHaveBeenCalledWith('event_1', 'ver_draft'));
    expect(document.body.textContent).toContain('not a legal conclusion');
  });

  it('focuses a rejected draft again and keeps the editor text', async () => {
    drafts.mockResolvedValue({
      ok: false,
      code: 'conflict',
      message: 'The draft could not be saved.',
    });
    render(
      createElement(ProgramWaiverPanel, {
        eventId: 'event_1',
        timeZone: 'America/New_York',
        program,
        onProgram: () => undefined,
      }),
    );

    const editor = screen.getByLabelText('New waiver draft') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'Fixture draft only' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save as new draft' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('The draft could not be saved.');
    expect(document.activeElement).toBe(alert.parentElement);
    expect(editor.value).toBe('Fixture draft only');

    editor.focus();
    fireEvent.click(screen.getByRole('button', { name: 'Save as new draft' }));
    await waitFor(() => {
      const again = screen.getByRole('alert');
      expect(again.textContent).toContain('The draft could not be saved.');
      expect(document.activeElement).toBe(again.parentElement);
    });
    expect(drafts).toHaveBeenCalledTimes(2);
    expect(editor.value).toBe('Fixture draft only');
    expect(approve).not.toHaveBeenCalled();
  });
});
