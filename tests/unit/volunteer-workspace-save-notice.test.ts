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

const save = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
  notFound: vi.fn(),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('../../src/app/(admin)/organizer/events/[slug]/volunteers/actions', () => ({
  createVolunteerNeedAction: vi.fn(),
  updateVolunteerNeedAction: vi.fn(),
  deleteVolunteerNeedAction: vi.fn(),
  updateVolunteerSignupStatusAction: vi.fn(),
}));

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/volunteers/program-actions',
  () => ({
    saveVolunteerProgramAction: save,
    listVolunteerRosterAction: vi.fn(),
    exportVolunteerRosterAction: vi.fn(),
    getOrganizerVolunteerProfileAction: vi.fn(),
    updateOrganizerVolunteerProfileAction: vi.fn(),
    setVolunteerProfileStatusAction: vi.fn(),
    grantVolunteerBenefitAction: vi.fn(),
    setVolunteerBenefitStatusAction: vi.fn(),
    approveVolunteerWaiverVersionAction: vi.fn(),
    createVolunteerWaiverDraftAction: vi.fn(),
    getOrganizerVolunteerProgramAction: vi.fn(),
    selectCurrentVolunteerWaiverVersionAction: vi.fn(),
  }),
);

import VolunteersWorkspace from '../../src/app/(admin)/organizer/events/[slug]/volunteers/volunteers-workspace';

function program(
  overrides: Partial<ClientOrganizerVolunteerProgram> = {},
): ClientOrganizerVolunteerProgram {
  return {
    enabled: false,
    signupOpen: false,
    deadline: null,
    intro: '',
    eligibility: '',
    interests: [],
    benefits: [],
    waiverRequired: false,
    currentWaiverVersionId: null,
    persisted: true,
    versions: [],
    ...overrides,
  };
}

beforeEach(() => {
  save.mockReset();
});

describe('volunteer settings save confirmation', () => {
  it('keeps the saved confirmation after the settings form remounts', async () => {
    save.mockImplementation(async (_eventId: string, payload: { intro: string }) => ({
      ok: true,
      value: program({ intro: payload.intro, persisted: true }),
    }));
    render(
      createElement(VolunteersWorkspace, {
        eventId: 'event_1',
        slug: 'summit',
        eventName: 'Summit',
        timeZone: 'America/New_York',
        needs: [],
        demoPreview: false,
        program: program(),
        roster: { page: 1, pageSize: 50, total: 0, profiles: [] },
        loadError: null,
        rosterError: null,
      }),
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Program settings' }));
    fireEvent.change(screen.getByLabelText('Introduction'), {
      target: { value: 'Saved intro' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save program settings' }));

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Program settings saved.'),
    );
    expect((screen.getByLabelText('Introduction') as HTMLTextAreaElement).value).toBe(
      'Saved intro',
    );
  });
});
