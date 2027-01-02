/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";
const state = vi.hoisted(() => ({ client: undefined as unknown, send: vi.fn() }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("@/lib/auth", () => ({ requireAdmin: async () => "organizer-test" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("resend", () => ({ Resend: class { emails = { send: state.send }; } }));
vi.mock("@/lib/resend-rate-limit", () => ({ waitForResendSendSlot: async () => undefined }));
vi.mock("@/lib/public-app-url", () => ({ publicAppUrl: (path: string) => `https://example.test${path}` }));
import { updateCfpSubmissionStatus, bulkUpdateCfpSubmissionStatus } from "@/app/(public)/events/[eventSlug]/cfp/actions";
import { setCfpStatus } from "@/lib/mcp-tools/handlers/cfp";
import { decideCfpSubmission } from "@/lib/cfp-decision";
import { applyEmailDeliverabilityEvent } from "@/lib/resend-webhooks";

afterEach(() => vi.unstubAllEnvs());
describeWithPostgres("CFP decision atomicity and delivery (#483)", getDb => {
  const context = (eventId: string) => ({ keyId: "mcp-test", eventId, role: "speaker_admin" as const, scopes: ["mcp"] });
  async function fixture() {
    const db = getDb().client;
    state.client = db;
    state.send.mockReset().mockResolvedValue({ data: { id: "delivery-test" }, error: null });
    vi.stubEnv("RESEND_API_KEY", "test-key");
    vi.stubEnv("RESEND_FROM_EMAIL", "Conference OS <support@example-mail.org>");
    // These proofs exercise the mocked provider adapter. Production delivery
    // is the path that still calls Resend; capture coverage lives in unit tests.
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("MAIL_CAPTURE_MODE", "");
    const event = await db.event.create({ data: {
      slug: randomUUID(), name: "Decision proof", startDate: new Date(), endDate: new Date(),
    } });
    const submission = await db.cfpSubmission.create({ data: {
      eventId: event.id, firstName: "Test", lastName: "Speaker", email: "fixture@example.invalid",
      bio: "Fixture", talkTitle: "Proof", talkAbstract: "Fixture", talkFormat: "SESSION", talkLevel: "ALL_LEVELS",
    } });
    return { db, event, submission };
  }
  async function snapshot(eventId: string) {
    const db = getDb().client;
    const submissions = await db.cfpSubmission.findMany({ where: { eventId }, orderBy: { id: "asc" } });
    return {
      event: await db.event.findUnique({ where: { id: eventId } }), submissions,
      feed: await db.domainEvent.findMany({ where: { eventId }, orderBy: { id: "asc" } }),
      audit: await db.auditLog.findMany({ where: { entityId: { in: submissions.map(row => row.id) } }, orderBy: { id: "asc" } }),
      mail: await db.speakerComm.findMany({ where: { eventId }, orderBy: { id: "asc" } }),
    };
  }
  function gate() {
    let release!: () => void;
    const promise = new Promise<void>(resolve => { release = resolve; });
    const timer = setTimeout(release, 5000);
    return { promise, release, close() { clearTimeout(timer); release(); } };
  }

  it.each(["ACCEPTED", "DECLINED", "WAITLISTED"] as const)("serializes overlapping organizer/MCP %s and sends only after commit", async status => {
    const { db, event, submission } = await fixture();
    const foreign = await fixture();
    const before = await snapshot(foreign.event.id);
    const barrier = gate();
    let arrivals = 0;
    state.client = db.$extends({ query: { cfpSubmission: { async findUnique({ args, query }) {
      const row = await query(args);
      if (args.where.id === submission.id && arrivals < 2) {
        arrivals++;
        expect(row?.status).toBe("SUBMITTED");
        if (arrivals === 2) barrier.release();
        await barrier.promise;
      }
      return row;
    } } } });
    state.send.mockImplementation(async () => {
      // A separate connection sees the decision/feed before the mocked provider is invoked.
      expect((await db.cfpSubmission.findUniqueOrThrow({ where: { id: submission.id } })).status).toBe(status);
      expect(await db.domainEvent.count({ where: { eventId: event.id, name: "cfp.decided" } })).toBe(1);
      return { data: { id: "delivery-test" }, error: null };
    });
    try {
      const [organizer, mcp] = await Promise.all([
        updateCfpSubmissionStatus(submission.id, status),
        setCfpStatus({ submissionId: submission.id, status }, context(event.id)),
      ]);
      expect(arrivals).toBe(2);
      expect(organizer.success).toBe(true);
      expect(mcp.status).toBe(status);
      const result = await snapshot(event.id);
      expect(result.submissions[0].status).toBe(status);
      expect(result.feed).toHaveLength(1);
      expect(["organizer-test", "mcp-test"]).toContain(result.feed[0].actorId);
      expect(result.audit).toEqual([expect.objectContaining({ actorType: "AGENT", actorId: "mcp-test",
        diff: expect.objectContaining({ to: status, principalType: "API_KEY" }),
      })]);
      expect(result.mail).toEqual([expect.objectContaining({ id: `cfp-${status.toLowerCase()}-${submission.id}`, status: "SENT" })]);
      expect(state.send).toHaveBeenCalledTimes(1);
      await setCfpStatus({ submissionId: submission.id, status }, context(event.id));
      expect(state.send).toHaveBeenCalledTimes(1);
      expect(await db.domainEvent.count({ where: { eventId: event.id } })).toBe(1);
      expect(await snapshot(foreign.event.id)).toEqual(before);
    } finally { barrier.close(); }
  });

  it("rereads the committed predecessor for conflicting concurrent decisions", async () => {
    const { db, event, submission } = await fixture();
    const barrier = gate();
    let arrivals = 0;
    state.client = db.$extends({ query: { cfpSubmission: { async findUnique({ args, query }) {
      const row = await query(args);
      if (arrivals < 2) {
        arrivals++;
        expect(row?.status).toBe("SUBMITTED");
        if (arrivals === 2) barrier.release();
        await barrier.promise;
      }
      return row;
    } } } });
    try {
      await Promise.all(["ACCEPTED", "DECLINED"].map(status => setCfpStatus({ submissionId: submission.id, status, notify: false }, context(event.id))));
      expect(arrivals).toBe(2);
      const result = await snapshot(event.id);
      const diffs = result.audit.map(row => row.diff as { from: string; to: string });
      const first = diffs.find(diff => diff.from === "SUBMITTED")!;
      const second = diffs.find(diff => diff.from !== "SUBMITTED")!;
      expect(first).toBeDefined();
      expect(second.from).toBe(first.to);
      expect(second.to).not.toBe(first.to);
      expect(result.submissions[0].status).toBe(second.to);
      expect(result.feed).toHaveLength(2);
      expect(result.mail).toEqual([]);
      expect(state.send).not.toHaveBeenCalled();
    } finally { barrier.close(); }
  });

  it.each(["state", "feed", "audit"])("rolls back after an injected %s write failure, with no effects on another event", async phase => {
    const { db, event, submission } = await fixture();
    const foreign = await fixture();
    const before = await snapshot(event.id);
    const otherBefore = await snapshot(foreign.event.id);
    let injected = false;
    function fail() { injected = true; throw new Error("private database detail"); }
    state.client = db.$extends({ query: {
      cfpSubmission: { async update({ args, query }) { const row = await query(args); if (phase === "state") fail(); return row; } },
      domainEvent: { async createMany({ args, query }) { const row = await query(args); if (phase === "feed") fail(); return row; } },
      auditLog: { async create({ args, query }) { const row = await query(args); if (phase === "audit") fail(); return row; } },
    } });
    await expect(setCfpStatus({ submissionId: submission.id, status: "ACCEPTED" }, context(event.id))).rejects.toThrow("Failed to update submission status");
    expect(injected).toBe(true);
    expect(await snapshot(event.id)).toEqual(before);
    expect(await snapshot(foreign.event.id)).toEqual(otherBefore);
    expect(state.send).not.toHaveBeenCalled();
  });

  it("denies a mismatched command event and MCP scope without any persisted effect", async () => {
    const { event, submission } = await fixture();
    const foreign = await fixture();
    const before = await snapshot(event.id);
    const otherBefore = await snapshot(foreign.event.id);
    await expect(setCfpStatus({ submissionId: submission.id, status: "ACCEPTED" }, context(foreign.event.id))).rejects.toThrow("CFP submission is outside this API key's event scope");
    await expect(decideCfpSubmission({ submissionId: submission.id, eventId: foreign.event.id, status: "DECLINED", actor: { actorType: "HUMAN", actorId: "organizer-test" }, notify: true })).rejects.toThrow("CFP submission not found");
    expect(await snapshot(event.id)).toEqual(before);
    expect(await snapshot(foreign.event.id)).toEqual(otherBefore);
    expect(state.send).not.toHaveBeenCalled();
  });

  it("keeps bulk item isolation when one transactional feed write fails", async () => {
    const { db, event, submission } = await fixture();
    const foreign = await fixture();
    const before = await snapshot(foreign.event.id);
    state.client = db.$extends({ query: { domainEvent: { async createMany({ args, query }) {
      const data = Array.isArray(args.data) ? args.data[0] : args.data;
      if (data.eventId === foreign.event.id) throw new Error("private database detail");
      return query(args);
    } } } });
    expect(await bulkUpdateCfpSubmissionStatus([submission.id, foreign.submission.id], "DECLINED")).toEqual({
      success: false, updatedCount: 1, emailFailedCount: 0,
      errors: [`${foreign.submission.id}: Failed to update submission status`],
      error: `1 updated, 1 failed — ${foreign.submission.id}: Failed to update submission status`,
    });
    const result = await snapshot(event.id);
    expect(result.submissions[0].status).toBe("DECLINED");
    expect(result.feed).toHaveLength(1);
    expect(result.mail).toHaveLength(1);
    expect(await snapshot(foreign.event.id)).toEqual(before);
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it.each(["refusal", "unknown", "malformed"])("persists the %s recovery policy across replays", async outcome => {
    const { event, submission } = await fixture();
    if (outcome === "refusal") state.send.mockResolvedValueOnce({ data: null, error: { statusCode: 422, message: "private provider detail" } });
    else if (outcome === "unknown") state.send.mockRejectedValueOnce(new Error("private transport detail"));
    else state.send.mockResolvedValueOnce({ data: null, error: null });
    await setCfpStatus({ submissionId: submission.id, status: "WAITLISTED" }, context(event.id));
    expect((await snapshot(event.id)).mail[0].status).toBe(outcome === "refusal" ? "FAILED" : "PENDING");
    const replay = await setCfpStatus({ submissionId: submission.id, status: "WAITLISTED" }, context(event.id));
    expect(state.send).toHaveBeenCalledTimes(outcome === "refusal" ? 2 : 1);
    expect(state.send.mock.calls.map(call => call[1])).toEqual(Array(outcome === "refusal" ? 2 : 1).fill({ idempotencyKey: `cfp-waitlisted-${submission.id}` }));
    if (outcome !== "refusal") expect(replay).toEqual({ id: submission.id, talkTitle: "Proof", status: "WAITLISTED", emailed: false,
      emailError: "Email delivery outcome unknown. Check delivery before taking manual action.",
    });
    expect((await snapshot(event.id)).feed).toHaveLength(1);
  });
  it.each(['email.bounced', 'email.complained', 'email.suppressed'])('preserves unknown decisions across recipient-level %s events and both replays', async eventType => {
    const { db, event, submission } = await fixture();
    submission.email = `${submission.id}@example.invalid`;
    await db.cfpSubmission.update({ where: { id: submission.id }, data: { email: submission.email } });
    state.send.mockRejectedValueOnce(new Error('private transport detail'));
    const warning = 'Email delivery outcome unknown. Check delivery before taking manual action.';
    expect(await updateCfpSubmissionStatus(submission.id, 'ACCEPTED')).toMatchObject({ success: true, emailSent: false, emailError: warning });
    const decisionId = `cfp-accepted-${submission.id}`;
    expect(await db.speakerComm.findUnique({ where: { id: decisionId } })).toMatchObject({ status: 'PENDING', sentAt: null });
    const delivered = await db.speakerComm.create({ data: {
      eventId: event.id, cfpSubmissionId: submission.id, recipientEmail: submission.email,
      recipientName: 'Fixture', commType: 'CFP_RECEIVED', status: 'SENT', sentAt: new Date(), subject: 'Received', body: 'Received',
    } });
    const ordinary = await db.speakerComm.create({ data: {
      eventId: event.id, recipientEmail: submission.email, commType: 'CUSTOM',
      recipientName: 'Fixture', status: 'PENDING', subject: 'Ordinary', body: 'Ordinary',
    } });
    const applied = await applyEmailDeliverabilityEvent(eventType, submission.email, db);
    expect(applied).toMatchObject({ ok: true, speakerCommsUpdated: 2, suppressedCategories: ['marketing', 'event_updates', 'community'] });
    expect(await db.speakerComm.findUnique({ where: { id: decisionId } })).toMatchObject({ status: 'PENDING', sentAt: null });
    for (const id of [delivered.id, ordinary.id]) {
      expect(await db.speakerComm.findUnique({ where: { id } })).toMatchObject({ status: 'BOUNCED' });
    }
    expect(await updateCfpSubmissionStatus(submission.id, 'ACCEPTED')).toMatchObject({ success: true, emailSent: false, emailError: warning });
    expect(await setCfpStatus({ submissionId: submission.id, status: 'ACCEPTED' }, context(event.id))).toEqual({
      id: submission.id, talkTitle: 'Proof', status: 'ACCEPTED', emailed: false, emailError: warning,
    });
    expect(state.send).toHaveBeenCalledTimes(1);
    expect((await snapshot(event.id)).feed).toHaveLength(1);
  });

  it("allows only one concurrent retry of an explicit refusal", async () => {
    const { event, submission } = await fixture();
    state.send.mockResolvedValueOnce({ data: null, error: { statusCode: 422, message: "private refusal" } });
    await setCfpStatus({ submissionId: submission.id, status: "ACCEPTED" }, context(event.id));
    expect((await snapshot(event.id)).mail[0].status).toBe("FAILED");
    const barrier = gate();
    const db = getDb().client;
    let arrivals = 0;
    state.client = db.$extends({ query: { speakerComm: { async findUnique({ args, query }) {
      const row = await query(args);
      if (arrivals < 2) {
        arrivals++;
        expect(row?.status).toBe("FAILED");
        if (arrivals === 2) barrier.release();
        await barrier.promise;
      }
      return row;
    } } } });
    try {
      await Promise.all([
        updateCfpSubmissionStatus(submission.id, "ACCEPTED"),
        setCfpStatus({ submissionId: submission.id, status: "ACCEPTED" }, context(event.id)),
      ]);
      expect(arrivals).toBe(2);
      expect(state.send).toHaveBeenCalledTimes(2);
      expect(state.send.mock.calls.map(call => call[1])).toEqual(Array(2).fill({ idempotencyKey: `cfp-accepted-${submission.id}` }));
      const result = await snapshot(event.id);
      expect(result.mail[0].status).toBe("SENT");
      expect(result.feed).toHaveLength(1);
    } finally { barrier.close(); }
  });

  it("leaves a blocked claim when recording the provider result fails", async () => {
    const { db, event, submission } = await fixture();
    state.client = db.$extends({ query: { speakerComm: { async updateMany() { throw new Error("private database detail"); } } } });
    expect(await setCfpStatus({ submissionId: submission.id, status: "ACCEPTED" }, context(event.id))).toEqual({
      id: submission.id, talkTitle: "Proof", status: "ACCEPTED", emailed: true,
      emailError: "Email delivery outcome unknown. Check delivery before taking manual action.",
    });
    expect((await snapshot(event.id)).mail[0].status).toBe("PENDING");
    state.client = db;
    expect(await setCfpStatus({ submissionId: submission.id, status: "ACCEPTED" }, context(event.id))).toMatchObject({
      emailed: false, emailError: "Email delivery outcome unknown. Check delivery before taking manual action.",
    });
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it("returns MCP success when only the post-commit audit metadata update fails", async () => {
    const { db, event, submission } = await fixture();
    let attempts = 0;
    state.client = db.$extends({ query: { auditLog: { async update() {
      attempts++;
      expect((await snapshot(event.id)).mail[0].status).toBe('SENT');
      throw new Error('private database detail');
    } } } });
    expect(await setCfpStatus({ submissionId: submission.id, status: 'ACCEPTED' }, context(event.id))).toEqual({
      id: submission.id, talkTitle: 'Proof', status: 'ACCEPTED', emailed: true,
    });
    expect(attempts).toBe(1);
    const result = await snapshot(event.id);
    expect(result.submissions[0].status).toBe('ACCEPTED');
    expect(result.feed).toHaveLength(1);
    expect(result.audit).toEqual([expect.objectContaining({ diff: expect.objectContaining({ from: 'SUBMITTED', to: 'ACCEPTED', emailed: false }) })]);
    expect(result.mail).toHaveLength(1);
    expect(result.mail[0].status).toBe('SENT');
    expect(await setCfpStatus({ submissionId: submission.id, status: 'ACCEPTED' }, context(event.id))).toEqual({
      id: submission.id, talkTitle: 'Proof', status: 'ACCEPTED', emailed: false,
    });
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(attempts).toBe(1);
  });
}, { runChild: createSetsidPostgresRunner() });
