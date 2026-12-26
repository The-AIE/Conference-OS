/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { scoreCfpSubmission } from '@/app/(public)/events/[eventSlug]/cfp/actions';
import Organizer from '@/app/(admin)/organizer/events/[slug]/cfp/review/page';
import Reviewer from '@/app/(public)/reviewer/page';
import EventReviewer from '@/app/(public)/events/[eventSlug]/reviewer/page';

const state = vi.hoisted(() => ({ client: undefined as unknown, viewer: '' }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
vi.mock('@/lib/auth', () => ({
  isClerkConfigured: true,
  requireAuth: async () => state.viewer,
  requireAdminOrDemoEvent: async () => ({ mode: 'admin' }),
  getCurrentUser: async () => ({ id: state.viewer, role: 'reviewer' }),
}));
vi.mock('@/lib/cfp-reviewer-access', () => ({
  getEventCfpReviewerAccess: async () => ({ role: 'reviewer', via: 'magic', clerkUserId: state.viewer }),
}));

describeWithPostgres('Blind CFP review edit indicators (#865)', getDb => {
  it('scopes the latest speaker edit to the proposal and compares only the viewer’s first score', async () => {
    const db = getDb().client;
    state.client = db;
    const start = new Date('2027-06-10T10:00:00Z');
    const end = new Date('2027-06-10T15:00:00Z');
    const createEvent = () => db.event.create({ data: {
      slug: randomUUID(), name: 'Engineering Summit', startDate: start, endDate: end,
      timezone: 'America/New_York',
    } });
    const event = await createEvent();
    const other = await createEvent();
    const proposal = {
      createdAt: new Date('2027-03-04T15:00:00Z'),
      firstName: 'Private', lastName: 'Speaker', email: 'hidden@example.test', bio: 'Private bio',
      talkTitle: 'Building a reliable event stream', talkFormat: 'SESSION', talkLevel: 'INTERMEDIATE',
      trackPreference: 'Engineering',
      talkAbstract: 'Walk through a message retry from failure to recovery, then compare the tradeoffs of three delivery guarantees.',
    } as const;
    const submission = await db.cfpSubmission.create({ data: { ...proposal, eventId: event.id } });
    const foreign = await db.cfpSubmission.create({ data: {
      ...proposal, eventId: other.id, talkTitle: 'Other event',
    } });
    const before = new Date('2027-03-08T17:00:00Z');
    const edit = new Date('2027-03-09T18:35:00Z');
    const after = new Date('2027-03-10T18:00:00Z');
    const audit = {
      actorType: 'HUMAN', actorId: 'private-author', action: 'CFP_SPEAKER_EDIT',
      entityType: 'cfp_submission', entityId: submission.id, createdAt: after,
      diff: { changedFields: ['private-detail'] },
    } as const;
    await db.auditLog.createMany({ data: [
      { ...audit, action: 'CFP_STATUS_CHANGE' },
      { ...audit, entityType: 'other' },
      { ...audit, entityId: foreign.id },
    ] });
    await db.cfpSubmission.update({ where: { id: submission.id }, data: { status: 'UNDER_REVIEW' } });
    const read = async () => [
      await Organizer({ params: Promise.resolve({ slug: event.slug }) }),
      await Reviewer(),
      await EventReviewer({ params: Promise.resolve({ eventSlug: event.slug }) }),
    ];
    const clientProps = (page: React.ReactElement) =>
      JSON.stringify(page.props, (_, value: unknown) => isValidElement(value) ? value.props : value);
    const reviewers = [before, after, edit, null];
    const ids = reviewers.map(() => randomUUID());
    for (const [index, createdAt] of reviewers.entries()) {
      const id = ids[index]!;
      await db.cfpReviewer.create({ data: {
        eventId: event.id, clerkUserId: id, email: `${id}@example.test`, status: 'ACTIVE',
      } });
      if (createdAt) await db.cfpScore.create({ data: {
        submissionId: submission.id, reviewerClerkId: id, relevance: 4, clarity: 4,
        speakerCred: 4, overall: 4, notes: `Private note ${index}`, createdAt,
      } });
    }
    state.viewer = ids[0]!;
    for (const page of await read()) {
      const html = renderToStaticMarkup(page);
      expect(html).not.toContain('Speaker edited');
      expect(html).not.toContain('Edit history unavailable');
    }
    await db.auditLog.createMany({ data: [
      { ...audit, createdAt: before }, { ...audit, createdAt: edit },
    ] });
    for (const [index, viewer] of ids.entries()) {
      state.viewer = viewer;
      for (const page of await read()) {
        const html = renderToStaticMarkup(page);
        expect(html).toContain(proposal.talkTitle);
        expect(html).toContain('Speaker edited');
        expect(html).toContain(edit.toISOString());
        expect(html).toContain('1:35 PM EST');
        expect(html.includes('Edited after your score')).toBe(index === 0);
        const payload = clientProps(page);
        expect(payload).not.toMatch(/Other event|private-author|private-detail|hidden@example/);
        expect(payload).not.toContain(after.toISOString());
        expect(payload).not.toContain(before.toISOString());
        for (const [i, timestamp] of reviewers.entries()) {
          expect(payload.includes(`Private note ${i}`)).toBe(i === index && !!timestamp);
        }
      }
    }

    state.viewer = ids[0]!;
    const rescore = await scoreCfpSubmission(submission.id, {
      relevance: 3, clarity: 4, speakerCred: 4, overall: 3, notes: 'Private note 0',
    }, event.id);
    expect(rescore).toMatchObject({ success: true, data: { createdAt: before, overall: 3 } });
    const stored = await db.cfpScore.findMany({
      where: { submissionId: submission.id, reviewerClerkId: state.viewer },
    });
    expect(stored).toMatchObject([{ createdAt: before, overall: 3 }]);
    for (const page of await read()) {
      expect(renderToStaticMarkup(page)).toContain('Edited after your score');
    }

    // A stale score can survive an active recusal. Reloading must respect the
    // viewer's recusal even when another reviewer is still eligible.
    state.viewer = ids[0]!;
    const recusal = await db.cfpReviewRecusal.create({ data: {
      submissionId: submission.id, reviewerClerkId: state.viewer,
    } });
    for (const [index, page] of (await read()).entries()) {
      const html = renderToStaticMarkup(page);
      expect(html).toContain(edit.toISOString());
      expect.soft(html).not.toContain('Edited after your score');
      if (index > 0) expect.soft(html).toContain('reviewer-recused-state');
    }
    await db.cfpReviewRecusal.create({ data: {
      submissionId: submission.id, reviewerClerkId: ids[1]!,
    } });
    await db.cfpReviewRecusal.update({ where: { id: recusal.id }, data: { clearedAt: new Date() } });
    for (const page of await read()) {
      expect(renderToStaticMarkup(page)).toContain('Edited after your score');
    }

    state.client = db.$extends({ query: { auditLog: {
      async groupBy() { throw new Error('private audit failure'); },
    } } });
    for (const page of await read()) {
      const html = renderToStaticMarkup(page);
      expect(html).toContain(proposal.talkTitle);
      expect(html).toContain('Your Evaluation');
      expect(html).toContain('Edit history unavailable');
      expect(html).not.toMatch(/Speaker edited|Edited after your score/);
      const payload = clientProps(page);
      expect(payload).toContain('Private note 0');
      expect(payload).not.toMatch(/Other event|Private note [12]|private audit failure|hidden@example/);
      expect(payload).not.toContain(before.toISOString());
    }
    state.client = db.$extends({ query: { cfpSubmission: {
      async findMany() { throw new Error('submission read failed'); },
    } } });
    await expect(read()).rejects.toThrow('submission read failed');
  });

  it('keeps edits visible only on open proposals in both reviewer queues', async () => {
    const db = getDb().client;
    state.client = db;
    state.viewer = randomUUID();
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: 'Status scope', startDate: new Date(), endDate: new Date(),
    } });
    await db.cfpReviewer.create({ data: {
      eventId: event.id, clerkUserId: state.viewer, email: 'reviewer@example.test', status: 'ACTIVE',
    } });
    const open = ['SUBMITTED', 'UNDER_REVIEW', 'WAITLISTED'] as const;
    const closed = ['ACCEPTED', 'DECLINED', 'WITHDRAWN', 'CONFIRMED', 'NO_SHOW'] as const;
    for (const status of [...open, ...closed]) {
      const { id } = await db.cfpSubmission.create({ data: {
        eventId: event.id, status, firstName: 'Private', lastName: 'Speaker',
        email: 'hidden@example.test', bio: 'Hidden', talkTitle: 'Proposal ' + status,
        talkAbstract: 'Status scope', talkFormat: 'SESSION', talkLevel: 'INTERMEDIATE',
        trackPreference: 'Engineering',
      } });
      await db.auditLog.create({ data: {
        actorType: 'HUMAN', actorId: 'private-author', action: 'CFP_SPEAKER_EDIT',
        entityType: 'cfp_submission', entityId: id, diff: { changedFields: ['talkTitle'] },
      } });
      // Each queue renders one proposal at a time. Exercise each status in isolation.
      for (const page of [
        await Reviewer(),
        await EventReviewer({ params: Promise.resolve({ eventSlug: event.slug }) }),
      ]) {
        const html = renderToStaticMarkup(page);
        const props = JSON.stringify(page.props, (_, value: unknown) => isValidElement(value) ? value.props : value);
        const visible = open.some(value => value === status);
        expect(props.includes('Proposal ' + status), status).toBe(visible);
        expect(html.includes('Proposal ' + status), status).toBe(visible);
        expect(html.includes('Speaker edited'), status).toBe(visible);
        expect(html.includes('Your Evaluation'), status).toBe(visible);
      }
      await db.cfpSubmission.delete({ where: { id } });
    }
  });
});
