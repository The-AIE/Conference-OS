/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  boundTalkSession,
  sessionBoundToTalk,
} from '@/lib/speaker-talk-identity';

const talk = {
  eventId: 'event-a',
  sessionId: 'sess-ada',
  talkTitle: 'Notes on the engine',
  firstName: 'Ada',
  lastName: 'Lovelace',
  clerkUserId: 'user-ada',
};

const session = {
  id: 'sess-ada',
  eventId: 'event-a',
  title: 'Notes on the engine',
  speakerName: 'Ada Lovelace',
  speakerClerkUserId: 'user-ada',
};

describe('sessionBoundToTalk (#818)', () => {
  it('binds a same-event session that still names this presenter', () => {
    expect(sessionBoundToTalk(talk, session)).toBe(true);
    expect(boundTalkSession(talk, session)).toBe(session);
  });

  it('rejects a same-event session for a different presenter', () => {
    const mislinked = {
      id: 'sess-grace',
      eventId: 'event-a',
      title: 'Compiler notes',
      speakerName: 'Grace Hopper',
      speakerClerkUserId: 'user-grace',
    };
    expect(sessionBoundToTalk(talk, mislinked)).toBe(false);
    expect(boundTalkSession(talk, mislinked)).toBeNull();
  });

  it('rejects a session from another event even when the speaker name matches', () => {
    expect(
      sessionBoundToTalk(talk, { ...session, eventId: 'event-b' }),
    ).toBe(false);
  });

  it('unbinds a reused session after presenter replacement', () => {
    expect(
      sessionBoundToTalk(talk, {
        id: 'sess-ada',
        eventId: 'event-a',
        title: 'Notes on the engine',
        speakerName: 'Replacement Person',
        speakerClerkUserId: null,
      }),
    ).toBe(false);
  });

  it('keeps a linked account bound after an organizer rename', () => {
    expect(
      sessionBoundToTalk(talk, {
        id: 'sess-ada',
        eventId: 'event-a',
        title: 'Notes on the engine',
        speakerName: 'Ada L.',
        speakerClerkUserId: 'user-ada',
      }),
    ).toBe(true);
  });

  it('keeps a linked session bound after an organizer retitles it', () => {
    expect(
      sessionBoundToTalk(talk, {
        ...session,
        title: 'A later program title',
      }),
    ).toBe(true);
  });

  it('rejects a same-presenter session whose stored id is a different talk', () => {
    expect(
      sessionBoundToTalk(talk, {
        ...session,
        id: 'sess-other',
      }),
    ).toBe(false);
  });

  it('rebinds after unlink and a correct relink', () => {
    expect(sessionBoundToTalk(talk, null)).toBe(false);
    expect(
      sessionBoundToTalk(
        { ...talk, clerkUserId: null },
        {
          id: 'sess-ada',
          eventId: 'event-a',
          title: 'Notes on the engine',
          speakerName: 'Ada Lovelace',
          speakerClerkUserId: null,
        },
      ),
    ).toBe(true);
  });
});
