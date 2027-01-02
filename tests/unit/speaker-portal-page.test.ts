/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSpeakerSuccessChecklist } from '@/lib/success-checklists';

const mocks = vi.hoisted(() => ({
  requirePageActor: vi.fn(),
  loadSpeakerPortalTalks: vi.fn(),
  loadSpeakerSubmissions: vi.fn(),
  loadSpeakerSessionEditLinks: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  requirePageActor: mocks.requirePageActor,
}));

vi.mock('@/lib/speaker-submissions', () => ({
  loadSpeakerSubmissions: mocks.loadSpeakerSubmissions,
}));

vi.mock('@/lib/speaker-portal', () => ({
  loadSpeakerPortalTalks: mocks.loadSpeakerPortalTalks,
}));

vi.mock('@/lib/speaker-session-edit', () => ({
  loadSpeakerSessionEditLinks: mocks.loadSpeakerSessionEditLinks,
}));

vi.mock('@/app/(public)/speaker/headshot-uploader', () => ({
  SpeakerHeadshotUploader: (props: {
    submissionId: string;
    talkTitle: string;
    photoUrl: string | null;
  }) =>
    createElement('div', {
      'data-headshot': `${props.submissionId}|${props.talkTitle}|${props.photoUrl ?? ''}`,
    }),
}));

import SpeakerPage from '@/app/(public)/speaker/page';

const actor = {
  id: 'user-ada',
  email: 'ada@example.com',
  verifiedEmails: ['ada@example.com'],
  firstName: 'Ada',
  lastName: 'Lovelace',
  imageUrl: null,
  role: 'attendee',
};

function talk(id: string, eventName: string, title: string, status: string) {
  return {
    id,
    talkTitle: title,
    status,
    photoUrl: `https://cdn.example/${id}.jpg`,
    event: { name: eventName, slug: eventName.toLowerCase().replace(/\s+/g, '-') },
    invitation:
      status === 'ACCEPTED'
        ? { state: 'pending' as const, deadline: new Date('2027-03-15T12:00:00.000Z'), reminder: null }
        : { state: 'inactive' as const },
    responsePath: `/speaker/respond/${id}`,
    canRespond: status === 'ACCEPTED',
    responseBlockedReason: null,
    checklist: buildSpeakerSuccessChecklist({
      eventSlug: 'harbor-forum',
      cfp: {
        status,
        bio: 'Bio',
        photoUrl: `https://cdn.example/${id}.jpg`,
        slidesUrl: null,
        avNeeds: null,
        sessionId: null,
      },
      session: null,
    }),
  };
}

