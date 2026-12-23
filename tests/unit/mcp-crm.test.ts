/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockEventFindUnique,
  mockEventFindMany,
  mockEventSponsorFindMany,
  mockEventSponsorFindFirst,
  mockCrmContactFindMany,
  mockCrmContactFindFirst,
  mockCrmContactLinkFindMany,
  mockCrmContactLinkFindFirst,
  mockCrmNoteCreate,
  mockCrmActivityCreate,
  mockAuditLogCreate,
  mockGetCrmSubjectBundle,
} = vi.hoisted(() => ({
  mockEventFindUnique: vi.fn(),
  mockEventFindMany: vi.fn(),
  mockEventSponsorFindMany: vi.fn(),
  mockEventSponsorFindFirst: vi.fn(),
  mockCrmContactFindMany: vi.fn(),
  mockCrmContactFindFirst: vi.fn(),
  mockCrmContactLinkFindMany: vi.fn(),
  mockCrmContactLinkFindFirst: vi.fn(),
  mockCrmNoteCreate: vi.fn(),
  mockCrmActivityCreate: vi.fn(),
  mockAuditLogCreate: vi.fn(),
  mockGetCrmSubjectBundle: vi.fn(),
}));

vi.mock("../../src/lib/db", () => ({
  prisma: {
    event: {
      findUnique: mockEventFindUnique,
      findMany: mockEventFindMany,
    },
    eventSponsor: {
      findMany: mockEventSponsorFindMany,
      findFirst: mockEventSponsorFindFirst,
      update: vi.fn(),
    },
    crmContact: {
      findMany: mockCrmContactFindMany,
      findFirst: mockCrmContactFindFirst,
    },
    crmContactLink: {
      findMany: mockCrmContactLinkFindMany,
      findFirst: mockCrmContactLinkFindFirst,
    },
    crmNote: { create: mockCrmNoteCreate, findMany: vi.fn() },
    crmTask: { create: vi.fn(), findMany: vi.fn(), groupBy: vi.fn() },
    crmTag: { upsert: vi.fn(), findMany: vi.fn() },
    crmTagAssignment: { upsert: vi.fn(), findMany: vi.fn() },
    crmActivity: { create: mockCrmActivityCreate, findMany: vi.fn() },
    organization: { findFirst: vi.fn().mockResolvedValue({ id: "org_1" }) },
    auditLog: { create: mockAuditLogCreate },
    registration: { findMany: vi.fn(), findFirst: vi.fn() },
    cfpSubmission: { findMany: vi.fn(), findFirst: vi.fn() },
    sponsor: { findFirst: vi.fn() },
    vendor: { findMany: vi.fn(), findFirst: vi.fn() },
    volunteerSignup: { findMany: vi.fn(), findFirst: vi.fn() },
  },
}));

vi.mock("../../src/lib/crm/subject-bundle", () => ({
  getCrmSubjectBundle: mockGetCrmSubjectBundle,
}));

import {
  CRM_PIPELINE_STAGES,
  pipelineStageWriteSideEffects,
} from "../../src/lib/crm/local-core";
import {
  crmWriteIsDryRun,
  crmAddNote,
  crmUnrenewedSponsors,
  MCP_CRM_TOOLS,
} from "../../src/lib/mcp-crm";
import {
  authorizeToolCall,
  type McpAuthContext,
} from "../../src/lib/mcp-acl";
import { MCP_TOOLS, toolsForRole } from "../../src/lib/mcp-server";
import { listUnrenewedSponsors, listSupportCases } from "../../src/lib/crm/local";

const eventAdmin: McpAuthContext = {
  keyId: "k1",
  eventId: "evt_2026",
  scopes: ["mcp"],
  role: "event_admin",
};

