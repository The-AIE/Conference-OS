/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpAuthContext } from "@/lib/mcp-acl";

const state = vi.hoisted(() => ({
  status: "SUBMITTED",
  feeds: [] as Record<string, unknown>[],
  audits: [] as Record<string, unknown>[],
  comms: new Map<string, Record<string, unknown>>(),
  send: vi.fn(),
  admin: vi.fn(),
  demo: vi.fn(),
  log: vi.fn(),
}));
vi.mock("@/lib/db", () => { const prisma = {
  $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  $queryRaw: async () => [],
  cfpSubmission: {
    findFirst: async (args: unknown) => prisma.cfpSubmission.findUnique(args as { where: { id: string } }),
    findUnique: async ({ where }: { where: { id: string } }) => where.id === "submission-a" ? {
      id: where.id, eventId: "event-a", status: state.status,
      firstName: "Test", lastName: "Speaker", email: "speaker@example.test",
      talkTitle: "Example talk", talkFormat: "SESSION", talkLevel: "ALL_LEVELS",
      event: { name: "Example event", slug: "example-event" },
    } : null,
    update: async ({ data, select }: { data: { status: string }; select: Record<string, boolean> }) => {
      state.status = data.status;
      const row = {
        id: "submission-a", eventId: "event-a", status: state.status,
        firstName: "Test", lastName: "Speaker", email: "speaker@example.test",
        talkTitle: "Example talk", talkFormat: "SESSION", talkLevel: "ALL_LEVELS",
        updatedAt: new Date("2026-12-11T00:00:00Z"),
      };
      return Object.fromEntries(Object.entries(row).filter(([key]) => select[key]));
    },
  },
  cfpCommunicationSettings: { findUnique: async () => null },
  domainEvent: { createMany: async ({ data }: { data: Record<string, unknown> }) => {
    if (state.feeds.some(row => row.id === data.id)) return { count: 0 };
    state.feeds.push(data); return { count: 1 };
  }, create: async ({ data }: { data: Record<string, unknown> }) => {
    if (state.feeds.some(row => row.id === data.id)) throw Object.assign(new Error("duplicate"), { code: "P2002" });
    state.feeds.push(data);
    return { id: data.id };
  } },
  auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => {
    state.audits.push(data);
    return { ...data, id: String(state.audits.length - 1) };
  }, update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
    Object.assign(state.audits[Number(where.id)], data);
  } },
  speakerComm: {
    create: async ({ data }: { data: Record<string, unknown> & { id: string } }) => {
      if (state.comms.has(data.id)) throw Object.assign(new Error("duplicate"), { code: "P2002" });
      state.comms.set(data.id, { ...data });
      return { status: data.status };
    },
    findUnique: async ({ where }: { where: { id: string } }) => state.comms.get(where.id) ?? null,
    updateMany: async ({ where, data }: {
      where: { id: string; status: { in: string[] } }; data: Record<string, unknown>;
    }) => {
      const row = state.comms.get(where.id);
      if (!row || !where.status.in.includes(String(row.status))) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
  },
}; return { prisma }; });
vi.mock("@/lib/auth", () => ({ requireAdmin: state.admin, getCurrentUser: vi.fn(), requireAuth: vi.fn() }));
vi.mock("@/lib/demo-mode-guard", async original => ({
  ...await original<typeof import("@/lib/demo-mode-guard")>(), assertNotDemoEvent: state.demo,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/public-app-url", () => ({ publicAppUrl: (path: string) => `https://example.test${path}` }));
vi.mock("resend", () => ({ Resend: class { emails = { send: state.send }; } }));
vi.mock("@/lib/resend-rate-limit", () => ({ waitForResendSendSlot: async () => undefined }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: state.log }) }));

import { updateCfpSubmissionStatus, bulkUpdateCfpSubmissionStatus } from "@/app/(public)/events/[eventSlug]/cfp/actions";
import { setCfpStatus } from "@/lib/mcp-tools/handlers/cfp";
import { sendEmail } from "@/lib/resend";
import { prisma } from "@/lib/db";