describe('speaker portal page (#818)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requirePageActor.mockResolvedValue(actor);
    mocks.loadSpeakerSubmissions.mockResolvedValue({ rows: [], partial: false });
    mocks.loadSpeakerSessionEditLinks.mockResolvedValue([]);
  });

  it('lists editable and read-only proposals without giving them talk controls', async () => {
    mocks.loadSpeakerPortalTalks.mockResolvedValue([]);
    mocks.loadSpeakerSubmissions.mockResolvedValue({ partial: false, rows: [
      { id: 'a', eventName: 'Orbital Summit', talkTitle: 'Flight systems', status: 'UNDER_REVIEW', editBlockReason: null },
      { id: 'b', eventName: 'Harbor Forum', talkTitle: 'Lighthouse optics', status: 'SUBMITTED',
        editBlockReason: 'CFP submission deadline has passed' },
      { id: 'c', eventName: 'Harbor Forum', talkTitle: 'Signal lamps', status: 'WITHDRAWN',
        editBlockReason: 'Only proposals awaiting a decision can be edited.' },
    ] });
    const markup = renderToStaticMarkup(await SpeakerPage());
    expect(mocks.loadSpeakerSubmissions).toHaveBeenCalledWith(actor);
    for (const text of ['Your submissions', 'Orbital Summit', 'Flight systems', 'Under Review',
      'Edit proposal', 'Harbor Forum', 'Lighthouse optics', 'Read-only', 'CFP submission deadline has passed',
      'Signal lamps', 'Withdrawn']) expect(markup).toContain(text);
    expect(markup).not.toContain('You declined');
    expect(markup).toContain('href="/speaker/submissions/a/edit"');
    expect(markup).not.toMatch(/submissions\/[bc]\/edit/);
    expect(markup).not.toContain('data-headshot');
    expect(markup).not.toContain('Review invitation');
    expect(markup).not.toContain('speaker-checklist-');
  });

  it('keeps the invitation, checklist and headshot available if the proposal list fails', async () => {
    mocks.loadSpeakerPortalTalks.mockResolvedValue([talk('live', 'Summit', 'Solar power', 'ACCEPTED')]);
    mocks.loadSpeakerSubmissions.mockRejectedValueOnce(new Error('private database detail'));
    const markup = renderToStaticMarkup(await SpeakerPage());
    for (const text of ['Could not load your submissions', 'Review invitation', 'speaker-checklist-live',
      'data-headshot="live|Solar power']) expect(markup).toContain(text);
    expect(markup).not.toMatch(/private database detail|No submissions found/);
  });

  it.each([true, false])('warns on a partial email lookup with linked proposals present = %s', async hasRows => {
    mocks.loadSpeakerPortalTalks.mockResolvedValue([]);
    mocks.loadSpeakerSubmissions.mockResolvedValue({
      partial: true,
      rows: hasRows ? [{ id: 'a', eventName: 'Summit', talkTitle: 'Solar power', status: 'SUBMITTED' }] : [],
    });
    const markup = renderToStaticMarkup(await SpeakerPage());
    expect(markup).toContain('Could not check for unclaimed submissions');
    expect(markup.includes('Solar power')).toBe(hasRows);
    expect(markup).not.toMatch(/No submissions found|No accepted or confirmed talks are available/);
  });

  it('renders every talk with event, status, deadline, checklist, and headshot', async () => {
    mocks.loadSpeakerPortalTalks.mockResolvedValue([
      talk('talk-a', 'Harbor Forum', 'Harbor keynote', 'CONFIRMED'),
      talk('talk-b', 'Orbital Summit', 'Orbital workshop', 'ACCEPTED'),
    ]);

    const markup = renderToStaticMarkup(await SpeakerPage());
    expect(mocks.requirePageActor).toHaveBeenCalledWith('/speaker');
    expect(mocks.loadSpeakerPortalTalks).toHaveBeenCalledWith(actor);
    expect(markup).toContain('Harbor Forum');
    expect(markup).toContain('Orbital Summit');
    expect(markup).toContain('Harbor keynote');
    expect(markup).toContain('Orbital workshop');
    expect(markup).toContain('Status: Confirmed');
    expect(markup).toContain('Status: Accepted');
    expect(markup).toContain('Please respond by');
    expect(markup).toContain('Review invitation');
    expect(markup).toContain('data-headshot="talk-a|Harbor keynote|https://cdn.example/talk-a.jpg"');
    expect(markup).toContain('data-headshot="talk-b|Orbital workshop|https://cdn.example/talk-b.jpg"');
    expect(markup).toContain('speaker-checklist-talk-a');
    expect(markup).toContain('speaker-checklist-talk-b');
    expect(markup).toContain('Opening this page does not');
    expect(markup).not.toContain('Edit session');
  });

  it('offers session editing after the CFP cutoff for owned and co-presented talks', async () => {
    mocks.loadSpeakerPortalTalks.mockResolvedValue([
      talk('talk-a', 'Harbor Forum', 'Harbor keynote', 'CONFIRMED'),
    ]);
    mocks.loadSpeakerSessionEditLinks.mockResolvedValue([
      { id: 'talk-a', talkTitle: 'Harbor keynote', status: 'CONFIRMED',
        eventName: 'Harbor Forum', canEdit: true, reason: null, ownedTalk: true },
      { id: 'talk-c', talkTitle: 'Shared workshop', status: 'ACCEPTED',
        eventName: 'Harbor Forum', canEdit: true, reason: null, ownedTalk: false },
    ]);
    const markup = renderToStaticMarkup(await SpeakerPage());
    expect(markup).toContain('href="/speaker/sessions/talk-a/edit"');
    expect(markup).toContain('Sessions you co-present');
    expect(markup).toContain('Shared workshop');
    expect(markup).toContain('href="/speaker/sessions/talk-c/edit"');
  });

  it('explains a demo invitation without asking the speaker to verify email', async () => {
    mocks.loadSpeakerPortalTalks.mockResolvedValue([
      {
        ...talk('talk-demo', 'Harbor Forum', 'Demo workshop', 'ACCEPTED'),
        canRespond: false,
        responseBlockedReason: 'demo',
      },
    ]);
    const markup = renderToStaticMarkup(await SpeakerPage());
    expect(markup).toContain('Demo events do not accept invitation responses.');
    expect(markup).not.toContain('Verify the invited email');
    expect(markup).not.toContain('Review invitation');
  });

  it('asks the speaker to contact the organizer after the event has started', async () => {
    mocks.loadSpeakerPortalTalks.mockResolvedValue([
      {
        ...talk('talk-started', 'Harbor Forum', 'Started workshop', 'ACCEPTED'),
        invitation: { state: 'inactive' as const },
        canRespond: false,
      },
    ]);
    const markup = renderToStaticMarkup(await SpeakerPage());
    expect(markup).toContain('Please contact the organizer about this invitation.');
    expect(markup).not.toContain('Please respond by');
    expect(markup).not.toContain('Review invitation');
  });

  it('shows the expired invitation deadline beside the organizer guidance', async () => {
    const deadline = new Date('2027-03-08T12:00:00.000Z');
    mocks.loadSpeakerPortalTalks.mockResolvedValue([
      {
        ...talk('talk-expired', 'Harbor Forum', 'Expired workshop', 'ACCEPTED'),
        invitation: { state: 'overdue' as const, deadline },
        canRespond: false,
      },
    ]);
    const markup = renderToStaticMarkup(await SpeakerPage());
    expect(markup).toContain(`The response deadline of ${deadline.toUTCString()} has passed.`);
    expect(markup).not.toContain('Review invitation');
  });

  it('shows an empty state for an unrelated account', async () => {
    mocks.loadSpeakerPortalTalks.mockResolvedValue([]);
    const markup = renderToStaticMarkup(await SpeakerPage());
    expect(markup).toContain('No accepted or confirmed talks are available for this account.');
    expect(markup).toContain('No submissions found for this account.');
    expect(markup).not.toContain('Could not check');
    expect(markup).not.toContain('Review invitation');
  });
});