describe("crmWriteIsDryRun (F-25)", () => {
  it("defaults to dry-run", () => {
    expect(crmWriteIsDryRun({})).toBe(true);
    expect(crmWriteIsDryRun({ dryRun: true })).toBe(true);
  });

  it("applies when dryRun=false or confirm=true", () => {
    expect(crmWriteIsDryRun({ dryRun: false })).toBe(false);
    expect(crmWriteIsDryRun({ confirm: true })).toBe(false);
    expect(crmWriteIsDryRun({ dryRun: "false" as unknown as boolean })).toBe(
      false,
    );
  });
});

describe("MCP CRM registry + ACL", () => {
  it("registers all CRM tools on the live MCP_TOOLS registry", () => {
    const names = MCP_TOOLS.map((t) => t.name);
    for (const tool of MCP_CRM_TOOLS) {
      expect(names).toContain(tool.name);
    }
    expect(MCP_CRM_TOOLS.length).toBeGreaterThanOrEqual(9);
  });

  it("hides CRM tools from read-only keys; shows them to event_admin", () => {
    const readOnly = toolsForRole(null).map((t) => t.name);
    expect(readOnly).not.toContain("crm_search_contacts");
    expect(readOnly).not.toContain("crm_add_note");

    const event = toolsForRole("event_admin").map((t) => t.name);
    expect(event).toContain("crm_search_contacts");
    expect(event).toContain("crm_unrenewed_sponsors");
    expect(event).toContain("crm_add_note");
    expect(event).toContain("crm_set_pipeline_stage");
  });

  it("authorizeToolCall enforces event scope on CRM event-tier tools", () => {
    const ok = authorizeToolCall("event", eventAdmin, "evt_2026");
    expect(ok.ok).toBe(true);

    const mismatch = authorizeToolCall("event", eventAdmin, "evt_other");
    expect(mismatch.ok).toBe(false);

    const readOnlyDenied = authorizeToolCall(
      "event",
      { ...eventAdmin, role: null },
      "evt_2026",
    );
    expect(readOnlyDenied.ok).toBe(false);
  });

  it("documents dry-run in write tool schemas", () => {
    const writes = MCP_CRM_TOOLS.filter((t) => t.write);
    expect(writes.length).toBe(4);
    for (const w of writes) {
      expect(w.inputSchema.properties.dryRun).toBeDefined();
      expect(w.description.toLowerCase()).toMatch(/dry.?run/);
    }
  });
});

describe("crm_get_subject focused bundle boundary", () => {
  const subjectTool = MCP_CRM_TOOLS.find(
    (tool) => tool.name === "crm_get_subject",
  )!;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses authorized event scope, delegates exact arguments, and preserves the response shape", async () => {
    const bundle = {
      subject: {
        kind: "SPEAKER",
        id: "speaker-1",
        name: "Ada",
        email: "ada@example.test",
        organization: "Analytical Engines",
        roles: ["Speaker"],
        extra: {},
      },
      notes: [],
      tasks: [],
      tags: [],
      activities: [],
      timeline: [
        {
          id: "activity-1",
          kind: "note_added",
          summary: "Note added",
          at: "2026-08-29T12:00:00.000Z",
          source: "crm",
        },
      ],
    };
    mockGetCrmSubjectBundle.mockResolvedValue(bundle);

    await expect(
      subjectTool.handler(
        {
          eventId: "attacker-controlled-event",
          subjectKind: "SPEAKER",
          subjectId: "speaker-1",
        },
        eventAdmin,
        "evt_2026",
      ),
    ).resolves.toEqual({ eventId: "evt_2026", ...bundle });
    expect(mockGetCrmSubjectBundle).toHaveBeenCalledTimes(1);
    expect(mockGetCrmSubjectBundle).toHaveBeenCalledWith(
      "evt_2026",
      "SPEAKER",
      "speaker-1",
    );
  });

  it("preserves the stable not-found error", async () => {
    mockGetCrmSubjectBundle.mockResolvedValue(null);

    await expect(
      subjectTool.handler(
        { subjectKind: "SPEAKER", subjectId: "missing" },
        eventAdmin,
        "evt_2026",
      ),
    ).rejects.toThrow("Subject not found for this event");
    expect(mockGetCrmSubjectBundle).toHaveBeenCalledWith(
      "evt_2026",
      "SPEAKER",
      "missing",
    );
  });
});

