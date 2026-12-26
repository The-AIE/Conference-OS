/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { randomUUID } from 'node:crypto';
import type { CfpStatus } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { editCfpSubmission } from '@/app/(public)/speaker/submission-actions';
import { loadSpeakerProposalEditor } from '@/lib/speaker-proposal-editor';
import { decideCfpSubmission } from '@/lib/cfp-decision';

const state = vi.hoisted(() => ({ client: undefined as unknown, actor: vi.fn() }));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
vi.mock('@/lib/auth', () => ({ isClerkConfigured: true, requirePageActor: state.actor }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const fields = {
  firstName: 'Ada', lastName: 'Lovelace', bio: 'b'.repeat(50),
  organization: 'Engines', jobTitle: 'Mathematician',
  linkedinUrl: 'https://example.org/ada', photoUrl: 'https://example.org/ada.jpg',
  talkTitle: 'Original proposal', talkAbstract: 'a'.repeat(100),
  talkFormat: 'SESSION' as const, talkLevel: 'ALL_LEVELS' as const,
};
const conflict = { ok: false, code: 'CONFLICT' };
const email = 'ada_speaker@example.org';

describeWithPostgres('speaker edits (#859)', getDb => {
  async function fixture(status: CfpStatus = 'SUBMITTED', owner: string | null = 'speaker') {
    const db = getDb().client;
    state.client = db;
    state.actor.mockResolvedValue({ id: 'speaker', email: undefined, verifiedEmails: [] });
    const now = Date.now();
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: 'Proposal edit', startDate: new Date(now + 86400000),
      endDate: new Date(now + 172800000), cfpOpen: true,
    } });
    const original = await db.cfpSubmission.create({ data: {
      ...fields, eventId: event.id, email, status, clerkUserId: owner, travelNeeds: true,
      trackPreference: 'Former track', websiteUrl: 'https://example.org/site',
    } });
    const request = {
      submissionId: original.id, expectedUpdatedAt: original.updatedAt.toISOString(),
      fields: { ...fields, talkTitle: 'Revised proposal' },
    };
    const read = () => db.cfpSubmission.findUniqueOrThrow({ where: { id: original.id } });
    const audits = () => db.auditLog.findMany({ where: { entityId: original.id } });
    return { db, event, original, request, read, audits };
  }

  it('limits the editor to owned records and maps the selected event track back to its ID (#873)', async () => {
    const { db, event, original, read, audits } = await fixture('UNDER_REVIEW', null);
    const actor = { id: 'speaker', email: undefined, verifiedEmails: [email.toUpperCase()] };
    const load = () => loadSpeakerProposalEditor(actor, original.id);
    const track = await db.track.create({ data: { eventId: event.id, name: 'Systems' } });
    await db.track.create({ data: { eventId: (await fixture()).event.id, name: 'Former track' } });
    expect(await loadSpeakerProposalEditor({ ...actor, verifiedEmails: [] }, original.id)).toBeNull();
    const proposal = await load();
    expect(proposal?.editor).toMatchObject({
      previousTrack: 'Former track', email, tracks: [{ id: track.id, name: track.name }],
      expectedUpdatedAt: original.updatedAt.toISOString(),
    });
    expect(await read()).toEqual(original);
    expect(await audits()).toEqual([]);
    state.actor.mockResolvedValue(actor);
    const editor = proposal!.editor!;
    expect(await editCfpSubmission({
      submissionId: editor.submissionId, expectedUpdatedAt: editor.expectedUpdatedAt,
      fields: { ...editor.fields, trackPreference: track.id },
    })).toMatchObject({ ok: true });
    expect((await load())?.editor?.fields.trackPreference).toBe(track.id);
    expect(await read()).toMatchObject({ clerkUserId: null, trackPreference: track.name });
    expect((await audits()).map(entry => entry.diff)).toEqual([{ changedFields: ['trackPreference'] }]);
    await db.cfpSubmission.update({ where: { id: original.id }, data: { clerkUserId: 'other' } });
    expect(await load()).toBeNull();
  });

  it('edits a scored proposal, preserves omitted fields and records only changed names', async () => {
    const { db, event, original, request, read, audits } = await fixture('UNDER_REVIEW');
    const score = await db.cfpScore.create({ data: {
      submissionId: original.id, reviewerClerkId: 'reviewer', relevance: 3, clarity: 4, speakerCred: 4, overall: 4,
    } });
    const track = await db.track.create({ data: { eventId: event.id, name: 'Research' } });
    const result = await editCfpSubmission({ ...request, fields: {
      ...request.fields, trackPreference: track.id, coPresenters: [{ name: 'Grace' }], websiteUrl: '',
    } });
    const row = await read();
    expect(result).toEqual({ ok: true, updatedAt: row.updatedAt.toISOString() });
    expect(+row.updatedAt).toBeGreaterThan(+original.updatedAt);
    expect(row).toEqual({ ...original, updatedAt: row.updatedAt, talkTitle: request.fields.talkTitle,
      trackPreference: 'Research', coPresentersJson: '[{"name":"Grace"}]', websiteUrl: null });
    expect(await db.cfpScore.findMany({ where: { submissionId: original.id } })).toEqual([score]);
    const audit = await audits();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      entityType: 'cfp_submission', actorType: 'HUMAN', actorId: 'speaker', action: 'CFP_SPEAKER_EDIT',
    });
    expect(audit[0].diff).toEqual({ changedFields: ['coPresenters', 'talkTitle', 'trackPreference', 'websiteUrl'] });
    expect(await db.speakerComm.count({ where: { eventId: event.id } })).toBe(0);
  });

  it('allows a verified secondary address without claiming or losing the stored track', async () => {
    const { request, read, original } = await fixture('SUBMITTED', null);
    state.actor.mockResolvedValue({ id: 'other', email: 'other@example.org', verifiedEmails: [email.toUpperCase()] });
    expect(await editCfpSubmission(request)).toMatchObject({ ok: true });
    expect(await read()).toMatchObject({ clerkUserId: null, email, trackPreference: original.trackPreference,
      talkTitle: request.fields.talkTitle });
  });

  it.each([
    [null, undefined], [null, 'adaXspeaker@example.org'], ['different-owner', email],
  ] as const)('denies unauthorized edits with owner %s, verified primary %s', async (owner, verified) => {
    const { request, read, original, audits } = await fixture('SUBMITTED', owner);
    state.actor.mockResolvedValue({ id: 'other', email: verified, verifiedEmails: [] });
    expect(await editCfpSubmission(request)).toMatchObject({ ok: false });
    expect(await read()).toEqual(original);
    expect(await audits()).toEqual([]);
  });

  it.each(['ACCEPTED', 'CONFIRMED', 'WAITLISTED', 'WITHDRAWN', 'NO_SHOW', 'DECLINED'] as const)(
    'refuses %s writes', async status => {
      const { request, read, original, audits } = await fixture(status);
      expect(await editCfpSubmission(request)).toMatchObject({ ok: false });
      expect(await read()).toEqual(original);
      expect(await audits()).toEqual([]);
    },
  );

  it('refuses a track from another event, crafted status, stale timestamp and demo writes', async () => {
    const foreign = await fixture();
    const { request, read, original, audits, db, event } = await fixture();
    const track = await db.track.create({ data: { eventId: foreign.event.id, name: 'Foreign' } });
    for (const extra of [{ trackPreference: track.id }, { status: 'ACCEPTED' }]) {
      expect(await editCfpSubmission({ ...request, fields: { ...request.fields, ...extra } })).toMatchObject({ ok: false });
    }
    expect(await editCfpSubmission({ ...request, expectedUpdatedAt: new Date(0).toISOString() })).toMatchObject(conflict);
    await db.event.update({ where: { id: event.id }, data: { demoMode: true } });
    expect(await editCfpSubmission(request)).toMatchObject({ ok: false });
    expect(await read()).toEqual(original);
    expect(await audits()).toEqual([]);
  });

  it('preserves omitted fields on a no-op and avoids a false edit signal', async () => {
    const { db, original, request, read, audits } = await fixture();
    const row = await db.cfpSubmission.update({ where: { id: original.id }, data: {
      coPresentersJson: '[{"name":"Grace Hopper"}]',
    } });
    const version = row.updatedAt.toISOString();
    expect(await editCfpSubmission({ ...request, fields, expectedUpdatedAt: version }))
      .toEqual({ ok: true, updatedAt: version });
    expect(await editCfpSubmission({ ...request, expectedUpdatedAt: version,
      fields: { ...fields, firstName: 'Grace', lastName: 'Hopper' } })).toMatchObject({ ok: false });
    expect(await read()).toEqual(row);
    expect(await audits()).toEqual([]);
  });

  it.each(['proposal', 'event'])('waits for an uncommitted %s change before saving', async change => {
    const { db, event, request, original, read, audits } = await fixture();
    let edit: ReturnType<typeof editCfpSubmission> | undefined;
    await db.$transaction(async tx => {
      const [holder] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      if (change === 'event') {
        await tx.event.update({ where: { id: event.id }, data: { cfpOpen: false } });
      } else {
        await tx.cfpSubmission.update({ where: { id: original.id }, data: { status: 'DECLINED' } });
      }
      edit = editCfpSubmission(request);
      // Observe the waiting backend before committing. A timing-only race can
      // otherwise pass when the edit never ran until after the change.
      await vi.waitFor(async () => {
        const waiters = await db.$queryRaw<{ pid: number }[]>`
          SELECT pid FROM pg_stat_activity WHERE ${holder.pid}::int = ANY(pg_blocking_pids(pid))`;
        expect(waiters.length).toBeGreaterThan(0);
      }, { timeout: 3000, interval: 20 });
    });
    expect(await edit).toMatchObject({ ok: false });
    expect((await read()).talkTitle).toBe(original.talkTitle);
    expect(await audits()).toEqual([]);
  });

  it('rolls content and audit back together when recording the audit fails', async () => {
    const { db, request, read, original, audits } = await fixture();
    let injected = false;
    state.client = db.$extends({ query: { auditLog: { async create({ args, query }) {
      await query(args);
      injected = true;
      throw new Error('private database detail');
    } } } });
    expect(await editCfpSubmission(request)).toMatchObject({ ok: false });
    expect(injected).toBe(true);
    expect(await read()).toEqual(original);
    expect(await audits()).toEqual([]);
  });

  it('serializes two saves made against the same version', async () => {
    const { request, read, audits } = await fixture();
    const results = await Promise.all(['First edit', 'Second edit'].map(talkTitle =>
      editCfpSubmission({ ...request, fields: { ...request.fields, talkTitle } })));
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results).toContainEqual(expect.objectContaining(conflict));
    expect((await read()).talkTitle).toBe(results[0].ok ? 'First edit' : 'Second edit');
    expect(await audits()).toHaveLength(1);
  });

  it.each(['decision', 'closure', 'claim', 'address'] as const)(
    'rechecks a concurrent %s after ownership lookup', async change => {
      const { db, request, original, event, read, audits } = await fixture('SUBMITTED', null);
      state.actor.mockResolvedValue({ id: 'speaker', email, verifiedEmails: [] });
      let injected = false;
      state.client = db.$extends({ query: { cfpSubmission: { async findFirst({ args, query }) {
        const row = await query(args);
        if (injected || !row) return row;
        injected = true;
        if (change === 'decision') {
          await decideCfpSubmission({ eventId: event.id, submissionId: original.id,
            actor: { actorType: 'HUMAN', actorId: 'organizer' }, status: 'ACCEPTED', notify: false });
        } else if (change === 'closure') {
          await db.event.update({ where: { id: event.id }, data: { cfpOpen: false } });
        } else {
          await db.cfpSubmission.update({ where: { id: original.id }, data: {
            ...(change === 'claim' ? { clerkUserId: 'other' } : { email: 'other@example.org' }),
            updatedAt: original.updatedAt,
          } });
        }
        return row;
      } } } });
      expect(await editCfpSubmission(request)).toMatchObject({ ok: false });
      expect(injected).toBe(true);
      expect(await read()).toMatchObject({ talkTitle: original.talkTitle,
        status: change === 'decision' ? 'ACCEPTED' : 'SUBMITTED' });
      expect(await audits()).toEqual([]);
    },
  );
});
