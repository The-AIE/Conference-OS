/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  directorySpeakerIdentities,
  peopleOnSession,
} from '@/lib/public-speaker-people';

// An organizer-built panel: the flat speaker* fields are the moderator, and the
// rows are the full lineup with the moderator first.
const panel = {
  speakerName: 'Ada Lovelace',
  speakerTitle: 'Moderator',
  speakerCompany: 'Analytical Engines',
  speakerBio: 'Ada bio',
  speakerPhoto: 'https://cdn.example.com/ada.jpg',
  speakerXHandle: 'ada',
  speakerLinkedin: 'https://linkedin.example/ada',
  cfpSubmission: { jobTitle: 'CFP Title', organization: 'CFP Org' },
  speakers: [
    { name: 'Ada Lovelace', displayOrder: 0 },
    { name: 'Grace Hopper', displayOrder: 1, company: 'US Navy' },
  ],
};

describe('panelists do not borrow the moderator profile', () => {
  it("leaves a panelist's blank fields blank and keeps the moderator's own", () => {
    const [ada, grace] = peopleOnSession(panel);
    expect(ada).toMatchObject({
      name: 'Ada Lovelace',
      photo: 'https://cdn.example.com/ada.jpg',
      jobTitle: 'Moderator',
      company: 'Analytical Engines',
      bio: 'Ada bio',
      xHandle: 'ada',
    });
    expect(grace).toEqual({
      name: 'Grace Hopper',
      photo: null,
      company: 'US Navy',
      jobTitle: null,
      bio: null,
      linkedinUrl: null,
      xHandle: null,
      clerkUserId: null,
    });
  });

  it("doesn't put the moderator's photo or CFP details on a panelist's directory card", () => {
    expect(directorySpeakerIdentities(panel)).toEqual([
      {
        name: 'Ada Lovelace',
        photo: 'https://cdn.example.com/ada.jpg',
        jobTitle: 'Moderator',
        organization: 'Analytical Engines',
        clerkUserId: null,
      },
      {
        name: 'Grace Hopper',
        photo: null,
        jobTitle: null,
        organization: 'US Navy',
        clerkUserId: null,
      },
    ]);
  });

  it('still shares session-level fields when the flat name is a combined label (#2258)', () => {
    const [, divya] = peopleOnSession({
      speakerName: 'Achin Gupta & Divya Mahajan',
      speakerPhoto: 'https://images.example.com/session.png',
      speakers: [
        { name: 'Achin Gupta', displayOrder: 0, imageUrl: 'https://images.example.com/achin.png' },
        { name: 'Divya Mahajan', displayOrder: 1 },
      ],
    });
    expect(divya?.photo).toBe('https://images.example.com/session.png');
  });
});