describe("crm_get_contact_history event scope", () => {
  const contactHistoryTool = MCP_CRM_TOOLS.find(
    (tool) => tool.name === "crm_get_contact_history",
  )!;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("denies an unlinked contact before running the org-scoped history query", async () => {
    mockCrmContactLinkFindFirst.mockResolvedValue(null);

    await expect(
      contactHistoryTool.handler(
        { contactId: "contact-foreign" },
        eventAdmin,
        "evt_2026",
      ),
    ).rejects.toThrow("Contact is not associated with this event");

    expect(mockCrmContactLinkFindFirst).toHaveBeenCalledWith({
      where: { contactId: "contact-foreign", eventId: "evt_2026" },
      select: { id: true },
    });
    expect(mockCrmContactFindFirst).not.toHaveBeenCalled();
  });

  it("queries org-scoped history only after the event link is proven", async () => {
    mockCrmContactLinkFindFirst.mockResolvedValue({ id: "link-1" });
    mockCrmContactFindFirst.mockResolvedValue(null);

    await expect(
      contactHistoryTool.handler(
        { contactId: "contact-1" },
        eventAdmin,
        "evt_2026",
      ),
    ).resolves.toEqual({
      available: true,
      contact: null,
      roles: [],
      reason: "Contact not found",
    });

    expect(mockCrmContactFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "contact-1", organizationId: "org_1" },
      }),
    );
    expect(mockCrmContactLinkFindFirst.mock.invocationCallOrder[0]).toBeLessThan(
      mockCrmContactFindFirst.mock.invocationCallOrder[0],
    );
  });
});

describe("pipelineStageWriteSideEffects", () => {
  it("PAID sets paid true; other stages clear paid", () => {
    expect(pipelineStageWriteSideEffects("PAID")).toEqual({
      pipelineStage: "PAID",
      paid: true,
    });
    expect(pipelineStageWriteSideEffects("PROPOSAL").paid).toBe(false);
    expect(CRM_PIPELINE_STAGES).toContain("LEAD");
  });
});

describe("crm_add_note dry-run vs apply", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockEventSponsorFindFirst.mockResolvedValue({
      id: "deal_1",
      paid: false,
      pipelineStage: "PROPOSAL",
      pipelineAmountCents: 10000,
      expectedCloseAt: null,
      notes: null,
      boothNumber: null,
      sponsor: {
        companyName: "Acme",
        contactName: "Pat",
        contactEmail: "a@acme.test",
      },
      tier: { name: "Gold" },
    });
  });

  it("dry-run does not create a note", async () => {
    const result = await crmAddNote(
      {
        eventId: "evt_2026",
        subjectKind: "EVENT_SPONSOR",
        subjectId: "deal_1",
        body: "Follow up on renewal",
      },
      eventAdmin,
      "evt_2026",
    );
    expect(result).toMatchObject({ ok: true, dryRun: true });
    expect(mockCrmNoteCreate).not.toHaveBeenCalled();
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
  });

  it("apply path creates note + audit when dryRun=false", async () => {
    mockCrmNoteCreate.mockResolvedValue({ id: "note_1" });
    mockCrmActivityCreate.mockResolvedValue({ id: "act_1" });
    mockAuditLogCreate.mockResolvedValue({ id: "aud_1" });

    const result = await crmAddNote(
      {
        eventId: "evt_2026",
        subjectKind: "EVENT_SPONSOR",
        subjectId: "deal_1",
        body: "Follow up on renewal",
        dryRun: false,
      },
      eventAdmin,
      "evt_2026",
    );
    expect(result).toMatchObject({
      ok: true,
      dryRun: false,
      applied: { noteId: "note_1" },
    });
    expect(mockCrmNoteCreate).toHaveBeenCalled();
    expect(mockAuditLogCreate).toHaveBeenCalled();
  });
});

