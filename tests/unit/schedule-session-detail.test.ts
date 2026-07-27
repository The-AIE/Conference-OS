/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  resolveSessionSpeakers,
  sessionDayKey,
  sessionDayLabel,
} from '../../src/app/(public)/events/[eventSlug]/schedule/session-detail';

describe('schedule session day formatting', () => {
  it('uses the event timezone for breadcrumb labels and anchors', () => {
    const startTime = '2027-03-22T02:30:00.000Z';

    expect(sessionDayKey(startTime, 'America/New_York')).toBe('2027-03-21');
    expect(sessionDayLabel(startTime, 'America/New_York')).toBe('Sunday, March 21');
  });
});

describe('resolveSessionSpeakers', () => {
  it('prefers multi-speaker rows with their own photos', () => {
    const speakers = resolveSessionSpeakers({
      speakerName: 'Primary Only',
      speakerTitle: 'CTO',
      speakerCompany: 'Acme',
      speakerPhoto: '/avatars/primary.webp',
      speakers: [
        {
          name: 'Ada Lovelace',
          title: 'Mathematician',
          company: 'Analytical Engines',
          imageUrl: '/avatars/space-jam/ada.webp',
          displayOrder: 1,
        },
        {
          name: 'Grace Hopper',
          title: 'Rear Admiral',
          company: 'USN',
          imageUrl: '/avatars/space-jam/grace.webp',
          displayOrder: 0,
        },
      ],
    });

    expect(speakers.map((s) => s.name)).toEqual(['Grace Hopper', 'Ada Lovelace']);
    expect(speakers[0]?.imageUrl).toBe('/avatars/space-jam/grace.webp');
    expect(speakers[1]?.imageUrl).toBe('/avatars/space-jam/ada.webp');
  });

  it('falls back to primary Session.speaker* fields with speakerPhoto', () => {
    const speakers = resolveSessionSpeakers({
      speakerName: 'Dr. Nebula Vex',
      speakerTitle: 'Chief Astrogator',
      speakerCompany: 'Orbital Labs',
      speakerPhoto: '/avatars/space-jam/dr-nebula-vex.webp',
      speakers: [],
    });

    expect(speakers).toEqual([
      {
        name: 'Dr. Nebula Vex',
        title: 'Chief Astrogator',
        company: 'Orbital Labs',
        imageUrl: '/avatars/space-jam/dr-nebula-vex.webp',
        displayOrder: 0,
      },
    ]);
  });

  it('returns empty when no speaker is set', () => {
    expect(
      resolveSessionSpeakers({
        speakerName: null,
        speakerTitle: null,
        speakerCompany: null,
        speakerPhoto: null,
        speakers: [],
      })
    ).toEqual([]);
  });

  it('treats blank image URLs as missing (initials fallback path)', () => {
    const speakers = resolveSessionSpeakers({
      speakerName: 'No Photo',
      speakerTitle: null,
      speakerCompany: null,
      speakerPhoto: '   ',
      speakers: [
        {
          name: 'Blank Row',
          title: null,
          company: null,
          imageUrl: '  ',
          displayOrder: 0,
        },
      ],
    });

    expect(speakers).toHaveLength(1);
    expect(speakers[0]?.name).toBe('Blank Row');
    expect(speakers[0]?.imageUrl).toBeNull();
  });
});