const ctx: McpAuthContext = { keyId: "caller-a", eventId: "event-a", role: "speaker_admin", scopes: ["mcp"] };
const statuses = ["ACCEPTED", "DECLINED", "WAITLISTED"] as const;
const adapters = ["organizer single", "organizer bulk", "MCP"] as const;
type Adapter = typeof adapters[number];
const matrix = statuses.flatMap(status => adapters.flatMap(adapter => [true, false].map(notify => ({ status, adapter, notify }))));

async function decide(adapter: Adapter, status: string, notify: boolean) {
  if (adapter === "MCP") return setCfpStatus({ submissionId: "submission-a", status, notify }, ctx);
  if (adapter === "organizer single") return Reflect.apply(updateCfpSubmissionStatus, undefined, ["submission-a", status, { notify }]);
  return Reflect.apply(bulkUpdateCfpSubmissionStatus, undefined, [["submission-a"], status, { notify }]);
}

beforeEach(() => {
  state.log.mockReset();
  state.demo.mockReset().mockResolvedValue(undefined);
  state.status = "SUBMITTED";
  state.feeds.length = 0;
  state.audits.length = 0;
  state.comms.clear();
  state.admin.mockReset().mockResolvedValue("organizer-a");
  state.send.mockReset().mockResolvedValue({ data: { id: "delivery-a" }, error: null });
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("MAIL_CAPTURE_MODE", "");
  vi.stubEnv("MAIL_CAPTURE_TO", "");
  vi.stubEnv("RESEND_API_KEY", "test-key");
  vi.stubEnv("RESEND_FROM_EMAIL", "Conference OS <support@example-mail.org>");
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("#483 decided parity and notification contract", () => {
  it.each(matrix)("characterizes $status / $adapter / notify=$notify", async ({ status, adapter, notify }) => {
    const result = await decide(adapter, status, notify);
    const emails = notify ? 1 : 0;
    const key = `cfp-${status.toLowerCase()}-submission-a`;
    expect(state.status).toBe(status);
    expect(state.send).toHaveBeenCalledTimes(emails);
    expect([...state.comms.keys()]).toEqual(emails ? [key] : []);
    if (emails) {
      expect(state.send.mock.calls[0][1]).toEqual({ idempotencyKey: key });
      expect(state.comms.get(key)).toMatchObject({
        eventId: "event-a", cfpSubmissionId: "submission-a", status: "SENT",
        triggeredBy: adapter === "MCP" ? "caller-a" : "organizer-a",
      });
    }
    if (adapter === "MCP") {
      expect(result).toEqual({ id: "submission-a", talkTitle: "Example talk", status, emailed: Boolean(emails) });
      expect(state.feeds).toEqual([expect.objectContaining({
        eventId: "event-a", name: "cfp.decided", actorType: "AGENT", actorId: "caller-a",
        payload: expect.objectContaining({ idempotencyKey: `cfp.decided:submission-a:${status}` }),
      })]);
      expect(state.audits).toEqual([{
        action: "MCP_SET_CFP_STATUS", entityType: "cfp_submission", entityId: "submission-a",
        actorType: "AGENT", actorId: "caller-a",
        diff: { eventId: "event-a", from: "SUBMITTED", to: status, emailed: Boolean(emails), principalType: "API_KEY" },
      }]);
    } else {
      expect(state.audits).toEqual([]);
      expect(state.feeds).toHaveLength(1);
      expect(state.feeds[0]).toMatchObject({
        eventId: "event-a", name: "cfp.decided", actorType: "HUMAN", actorId: "organizer-a",
        payload: {
          summary: `CFP ${status.toLowerCase()}: Example talk`,
          idempotencyKey: `cfp.decided:submission-a:${status}`,
          subjectKind: "cfp_submission", subjectId: "submission-a",
        },
      });
      if (adapter === "organizer bulk") expect(result).toEqual({ success: true, updatedCount: 1, emailFailedCount: 0, errors: undefined, error: undefined });
      else expect(result).toMatchObject({ success: true, emailSent: notify, emailApplicable: notify, emailError: undefined, emailAlreadySent: undefined });
    }
    await decide(adapter, status, notify);
    expect(state.send).toHaveBeenCalledTimes(emails);
    expect(state.feeds).toHaveLength(1);
  });

  it("keeps the exact mixed bulk partial-success result", async () => {
    expect(await bulkUpdateCfpSubmissionStatus(["submission-a", "missing"], "DECLINED")).toEqual({
      success: false, updatedCount: 1, emailFailedCount: 0,
      errors: ["missing: Submission not found"], error: "1 updated, 1 failed — missing: Submission not found",
    });
    expect(state.status).toBe("DECLINED");
    expect(state.feeds).toHaveLength(1);
    expect(state.audits).toEqual([]);
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it("denies a cross-event MCP request without decision effects", async () => {
    await expect(setCfpStatus({ submissionId: "submission-a", status: "ACCEPTED" }, { ...ctx, eventId: "event-b" }))
      .rejects.toThrow("CFP submission is outside this API key's event scope");
    expect(state.status).toBe("SUBMITTED");
    expect(state.feeds).toEqual([]);
    expect(state.audits).toEqual([]);
    expect(state.comms.size).toBe(0);
    expect(state.send).not.toHaveBeenCalled();
  });

  it("distinguishes explicit provider refusal from unknown delivery outcome", async () => {
    const input = { to: "speaker@example.test", subject: "Example", html: "Example" };
    state.send.mockResolvedValueOnce({ data: null, error: { statusCode: 422, message: "private provider detail" } });
    const refusal = await sendEmail(input);
    state.send.mockRejectedValueOnce(new Error("private transport detail"));
    const unknown = await sendEmail(input);
    expect(refusal).toEqual({ success: false, error: "Email delivery failed", code: "ERR_EMAIL_002", outcome: "refused" });
    expect(unknown).toEqual({ success: false, error: "Email delivery failed", code: "ERR_EMAIL_002", outcome: "unknown" });
  });

  it.each(["refusal"])("retries the existing FAILED communication after %s", async outcome => {
    if (outcome === "refusal") state.send.mockResolvedValueOnce({ data: null, error: { statusCode: 422, message: "private provider detail" } });
    else state.send.mockRejectedValueOnce(new Error("private transport detail"));
    expect(await decide("MCP", "ACCEPTED", true)).toMatchObject({ status: "ACCEPTED", emailed: false });
    expect(state.comms.get("cfp-accepted-submission-a")).toMatchObject({ status: "FAILED", sentAt: null });
    expect(await decide("MCP", "ACCEPTED", true)).toMatchObject({ status: "ACCEPTED", emailed: true });
    expect(state.send).toHaveBeenCalledTimes(2);
    expect(state.send.mock.calls.map(call => call[1])).toEqual([
      { idempotencyKey: "cfp-accepted-submission-a" }, { idempotencyKey: "cfp-accepted-submission-a" },
    ]);
  });
});

describe("#483 red acceptance expectations before production changes", () => {
  it.each(statuses)("MCP %s records the organizer decision feed with the actual caller", async status => {
    await decide("MCP", status, false);
    expect(state.feeds).toEqual([expect.objectContaining({
      eventId: "event-a", name: "cfp.decided", actorType: "AGENT", actorId: "caller-a",
      payload: expect.objectContaining({ summary: `CFP ${status.toLowerCase()}: Example talk` }),
    })]);
  });

  it("does not reattempt an unknown provider outcome on a notifying replay", async () => {
    state.send.mockRejectedValueOnce(new Error("private transport detail"));
    await decide("MCP", "ACCEPTED", true);
    await decide("MCP", "ACCEPTED", true);
    expect(state.send).toHaveBeenCalledTimes(1);
    expect(state.comms.get("cfp-accepted-submission-a")).toMatchObject({ status: "PENDING", sentAt: null });
    expect(await decide("MCP", "ACCEPTED", true)).toEqual({
      id: "submission-a", talkTitle: "Example talk", status: "ACCEPTED", emailed: false,
      emailError: "Email delivery outcome unknown. Check delivery before taking manual action.",
    });
  });
});


describe("#483 permission, identity, and unchanged nondecision status contracts", () => {
  it.each(["organizer single", "organizer bulk"] as const)("denies unauthorized %s without effects", async adapter => {
    state.admin.mockRejectedValueOnce(new Error("private auth detail"));
    expect(await decide(adapter, "ACCEPTED", true)).toEqual({ success: false, error: "Unauthorized" });
    expect(state.status).toBe("SUBMITTED");
    expect(state.feeds).toEqual([]);
    expect(state.audits).toEqual([]);
    expect(state.comms.size).toBe(0);
    expect(state.send).not.toHaveBeenCalled();
  });
  it("denies the organizer demo guard before any decision effect", async () => {
    state.demo.mockRejectedValueOnce(new Error("private database detail"));
    expect(await decide("organizer single", "ACCEPTED", true)).toEqual({ success: false, error: "Failed to update submission status" });
    expect(state.status).toBe("SUBMITTED");
    expect(state.feeds).toEqual([]);
    expect(state.audits).toEqual([]);
    expect(state.comms.size).toBe(0);
    expect(state.send).not.toHaveBeenCalled();
  });
  it("attributes a Clerk MCP decision to its actual human caller", async () => {
    const result = await setCfpStatus({ submissionId: "submission-a", status: "ACCEPTED" }, {
      ...ctx, principalType: "CLERK", clerkUserId: "human-a",
    });
    expect(result).toEqual({ id: "submission-a", talkTitle: "Example talk", status: "ACCEPTED", emailed: true });
    expect(state.feeds[0]).toMatchObject({ actorType: "HUMAN", actorId: "human-a" });
    expect(state.audits[0]).toMatchObject({ actorType: "HUMAN", actorId: "human-a", diff: { principalType: "CLERK", from: "SUBMITTED", to: "ACCEPTED", emailed: true } });
    expect(state.comms.get("cfp-accepted-submission-a")).toMatchObject({ triggeredBy: "human-a" });
  });
  it.each(["SUBMITTED", "UNDER_REVIEW", "CONFIRMED", "WITHDRAWN"])("keeps %s outside the decision feed and mail", async status => {
    await decide("organizer single", status, true);
    await decide("MCP", status, true);
    expect(state.status).toBe(status);
    expect(state.feeds).toEqual([]);
    expect(state.audits).toEqual([expect.objectContaining({ actorId: "caller-a", diff: { eventId: "event-a", from: status, to: status, emailed: false, principalType: "API_KEY" } })]);
    expect(state.comms.size).toBe(0);
    expect(state.send).not.toHaveBeenCalled();
  });
  it("keeps the exact bulk email-failure count for an unknown outcome", async () => {
    state.send.mockRejectedValueOnce(new Error("private transport detail"));
    expect(await decide("organizer bulk", "DECLINED", true)).toEqual({ success: true, updatedCount: 1, emailFailedCount: 1, errors: undefined,
      error: "Email delivery outcome unknown. Check delivery before taking manual action." });
    expect(state.status).toBe("DECLINED");
    expect(state.feeds).toHaveLength(1);
    expect(state.comms.get("cfp-declined-submission-a")).toMatchObject({ status: "PENDING" });
  });
});

describe('#483 organizer delivery results', () => {
  it.each([true, false])('returns the committed MCP result when audit metadata fails and delivery recorded=%s', async recorded => {
    const updateAudit = vi.spyOn(prisma.auditLog, 'update').mockRejectedValueOnce(new Error('private database detail'));
    if (!recorded) vi.spyOn(prisma.speakerComm, 'updateMany').mockRejectedValueOnce(new Error('private delivery log detail'));
    expect(await setCfpStatus({ submissionId: 'submission-a', status: 'ACCEPTED' }, ctx)).toEqual({
      id: 'submission-a', talkTitle: 'Example talk', status: 'ACCEPTED', emailed: true,
      ...(!recorded ? { emailError: 'Email delivery outcome unknown. Check delivery before taking manual action.' } : {}),
    });
    expect(updateAudit).toHaveBeenCalledTimes(1);
    expect(state.status).toBe('ACCEPTED');
    expect(state.feeds).toHaveLength(1);
    expect(state.audits).toEqual([expect.objectContaining({ diff: expect.objectContaining({ to: 'ACCEPTED', emailed: false }) })]);
    expect(state.comms.get('cfp-accepted-submission-a')).toMatchObject({ status: recorded ? 'SENT' : 'PENDING' });
    expect(state.log.mock.calls).toEqual([
      ...(!recorded ? [['Failed to update CFP email delivery log']] : []),
      ['Failed to update CFP decision audit metadata'],
    ]);
    const replay = await setCfpStatus({ submissionId: 'submission-a', status: 'ACCEPTED' }, ctx);
    expect(replay).toEqual({ id: 'submission-a', talkTitle: 'Example talk', status: 'ACCEPTED', emailed: false,
      ...(!recorded ? { emailError: 'Email delivery outcome unknown. Check delivery before taking manual action.' } : {}),
    });
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  it.each(['organizer single', 'organizer bulk'] as const)('%s retains unknown, refusal, and accepted-but-unrecorded outcomes', async adapter => {
    for (const outcome of ['unknown', 'refused', 'accepted but unrecorded']) {
      state.comms.clear();
      state.send.mockReset().mockResolvedValue({ data: { id: 'delivery-a' }, error: null });
      if (outcome === 'unknown') state.send.mockRejectedValueOnce(new Error('private transport detail'));
      if (outcome === 'refused') state.send.mockResolvedValueOnce({ data: null, error: { statusCode: 422, message: 'private refusal' } });
      if (outcome === 'accepted but unrecorded') vi.spyOn(prisma.speakerComm, 'updateMany').mockRejectedValueOnce(new Error('private database detail'));
      const result = await decide(adapter, 'ACCEPTED', true);
      const unknown = 'Email delivery outcome unknown. Check delivery before taking manual action.';
      if (adapter === 'organizer single') expect(result).toMatchObject({ success: true,
        emailSent: outcome === 'accepted but unrecorded', emailError: outcome === 'refused' ? 'Email delivery failed' : unknown });
      else expect(result).toEqual({ success: true, updatedCount: 1, emailFailedCount: 1, errors: undefined,
        error: outcome === 'refused' ? undefined : unknown });
      expect(state.comms.get('cfp-accepted-submission-a')).toMatchObject({ status: outcome === 'refused' ? 'FAILED' : 'PENDING' });
      await decide(adapter, 'ACCEPTED', true);
      expect(state.send).toHaveBeenCalledTimes(outcome === 'refused' ? 2 : 1);
      expect(state.send.mock.calls.map(call => call[1])).toEqual(Array(outcome === 'refused' ? 2 : 1).fill({ idempotencyKey: 'cfp-accepted-submission-a' }));
    }
  });
});

describe.each(['single', 'bulk'])('#483 %s notification input boundary', entry => {
  const invoke = (status: string, options: unknown) => entry === 'single'
    ? Reflect.apply(updateCfpSubmissionStatus, undefined, ['submission-a', status, options])
    : Reflect.apply(bulkUpdateCfpSubmissionStatus, undefined, [['submission-a'], status, options]);

  it.each([undefined, {}, { notify: undefined }, { notify: true }, { notify: false }])('honors valid options %j', async options => {
    const result = await invoke('ACCEPTED', options);
    expect(result.success).toBe(true);
    expect(state.status).toBe('ACCEPTED');
    expect(state.feeds).toHaveLength(1);
    const count = options?.notify === false ? 0 : 1;
    expect(state.send).toHaveBeenCalledTimes(count);
    expect(state.comms.size).toBe(count);
    if (count) expect(state.comms.get('cfp-accepted-submission-a')).toMatchObject({ status: 'SENT' });
  });

  it.each(['false', 'true', null, 0, 1, [], {}])('rejects notify=%j before any read, write, or send', async notify => {
    const read = vi.spyOn(prisma.cfpSubmission, 'findUnique');
    const write = vi.spyOn(prisma.cfpSubmission, 'update');
    for (const status of ['ACCEPTED', 'SUBMITTED']) {
      expect(await invoke(status, { notify })).toEqual({ success: false,
        error: entry === 'single' ? 'Failed to update submission status' : 'Failed to update submission statuses' });
    }
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(state.status).toBe('SUBMITTED');
    expect(state.feeds).toEqual([]);
    expect(state.audits).toEqual([]);
    expect(state.comms.size).toBe(0);
    expect(state.send).not.toHaveBeenCalled();
    expect(state.log.mock.calls).toEqual(Array(2).fill([entry === 'single'
      ? 'Error updating CFP submission status' : 'Error bulk updating CFP statuses']));
  });
});