describe("listUnrenewedSponsors", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns prior sponsors missing from the target year", async () => {
    mockEventFindMany.mockResolvedValue([
      {
        id: "evt_2025",
        name: "Conf 2025",
        slug: "conf-2025",
        startDate: new Date("2025-06-01T00:00:00Z"),
      },
      {
        id: "evt_2026",
        name: "Conf 2026",
        slug: "conf-2026",
        startDate: new Date("2026-06-01T00:00:00Z"),
      },
    ]);

    mockEventSponsorFindMany
      .mockResolvedValueOnce([
        {
          id: "deal_acme_25",
          eventId: "evt_2025",
          paid: true,
          pipelineStage: "PAID",
          event: { id: "evt_2025", name: "Conf 2025" },
          tier: { name: "Gold" },
          sponsor: {
            id: "sp_acme",
            companyName: "Acme Corp",
            contactEmail: "spon@acme.test",
          },
        },
        {
          id: "deal_beta_25",
          eventId: "evt_2025",
          paid: true,
          pipelineStage: "PAID",
          event: { id: "evt_2025", name: "Conf 2025" },
          tier: { name: "Silver" },
          sponsor: {
            id: "sp_beta",
            companyName: "Beta Inc",
            contactEmail: "spon@beta.test",
          },
        },
      ])
      // target deals — only Beta renewed
      .mockResolvedValueOnce([
        {
          id: "deal_beta_26",
          eventId: "evt_2026",
          sponsor: {
            companyName: "Beta Inc",
            contactEmail: "spon@beta.test",
          },
        },
      ]);

    mockCrmContactFindMany.mockResolvedValue([
      { id: "c_beta", email: "spon@beta.test" },
    ]);
    mockCrmContactLinkFindMany.mockResolvedValue([
      { contactId: "c_beta", subjectId: "deal_beta_26" },
    ]);
    mockEventSponsorFindMany.mockResolvedValueOnce([{ id: "deal_beta_26" }]);

    const result = await listUnrenewedSponsors({
      priorYear: 2025,
      targetYear: 2026,
    });

    expect(result.priorEvents).toHaveLength(1);
    expect(result.targetEvents).toHaveLength(1);
    expect(result.unrenewed.map((u) => u.companyName)).toEqual(["Acme Corp"]);
    expect(result.unrenewed[0].priorDeals[0].tierName).toBe("Gold");
  });
});

describe("listSupportCases degrade", () => {
  it("returns available=false when SupportCase delegate is missing", async () => {
    const result = await listSupportCases({ status: "OPEN" });
    expect(result.available).toBe(false);
    expect(result.cases).toEqual([]);
    expect(result.reason).toMatch(/SupportCase|not available/i);
  });
});

describe("crmUnrenewedSponsors handler requires year or event selectors", () => {
  it("throws when priorYear/priorEventId is missing", async () => {
    await expect(
      crmUnrenewedSponsors({}, eventAdmin, "evt_2026"),
    ).rejects.toThrow(/priorYear|priorEventId/i);
  });
});

it('crm_get_subject preserves both sponsor invoice read fields and remains read-only', async () => {
  const tool = MCP_CRM_TOOLS.find(candidate => candidate.name === 'crm_get_subject')!;
  const bundle = { subject: { kind: 'EVENT_SPONSOR', id: 'deal', extra: { paid: 'no', invoiceSentDate: '2026-12-17', invoiceReference: 'ref 😀' } }, notes: [], tasks: [], tags: [], activities: [], timeline: [] };
  mockGetCrmSubjectBundle.mockResolvedValue(bundle);
  expect(await tool.handler({ subjectKind: 'EVENT_SPONSOR', subjectId: 'deal' }, eventAdmin, 'evt_2026')).toEqual({ eventId: 'evt_2026', ...bundle });
  expect(tool.write).toBe(false);
  expect(MCP_CRM_TOOLS.filter(candidate => candidate.write && candidate.name.includes('invoice'))).toEqual([]);
});
