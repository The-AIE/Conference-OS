/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import {
  speakerInvitationState,
  speakerResponsePath,
  submissionIdFromSpeakerResponseUrl,
} from '@/lib/speaker-invitation';

const sentAt = new Date('2027-03-12T14:00:00Z');
const pending = { sentAt, status: 'SENT', submissionStatus: 'ACCEPTED' };
const day = 86_400_000;
const after = (elapsed: number) => new Date(sentAt.getTime() + elapsed);

describe('speaker invitation window', () => {
  it.each([[0,null],[3*day-1,null],[3*day,3],[4*day,null],[6*day-1,null],[6*day,6],[7*day-1,6]] as const)(
    'selects one reminder at %i elapsed milliseconds', (offset, reminder) => {
      expect(speakerInvitationState(pending, after(offset))).toEqual({
        state:'pending', reminder, deadline:new Date('2027-03-19T14:00:00Z'),
      });
    });
  it.each([null, new Date(NaN), after(1)])('rejects a missing, invalid or future send time %s', start => {
    expect(speakerInvitationState({...pending,sentAt:start}, sentAt)).toEqual({state:'inactive'});
  });
  it.each(['DELIVERED','OPENED','CLICKED'])('keeps the original deadline after %s', status => {
    expect(speakerInvitationState({...pending,status},after(6*day))).toEqual({state:'pending',deadline:after(7*day),reminder:6});
  });
  it('never confirms a silent speaker', () => {
    expect(speakerInvitationState(pending, after(7*day))).toEqual({state:'overdue', deadline:after(7*day)});
  });
  it.each(['CONFIRMED','WITHDRAWN','DECLINED','WAITLISTED'])('stops on %s', submissionStatus => {
    expect(speakerInvitationState({...pending, submissionStatus},after(6*day))).toEqual({state:'inactive'});
  });
  it.each(['FAILED','PENDING'])('never starts from %s', status => {
    expect(speakerInvitationState({...pending,status},after(3*day))).toEqual({state:'inactive'});
  });
  it('keeps a post-send bounce pending at day 3 with no reminder', () => {
    expect(speakerInvitationState({...pending,status:'BOUNCED'},after(3*day))).toEqual({
      state:'pending', deadline:after(7*day), reminder:null,
    });
  });
  it('keeps a post-send bounce pending at day 6 with no reminder', () => {
    expect(speakerInvitationState({...pending,status:'BOUNCED'},after(6*day))).toEqual({
      state:'pending', deadline:after(7*day), reminder:null,
    });
  });
  it('marks a post-send bounce overdue at day 7', () => {
    expect(speakerInvitationState({...pending,status:'BOUNCED'},after(7*day))).toEqual({
      state:'overdue', deadline:after(7*day),
    });
  });
  it('never starts from BOUNCED', () => {
    for (const start of [null, new Date(NaN), after(1)]) {
      expect(speakerInvitationState({...pending,status:'BOUNCED',sentAt:start}, sentAt)).toEqual({state:'inactive'});
    }
  });
  it('stays inactive when a bounced acceptance is withdrawn', () => {
    expect(speakerInvitationState({...pending,status:'BOUNCED',submissionStatus:'WITHDRAWN'},after(6*day))).toEqual({state:'inactive'});
  });
  it('builds a talk-specific response path and reads the submission id back', () => {
    expect(speakerResponsePath('talk 1')).toBe('/speaker/respond/talk%201');
    expect(submissionIdFromSpeakerResponseUrl('https://events.example/speaker/respond/talk%201')).toBe('talk 1');
    expect(submissionIdFromSpeakerResponseUrl('/speaker/respond/talk%201?utm=mail')).toBe('talk 1');
    expect(submissionIdFromSpeakerResponseUrl('https://events.example/speaker')).toBeNull();
  });
});
