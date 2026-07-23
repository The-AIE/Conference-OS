/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  formatAgendaSpeakerLabel,
  groupAgendaByDay,
  projectAgendaItems,
  type AgendaSessionInput,
} from '../../src/lib/my-agenda';

function row(
  overrides: Partial<AgendaSessionInput> & {
    signupId: string;
    status: string;
    title: string;
    startTime: string;
  }
): AgendaSessionInput {
  return {
    signupId: overrides.signupId,
    status: overrides.status,
    session: {
      id: overrides.session?.id ?? `sess-${overrides.signupId}`,
      title: overrides.title,
      startTime: overrides.startTime,
      endTime: overrides.session?.endTime ?? overrides.startTime,
      sessionType: overrides.session?.sessionType ?? 'TALK',
      speakerName: overrides.session?.speakerName ?? null,
      room: overrides.session?.room ?? null,
      track: overrides.session?.track ?? null,
      speakers: overrides.session?.speakers ?? [],
    },
  };
}

describe('formatAgendaSpeakerLabel', () => {
  it('prefers multi-speaker rows ordered by displayOrder', () => {
    expect(
      formatAgendaSpeakerLabel({
        speakerName: 'Legacy Name',
        speakers: [
          { name: 'Bob', displayOrder: 2 },
          { name: 'Ada', displayOrder: 1 },
        ],
      })
    ).toBe('Ada, Bob');
  });

  it('falls back to legacy speakerName', () => {
    expect(
      formatAgendaSpeakerLabel({
        speakerName: '  Solo Speaker  ',
        speakers: [],
      })
    ).toBe('Solo Speaker');
  });

  it('returns null when no speakers', () => {
    expect(
      formatAgendaSpeakerLabel({ speakerName: null, speakers: [] })
    ).toBeNull();
  });
});

describe('projectAgendaItems', () => {
  it('filters to active statuses and sorts by start time', () => {
    const items = projectAgendaItems([
      row({
        signupId: 'b',
        status: 'SIGNED_UP',
        title: 'Later',
        startTime: '2026-09-12T16:00:00.000Z',
      }),
      row({
        signupId: 'a',
        status: 'WAITLISTED',
        title: 'Earlier',
        startTime: '2026-09-12T14:00:00.000Z',
        session: {
          id: 's-a',
          title: 'Earlier',
          startTime: '2026-09-12T14:00:00.000Z',
          endTime: '2026-09-12T15:00:00.000Z',
          sessionType: 'WORKSHOP',
          speakerName: 'Ada',
          room: { name: 'Room A' },
          track: { name: 'Build', color: '#307fe2' },
          speakers: [],
        },
      }),
      row({
        signupId: 'c',
        status: 'CANCELLED',
        title: 'Gone',
        startTime: '2026-09-12T10:00:00.000Z',
      }),
    ]);

    expect(items.map((i) => i.signupId)).toEqual(['a', 'b']);
    expect(items[0]?.status).toBe('WAITLISTED');
    expect(items[0]?.roomName).toBe('Room A');
    expect(items[0]?.speakerLabel).toBe('Ada');
    expect(items[0]?.trackName).toBe('Build');
  });
});

describe('groupAgendaByDay', () => {
  it('groups sorted items by local calendar day', () => {
    const items = projectAgendaItems([
      row({
        signupId: '1',
        status: 'SIGNED_UP',
        title: 'Morning',
        startTime: '2026-09-12T14:00:00.000Z', // 10:00 EDT
      }),
      row({
        signupId: '2',
        status: 'SIGNED_UP',
        title: 'Next day',
        startTime: '2026-09-13T14:00:00.000Z',
      }),
    ]);
    const days = groupAgendaByDay(items, 'America/New_York');
    expect(days).toHaveLength(2);
    expect(days[0]?.items).toHaveLength(1);
    expect(days[0]?.items[0]?.title).toBe('Morning');
    expect(days[1]?.items[0]?.title).toBe('Next day');
    expect(days[0]?.dayLabel).toMatch(/September/);
  });
});
