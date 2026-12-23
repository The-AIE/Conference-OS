/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * MCP legal / policy tools (#2084).
 * Router cases go through handleMcpRequest. Assertions are on Prisma
 * call data and on whether a refused call touched a legal row — not on
 * a success string standing in for the write.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { CRM_PIPELINE_STAGE_KEYS } from "../../src/lib/crm/registry";

const {
  mockEventFindUnique,
  mockEventUpdate,
  mockPolicyFindMany,
  mockPolicyFindUnique,
  mockPolicyCreate,
  mockPolicyUpdate,
  mockLegalFindMany,
  mockLegalFindUnique,
  mockLegalUpsert,
  mockOrgFindFirst,
  mockOrgCreate,
  mockPipelineFindUnique,
  mockPipelineCreate,
  mockStageFindMany,
  mockStageCreate,
  mockAuditLogCreate,
  mockExecuteRaw,
  mockTransaction,
  mockRevalidatePath,
} = vi.hoisted(() => ({
  mockEventFindUnique: vi.fn(),
  mockEventUpdate: vi.fn(),
  mockPolicyFindMany: vi.fn(),
  mockPolicyFindUnique: vi.fn(),
  mockPolicyCreate: vi.fn(),
  mockPolicyUpdate: vi.fn(),
  mockLegalFindMany: vi.fn(),
  mockLegalFindUnique: vi.fn(),
  mockLegalUpsert: vi.fn(),
  mockOrgFindFirst: vi.fn(),
  mockOrgCreate: vi.fn(),
  mockPipelineFindUnique: vi.fn(),
  mockPipelineCreate: vi.fn(),
  mockStageFindMany: vi.fn(),
  mockStageCreate: vi.fn(),
  mockAuditLogCreate: vi.fn(),
  mockExecuteRaw: vi.fn(),
  mockTransaction: vi.fn(),
  mockRevalidatePath: vi.fn(),
}));

const txClient = {
  $executeRaw: mockExecuteRaw,
  event: { findUnique: mockEventFindUnique, update: mockEventUpdate },
  eventPolicy: {
    findMany: mockPolicyFindMany,
    findUnique: mockPolicyFindUnique,
    create: mockPolicyCreate,
    update: mockPolicyUpdate,
  },
  organization: { findFirst: mockOrgFindFirst, create: mockOrgCreate },
  organizationLegalDocument: {
    findMany: mockLegalFindMany,
    findUnique: mockLegalFindUnique,
    upsert: mockLegalUpsert,
  },
  crmPipeline: { findUnique: mockPipelineFindUnique, create: mockPipelineCreate },
  crmPipelineStageDef: { findMany: mockStageFindMany, create: mockStageCreate },
  auditLog: { create: mockAuditLogCreate },
};

vi.mock("next/cache", () => ({
  revalidatePath: mockRevalidatePath,
  // site-footer-write.ts is loaded with the MCP registry and imports this.
  revalidateTag: vi.fn(),
}));

vi.mock("../../src/lib/db", () => ({
  prisma: {
    $transaction: mockTransaction,
    event: { findUnique: mockEventFindUnique, update: mockEventUpdate },
    eventPolicy: {
      findMany: mockPolicyFindMany,
      findUnique: mockPolicyFindUnique,
      create: mockPolicyCreate,
      update: mockPolicyUpdate,
    },
    organization: { findFirst: mockOrgFindFirst, create: mockOrgCreate },
    organizationLegalDocument: {
      findMany: mockLegalFindMany,
      findUnique: mockLegalFindUnique,
      upsert: mockLegalUpsert,
    },
    crmPipeline: { findUnique: mockPipelineFindUnique, create: mockPipelineCreate },
    crmPipelineStageDef: { findMany: mockStageFindMany, create: mockStageCreate },
    auditLog: { create: mockAuditLogCreate },
  },
}));

import {
  CLERK_MCP_ADMIN_ROLE,
  DEFAULT_SCOPES_FOR_ROLE,
  MCP_SCOPE_LEGAL_WRITE,
  type McpAuthContext,
} from "../../src/lib/mcp-acl";
import {
  legalWriteIsDryRun,
  listLegalDocuments,
  updateEventPolicies,
  upsertEventCustomPolicy,
} from "../../src/lib/mcp-policies";
import { handleMcpRequest, MCP_TOOLS, toolsForRole } from "../../src/lib/mcp-server";

const EVENT_A = "evt_a";
const EVENT_B = "evt_b";
const MISSING_EVENT = {
  code: -32000,
  message: "Event not found",
  data: { code: "ERR_API_002", status: 404 },
};
const ORG_ID = "org_1";
const POLICY_TOOLS = [
  "list_event_policies",
  "update_event_policies",
  "upsert_event_custom_policy",
  "list_legal_documents",
  "upsert_legal_document",
] as const;
const LEGAL_WRITE_TOOLS = [
  "update_event_policies",
  "upsert_event_custom_policy",
  "list_legal_documents",
  "upsert_legal_document",
] as const;

function baseEvent() {
  return {
    id: EVENT_A,
    slug: "example-conf-2027",
    termsOfService: "existing terms",
    codeOfConduct: "existing conduct",
    refundPolicy: "existing refund",
    privacyPolicy: null as string | null,
    photoPolicy: null as string | null,
    accessibilityPolicy: null as string | null,
    customPolicies: [
      { id: "pol_pub", title: "Photo", body: "pub", isPublished: true, displayOrder: 0 },
      { id: "pol_draft", title: "Internal", body: "secret", isPublished: false, displayOrder: 1 },
    ],
  };
}

function policyRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "pol_1",
    eventId: EVENT_A,
    title: "Photo Release",
    body: "Bring a camera.",
    isPublished: true,
    displayOrder: 0,
    ...overrides,
  };
}

function key(overrides: Partial<McpAuthContext> = {}): McpAuthContext {
  return {
    keyId: "key_1",
    eventId: EVENT_A,
    scopes: ["mcp", MCP_SCOPE_LEGAL_WRITE],
    role: "event_admin",
    ...overrides,
  };
}

function systemKey(overrides: Partial<McpAuthContext> = {}): McpAuthContext {
  return key({ eventId: null, ...overrides });
}

function parseResult(response: { result?: unknown; error?: { code: number; message: string } }) {
  expect(response.error).toBeUndefined();
  const content = (response.result as { content: Array<{ text: string }> }).content;
  return JSON.parse(content[0]!.text) as Record<string, unknown>;
}

async function callTool(name: string, args: Record<string, unknown>, ctx: McpAuthContext) {
  return handleMcpRequest(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    ctx
  );
}

function expectNoLegalRead() {
  expect(mockLegalFindMany).not.toHaveBeenCalled();
  expect(mockLegalFindUnique).not.toHaveBeenCalled();
  expect(mockLegalUpsert).not.toHaveBeenCalled();
}

function templateText(strings: unknown): string {
  return Array.from(strings as ArrayLike<string>).join("");
}

/**
 * The transaction callback receives a distinct auditLog.create. Marking
 * `committed` only after the callback resolves is the stand-in for PostgreSQL
 * committing. An audit throw on the transaction client must reject the
 * callback (committed stays false). An audit throw on the root client, or
 * after the callback returns, leaves committed true.
 */
function installAuditRollback() {
  let committed = false;
  const txAudit = vi.fn().mockRejectedValue(new Error("connection reset"));
  mockAuditLogCreate.mockRejectedValue(new Error("connection reset"));
  mockTransaction.mockImplementation(async (fn: (tx: typeof txClient) => Promise<unknown>) => {
    if (typeof fn !== "function") return fn;
    const result = await fn({
      ...txClient,
      auditLog: { create: txAudit },
    });
    committed = true;
    return result;
  });
  return {
    txAudit,
    committed: () => committed,
  };
}

function expectNoPolicyWrite() {
  expect(mockEventUpdate).not.toHaveBeenCalled();
  expect(mockPolicyCreate).not.toHaveBeenCalled();
  expect(mockPolicyUpdate).not.toHaveBeenCalled();
  expect(mockAuditLogCreate).not.toHaveBeenCalled();
  expect(mockRevalidatePath).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  mockEventFindUnique.mockImplementation(async (args: { where: { id?: string } }) => {
    if (args?.where?.id === EVENT_A) return baseEvent();
    return null;
  });
  mockEventUpdate.mockResolvedValue({ id: EVENT_A, slug: "example-conf-2027" });
  mockPolicyFindMany.mockResolvedValue([]);
  mockPolicyFindUnique.mockResolvedValue(null);
  mockPolicyCreate.mockImplementation(async (args: { data: Record<string, unknown> }) => ({
    id: "pol_new",
    ...args.data,
  }));
  mockPolicyUpdate.mockImplementation(
    async (args: { where: { id: string }; data: Record<string, unknown> }) => ({
      id: args.where.id,
      eventId: EVENT_A,
      title: "Photo Release",
      body: "Bring a camera.",
      isPublished: true,
      displayOrder: 0,
      ...args.data,
    })
  );
  mockLegalFindMany.mockResolvedValue([]);
  mockLegalFindUnique.mockResolvedValue(null);
  mockLegalUpsert.mockImplementation(async (args: { create: Record<string, unknown> }) => ({
    id: "doc_1",
    effectiveDate: null,
    ...args.create,
  }));
  mockOrgFindFirst.mockResolvedValue({ id: ORG_ID, featuredEventId: null });
  mockOrgCreate.mockResolvedValue({ id: "org_created", featuredEventId: null, name: "ConferenceOS" });
  mockPipelineFindUnique.mockResolvedValue({ id: "pipe_1" });
  mockPipelineCreate.mockResolvedValue({ id: "pipe_1" });
  mockStageFindMany.mockImplementation(async () =>
    CRM_PIPELINE_STAGE_KEYS.map((stageKey) => ({ id: stageKey, key: stageKey }))
  );
  mockStageCreate.mockResolvedValue({ id: "stage_1" });
  mockAuditLogCreate.mockResolvedValue({ id: "audit_1" });
  mockExecuteRaw.mockResolvedValue(0);
  mockTransaction.mockImplementation(async (fn: (tx: typeof txClient) => Promise<unknown>) => {
    if (typeof fn !== "function") return fn;
    return fn(txClient);
  });
});

describe("registry and scope gate", () => {
  it("registers five tools; legal:write is on the descriptor and the ACL, except list_event_policies", () => {
    for (const name of POLICY_TOOLS) {
      const def = MCP_TOOLS.find((tool) => tool.name === name);
      expect(def, name).toBeDefined();
      const listed = toolsForRole("event_admin").some((tool) => tool.name === name);
      expect(listed, name).toBe(true);
    }
    for (const name of LEGAL_WRITE_TOOLS) {
      const def = MCP_TOOLS.find((tool) => tool.name === name);
      expect(def?.acl.requiredScopes, name).toEqual([MCP_SCOPE_LEGAL_WRITE]);
    }
    const list = MCP_TOOLS.find((tool) => tool.name === "list_event_policies");
    expect(list?.acl.requiredScopes).toBeUndefined();
    expect(list?.acl.minRole).toBe("event_admin");
  });

  it("tools/list is role-only: a principal without legal:write still sees the write tools", async () => {
    const res = await handleMcpRequest(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      key({ scopes: ["mcp"], eventId: null })
    );
    const names = (
      (res.result as { tools: Array<{ name: string }> }).tools
    ).map((tool) => tool.name);
    for (const name of POLICY_TOOLS) expect(names).toContain(name);
    expect(toolsForRole(null).map((tool) => tool.name)).not.toContain("list_event_policies");
  });

  it("refuses legal:write tools at tools/call with -32003 and does not read legal rows", async () => {
    const ctx = systemKey({ scopes: ["mcp"], role: "cos_admin" });
    for (const name of LEGAL_WRITE_TOOLS) {
      mockLegalFindMany.mockClear();
      mockLegalFindUnique.mockClear();
      mockLegalUpsert.mockClear();
      mockOrgFindFirst.mockClear();
      mockEventUpdate.mockClear();
      const res = await callTool(
        name,
        name === "upsert_legal_document"
          ? { docType: "TERMS", title: "T", body: "Body", isPublished: true, dryRun: false }
          : name === "list_legal_documents"
            ? {}
            : { eventId: EVENT_A, refundPolicy: "x", dryRun: false },
        name.startsWith("list_legal") || name.startsWith("upsert_legal")
          ? ctx
          : key({ scopes: ["mcp"] })
      );
      expect(res.error?.code, name).toBe(-32003);
      expect(res.error?.message, name).toMatch(/legal:write/);
      expectNoLegalRead();
      expect(mockEventUpdate).not.toHaveBeenCalled();
      expect(mockOrgFindFirst).not.toHaveBeenCalled();
    }
  });

  it("list_event_policies does not require legal:write and returns unpublished rows", async () => {
    const res = await callTool("list_event_policies", {}, key({ scopes: ["mcp"] }));
    const body = parseResult(res);
    const custom = body.customPolicies as Array<{ id: string; isPublished: boolean }>;
    expect(custom.map((row) => row.id)).toEqual(["pol_pub", "pol_draft"]);
    expect(custom.find((row) => row.id === "pol_draft")?.isPublished).toBe(false);
    expect(mockEventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: EVENT_A },
        select: expect.objectContaining({
          customPolicies: {
            orderBy: { displayOrder: "asc" },
            select: {
              id: true,
              title: true,
              body: true,
              isPublished: true,
              displayOrder: true,
            },
          },
        }),
      })
    );
  });

  it("does not put legal:write on DEFAULT_SCOPES_FOR_ROLE", () => {
    for (const scopes of Object.values(DEFAULT_SCOPES_FOR_ROLE)) {
      expect(scopes).not.toContain(MCP_SCOPE_LEGAL_WRITE);
    }
  });

  it("describes plain text versus markdown, the token lag, and the versioning limit", () => {
    for (const name of ["list_event_policies", "update_event_policies", "upsert_event_custom_policy"]) {
      const def = MCP_TOOLS.find((tool) => tool.name === name)!;
      expect(def.description).toMatch(/whitespace-pre-wrap/);
      expect(def.description).toMatch(/not markdown/);
    }
    const upsert = MCP_TOOLS.find((tool) => tool.name === "upsert_legal_document")!;
    expect(upsert.description).toMatch(/markdown/);
    expect(upsert.description).toMatch(/TermsAcceptance/);
    expect(upsert.description).toMatch(/24 hours/);
    expect(upsert.behaviorSummary).toMatch(/force-dynamic/);
    const list = MCP_TOOLS.find((tool) => tool.name === "list_legal_documents")!;
    expect(list.description).toMatch(/24 hours/);
  });
});

describe("router noEventTarget via handleMcpRequest", () => {
  it("lets a system-wide principal call org tools with no eventId", async () => {
    mockLegalFindMany.mockResolvedValue([
      {
        id: "d1",
        docType: "TERMS",
        title: "Draft terms",
        body: "draft",
        isPublished: false,
        effectiveDate: null,
        organizationId: ORG_ID,
      },
    ]);
    const res = await callTool("list_legal_documents", {}, systemKey());
    const body = parseResult(res);
    const documents = body.documents as Array<{
      docType: string;
      document: { isPublished: boolean } | null;
    }>;
    expect(documents.find((doc) => doc.docType === "TERMS")?.document?.isPublished).toBe(false);
    expect(documents.find((doc) => doc.docType === "PRIVACY")?.document).toBeNull();
    expect(mockLegalFindMany).toHaveBeenCalledWith({ where: { organizationId: ORG_ID } });
    expect(mockOrgCreate).not.toHaveBeenCalled();
  });

  it("still allows that call when the client passes a dummy eventId, and does not use it", async () => {
    const res = await callTool(
      "list_legal_documents",
      { eventId: "evt_dummy" },
      systemKey()
    );
    expect(res.error).toBeUndefined();
    expect(mockLegalFindMany).toHaveBeenCalledWith({ where: { organizationId: ORG_ID } });
  });

  it("refuses an event-scoped principal before any organization or legal-row read", async () => {
    const ctx = key({ eventId: EVENT_A });
    for (const name of ["list_legal_documents", "upsert_legal_document"] as const) {
      mockOrgFindFirst.mockClear();
      mockLegalFindMany.mockClear();
      mockLegalFindUnique.mockClear();
      mockLegalUpsert.mockClear();
      const res = await callTool(
        name,
        name === "list_legal_documents"
          ? {}
          : {
              docType: "TERMS",
              title: "T",
              body: "Body text",
              isPublished: false,
              dryRun: false,
            },
        ctx
      );
      expect(res.error?.code, name).toBe(-32003);
      expect(res.error?.message, name).toMatch(/event-scoped/);
      expect(mockOrgFindFirst).not.toHaveBeenCalled();
      expectNoLegalRead();
    }
  });

  it("does not relax step 4 for ordinary event tools", async () => {
    const res = await callTool(
      "update_event_policies",
      { refundPolicy: "x", dryRun: false },
      systemKey()
    );
    expect(res.error?.code).toBe(-32602);
    expect(res.error?.message).toMatch(/eventId is required/);
    expect(mockEventFindUnique).not.toHaveBeenCalled();
    expectNoPolicyWrite();
  });

  it("list_event_policies is not-found for a missing event id and does not return an empty policy list", async () => {
    const res = await callTool(
      "list_event_policies",
      { eventId: "evt_missing" },
      systemKey()
    );
    expect(res.error).toEqual(MISSING_EVENT);
    expect(res.error?.message).not.toBe("Internal server error");
    expect(res.result).toBeUndefined();
    expect(mockEventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "evt_missing" } })
    );
  });

  it("the org-wide handler itself refuses an event-scoped principal before listing", async () => {
    await expect(listLegalDocuments({}, key({ eventId: EVENT_A }), null)).rejects.toThrow(
      /event-scoped/
    );
    expect(mockOrgFindFirst).not.toHaveBeenCalled();
    expectNoLegalRead();
  });

  it("refuses a read-only principal from list_event_policies", async () => {
    const res = await callTool("list_event_policies", { eventId: EVENT_A }, key({ role: null, scopes: ["mcp"] }));
    expect(res.error?.code).toBe(-32003);
    expect(mockEventFindUnique).not.toHaveBeenCalled();
  });
});

describe("update_event_policies", () => {
  it("dryRun omitted writes nothing and no AuditLog; dryRun false writes one row", async () => {
    const preview = await callTool(
      "update_event_policies",
      { refundPolicy: "new refund" },
      key()
    );
    expect(parseResult(preview).dryRun).toBe(true);
    expect(mockEventFindUnique).toHaveBeenCalled();
    expectNoPolicyWrite();

    mockAuditLogCreate.mockClear();
    mockEventUpdate.mockClear();
    const committed = await callTool(
      "update_event_policies",
      { refundPolicy: "new refund", photoPolicy: "pic", dryRun: false },
      key()
    );
    expect(committed.error).toBeUndefined();
    expect(mockEventUpdate).toHaveBeenCalledTimes(1);
    expect(mockEventUpdate).toHaveBeenCalledWith({
      where: { id: EVENT_A },
      data: { refundPolicy: "new refund", photoPolicy: "pic" },
    });
    expect(mockAuditLogCreate).toHaveBeenCalledTimes(1);
    expect(mockAuditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorType: "AGENT",
        actorId: "key_1",
        action: "MCP_UPDATE_EVENT_POLICIES",
        entityType: "event",
        entityId: EVENT_A,
        diff: expect.objectContaining({
          before: { refundPolicy: "existing refund", photoPolicy: null },
          after: { refundPolicy: "new refund", photoPolicy: "pic" },
          principalType: "API_KEY",
        }),
      }),
    });
    expect(mockRevalidatePath).toHaveBeenCalledTimes(1);
    expect(mockRevalidatePath).toHaveBeenCalledWith(
      "/organizer/events/example-conf-2027/settings"
    );
  });

  it("string dryRun false commits, and confirm true does not", async () => {
    const committed = await callTool(
      "update_event_policies",
      { refundPolicy: "new refund", dryRun: "false" },
      key()
    );
    expect(committed.error).toBeUndefined();
    expect(mockEventUpdate).toHaveBeenCalledTimes(1);

    mockEventUpdate.mockClear();
    mockEventFindUnique.mockClear();
    const confirm = await callTool(
      "update_event_policies",
      { refundPolicy: "new refund", confirm: true },
      key()
    );
    expect(confirm.error).toBeDefined();
    expect(mockEventUpdate).not.toHaveBeenCalled();
    expect(mockEventFindUnique).not.toHaveBeenCalled();
  });

  it("leaves an omitted field untouched, clears null, and stores whitespace-only as null", async () => {
    const res = await callTool(
      "update_event_policies",
      { refundPolicy: null, codeOfConduct: "   \n", dryRun: false },
      key()
    );
    expect(res.error).toBeUndefined();
    expect(mockEventUpdate).toHaveBeenCalledWith({
      where: { id: EVENT_A },
      data: { refundPolicy: null, codeOfConduct: null },
    });
  });

  it("rejects a call with no built-in fields before any read", async () => {
    const res = await callTool("update_event_policies", { dryRun: false }, key());
    expect(res.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(res.error?.message).not.toMatch(/No built-in policy fields/);
    expect(mockEventFindUnique).not.toHaveBeenCalled();
    expect(mockEventUpdate).not.toHaveBeenCalled();
  });

  it("rejects a non-string, an unknown name, and a slug before any write", async () => {
    const bad = await callTool(
      "update_event_policies",
      { refundPolicy: 12, dryRun: false },
      key()
    );
    expect(bad.error).toBeDefined();
    expect(mockEventFindUnique).not.toHaveBeenCalled();
    expectNoPolicyWrite();

    const unknown = await callTool(
      "update_event_policies",
      { refund_policy: "snake", refundPolicy: "camel", dryRun: false },
      key()
    );
    expect(unknown.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(unknown.error?.message).not.toMatch(/Unknown parameter: refund_policy/);
    expect(mockEventFindUnique).not.toHaveBeenCalled();
    expect(mockEventUpdate).not.toHaveBeenCalled();

    const slug = await callTool(
      "update_event_policies",
      { eventId: "example-conf-2027", refundPolicy: "x", dryRun: false },
      systemKey()
    );
    expect(slug.error).toEqual(MISSING_EVENT);
    expect(slug.error?.message).not.toBe("Internal server error");
    expect(mockEventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "example-conf-2027" } })
    );
    expect(mockEventUpdate).not.toHaveBeenCalled();
  });

  it("uses the authorized event id, not params.eventId, when they differ", async () => {
    await updateEventPolicies(
      { eventId: EVENT_B, refundPolicy: "from the other event", dryRun: false },
      key({ eventId: EVENT_A }),
      EVENT_A
    );
    expect(mockEventFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: EVENT_A } })
    );
    expect(mockEventUpdate).toHaveBeenCalledWith({
      where: { id: EVENT_A },
      data: { refundPolicy: "from the other event" },
    });
  });

  it("rejects a mismatched client eventId at the router and writes nothing", async () => {
    const res = await callTool(
      "update_event_policies",
      { eventId: EVENT_B, refundPolicy: "nope", dryRun: false },
      key({ eventId: EVENT_A })
    );
    expect(res.error?.code).toBe(-32602);
    expect(mockEventUpdate).not.toHaveBeenCalled();
    expect(mockEventFindUnique).not.toHaveBeenCalled();
  });

  it("audits a Clerk principal as HUMAN via mcpAuditActor", async () => {
    const res = await callTool(
      "update_event_policies",
      { eventId: EVENT_A, refundPolicy: "clerk edit", dryRun: false },
      systemKey({
        keyId: "user_abc",
        clerkUserId: "user_abc",
        principalType: "CLERK",
        role: CLERK_MCP_ADMIN_ROLE,
      })
    );
    expect(res.error).toBeUndefined();
    expect(mockAuditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorType: "HUMAN",
        actorId: "user_abc",
        diff: expect.objectContaining({ principalType: "CLERK" }),
      }),
    });
  });

  it("does not write or audit when the normalized value is unchanged", async () => {
    const res = await callTool(
      "update_event_policies",
      { privacyPolicy: "   ", refundPolicy: "existing refund", dryRun: false },
      key()
    );
    expect(res.error).toBeUndefined();
    expectNoPolicyWrite();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("rolls the event update back when the audit insert throws inside the transaction", async () => {
    const probe = installAuditRollback();
    const res = await callTool(
      "update_event_policies",
      { refundPolicy: "new refund", dryRun: false },
      key()
    );
    expect(res.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(probe.committed()).toBe(false);
    expect(probe.txAudit).toHaveBeenCalledTimes(1);
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
    expect(mockEventUpdate).toHaveBeenCalledTimes(1);
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });
});

describe("upsert_event_custom_policy", () => {
  it("reports a missing event with the typed public message and writes nothing", async () => {
    const res = await callTool(
      "upsert_event_custom_policy",
      { eventId: "evt_missing", title: "Photo Release", body: "x", isPublished: true, dryRun: false },
      systemKey()
    );
    expect(res.error).toEqual(MISSING_EVENT);
    expect(res.error?.message).not.toBe("Internal server error");
    expect(res.result).toBeUndefined();
    expectNoPolicyWrite();
  });

  it("creates when no exact title matches, and stores boolean false", async () => {
    const res = await callTool(
      "upsert_event_custom_policy",
      { title: "Photo Release", body: "Bring a camera.", isPublished: false, dryRun: false },
      key()
    );
    expect(res.error).toBeUndefined();
    expect(mockPolicyCreate).toHaveBeenCalledWith({
      data: {
        eventId: EVENT_A,
        title: "Photo Release",
        body: "Bring a camera.",
        isPublished: false,
        displayOrder: 0,
      },
    });
    expect(mockPolicyFindMany).toHaveBeenCalledWith({
      where: { eventId: EVENT_A, title: "Photo Release" },
    });
    expect(mockAuditLogCreate).toHaveBeenCalledTimes(1);
    expect(mockTransaction).toHaveBeenCalled();
  });

  it("dry-run create writes nothing", async () => {
    const res = await callTool(
      "upsert_event_custom_policy",
      { title: "Photo Release", body: "Bring a camera.", isPublished: true },
      key()
    );
    expect(parseResult(res).dryRun).toBe(true);
    expect(mockPolicyCreate).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
    expectNoPolicyWrite();
  });

  it("updates the single exact-title row and leaves omitted fields out of the write", async () => {
    mockPolicyFindMany.mockResolvedValue([policyRow()]);
    const res = await callTool(
      "upsert_event_custom_policy",
      { title: "Photo Release", displayOrder: 4, dryRun: false },
      key()
    );
    expect(res.error).toBeUndefined();
    expect(mockPolicyUpdate).toHaveBeenCalledTimes(1);
    expect(mockPolicyUpdate).toHaveBeenCalledWith({
      where: { id: "pol_1" },
      data: { displayOrder: 4 },
    });
    expect(mockPolicyCreate).not.toHaveBeenCalled();
    expect(mockAuditLogCreate).toHaveBeenCalledTimes(1);
  });

  it("refuses two exact-title rows with no write", async () => {
    mockPolicyFindMany.mockResolvedValue([
      policyRow({ id: "pol_1" }),
      policyRow({ id: "pol_2" }),
    ]);
    const res = await callTool(
      "upsert_event_custom_policy",
      { title: "Photo Release", body: "x", isPublished: true, dryRun: false },
      key()
    );
    expect(res.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(res.error?.message).not.toMatch(/exact title/);
    expect(mockTransaction).not.toHaveBeenCalled();
    expectNoPolicyWrite();
  });

  it("aborts inside the transaction when a concurrent duplicate appears", async () => {
    mockPolicyFindMany
      .mockResolvedValueOnce([policyRow()])
      .mockResolvedValueOnce([policyRow({ id: "pol_1" }), policyRow({ id: "pol_2" })]);
    const res = await callTool(
      "upsert_event_custom_policy",
      { title: "Photo Release", body: "changed", dryRun: false },
      key()
    );
    expect(res.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(res.error?.message).not.toMatch(/Concurrent/);
    expect(mockTransaction).toHaveBeenCalled();
    expect(mockPolicyUpdate).not.toHaveBeenCalled();
    expect(mockPolicyCreate).not.toHaveBeenCalled();
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
  });

  it("aborts a create when a row appears before the transaction write", async () => {
    mockPolicyFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([policyRow()]);
    const res = await callTool(
      "upsert_event_custom_policy",
      { title: "Photo Release", body: "new", isPublished: true, dryRun: false },
      key()
    );
    expect(res.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(res.error?.message).not.toMatch(/Concurrent/);
    expect(mockPolicyCreate).not.toHaveBeenCalled();
    expect(mockPolicyUpdate).not.toHaveBeenCalled();
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
  });

  it("takes the advisory lock inside the transaction before the re-count", async () => {
    const order: string[] = [];
    let inTx = false;
    mockTransaction.mockImplementation(async (fn: (tx: typeof txClient) => Promise<unknown>) => {
      inTx = true;
      try {
        return await fn(txClient);
      } finally {
        inTx = false;
      }
    });
    mockExecuteRaw.mockImplementation(async () => {
      order.push(inTx ? "lock-in-tx" : "lock-outside");
      return 0;
    });
    mockPolicyFindMany.mockImplementation(async () => {
      order.push(inTx ? "find-in-tx" : "find-outside");
      return [];
    });

    const res = await callTool(
      "upsert_event_custom_policy",
      { title: "Photo Release", body: "Bring a camera.", isPublished: true, dryRun: false },
      key()
    );
    expect(res.error).toBeUndefined();
    expect(order).toEqual(["find-outside", "lock-in-tx", "find-in-tx"]);
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
    const sql = templateText(mockExecuteRaw.mock.calls[0]![0]);
    expect(sql).toContain("pg_advisory_xact_lock");
    expect(sql).toContain("hashtextextended");
    expect(sql).not.toContain(EVENT_A);
    expect(sql).not.toContain("Photo Release");
    expect(mockExecuteRaw.mock.calls[0]![1]).toBe(EVENT_A);
    expect(mockExecuteRaw.mock.calls[0]![2]).toBe("Photo Release");
    expect(mockPolicyCreate).toHaveBeenCalledTimes(1);
  });

  it("locks the new title inside the transaction before an id update writes it", async () => {
    const order: string[] = [];
    let inTx = false;
    mockTransaction.mockImplementation(async (fn: (tx: typeof txClient) => Promise<unknown>) => {
      inTx = true;
      try {
        return await fn(txClient);
      } finally {
        inTx = false;
      }
    });
    mockExecuteRaw.mockImplementation(async () => {
      order.push(inTx ? "lock-in-tx" : "lock-outside");
      return 0;
    });
    mockPolicyUpdate.mockImplementation(async (args: { data: Record<string, unknown> }) => {
      order.push("update");
      return policyRow({ ...args.data });
    });
    mockPolicyFindUnique.mockResolvedValue(policyRow());

    const res = await callTool(
      "upsert_event_custom_policy",
      { id: "pol_1", title: "New Title", dryRun: false },
      key()
    );
    expect(res.error).toBeUndefined();
    expect(order.indexOf("lock-in-tx")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("lock-in-tx")).toBeLessThan(order.indexOf("update"));
    expect(mockExecuteRaw.mock.calls[0]![1]).toBe(EVENT_A);
    expect(mockExecuteRaw.mock.calls[0]![2]).toBe("New Title");
  });

  it("does not lock when an id update leaves the title unchanged", async () => {
    mockPolicyFindUnique.mockResolvedValue(policyRow());
    const res = await callTool(
      "upsert_event_custom_policy",
      { id: "pol_1", body: "Changed body.", dryRun: false },
      key()
    );
    expect(res.error).toBeUndefined();
    expect(mockExecuteRaw).not.toHaveBeenCalled();
    expect(mockPolicyUpdate).toHaveBeenCalledWith({
      where: { id: "pol_1" },
      data: { body: "Changed body." },
    });
  });

  it("locks a supplied title before the in-transaction reread even when it matches the initial title", async () => {
    // Call A read "Photo Release". Call B committed a rename to "Renamed"
    // before A's transaction. Call C then created "Photo Release". A must
    // lock "Photo Release" before it rereads, or C's lock cannot exclude A's
    // later write of that title.
    const order: string[] = [];
    let inTx = false;
    mockTransaction.mockImplementation(async (fn: (tx: typeof txClient) => Promise<unknown>) => {
      inTx = true;
      try {
        return await fn(txClient);
      } finally {
        inTx = false;
      }
    });
    mockExecuteRaw.mockImplementation(async () => {
      order.push(inTx ? "lock-in-tx" : "lock-outside");
      return 0;
    });
    mockPolicyFindUnique.mockImplementation(async () => {
      if (!inTx) {
        order.push("find-outside");
        return policyRow({ title: "Photo Release", body: "old" });
      }
      order.push("reread-in-tx");
      return policyRow({ title: "Renamed", body: "old" });
    });
    mockPolicyFindMany.mockImplementation(async (args: { where?: { title?: string } }) => {
      order.push(inTx ? "clash-in-tx" : "find-many-outside");
      expect(args?.where?.title).toBe("Photo Release");
      return [policyRow({ id: "pol_c", title: "Photo Release", body: "new policy" })];
    });

    const res = await callTool(
      "upsert_event_custom_policy",
      { id: "pol_1", title: "Photo Release", body: "updated", dryRun: false },
      key()
    );

    expect(res.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(res.error?.message).not.toMatch(/Concurrent/);
    expect(order).toEqual(["find-outside", "lock-in-tx", "reread-in-tx", "clash-in-tx"]);
    expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
    expect(mockExecuteRaw.mock.calls[0]![1]).toBe(EVENT_A);
    expect(mockExecuteRaw.mock.calls[0]![2]).toBe("Photo Release");
    expect(mockPolicyUpdate).not.toHaveBeenCalled();
    expect(mockPolicyCreate).not.toHaveBeenCalled();
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
  });

  it("refuses an id title change when that title is already taken, and does not write", async () => {
    mockPolicyFindUnique.mockResolvedValue(policyRow({ id: "pol_1", title: "Old Title" }));
    mockPolicyFindMany.mockResolvedValue([policyRow({ id: "pol_2", title: "Photo Release" })]);
    const res = await callTool(
      "upsert_event_custom_policy",
      { id: "pol_1", title: "Photo Release", dryRun: false },
      key()
    );
    expect(res.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(res.error?.message).not.toMatch(/Concurrent/);
    expect(mockPolicyUpdate).not.toHaveBeenCalled();
    expect(mockPolicyCreate).not.toHaveBeenCalled();
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
    expect(mockExecuteRaw.mock.calls[0]![2]).toBe("Photo Release");
  });

  it("rolls the custom-policy insert back when the audit insert throws inside the transaction", async () => {
    const probe = installAuditRollback();
    const res = await callTool(
      "upsert_event_custom_policy",
      { title: "Photo Release", body: "Bring a camera.", isPublished: true, dryRun: false },
      key()
    );
    expect(res.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(probe.committed()).toBe(false);
    expect(probe.txAudit).toHaveBeenCalledTimes(1);
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
    expect(mockPolicyCreate).toHaveBeenCalledTimes(1);
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it("updates by id, allows a title change, and 404s another event's row with the same message as a missing id", async () => {
    mockPolicyFindUnique.mockResolvedValue(policyRow());
    const res = await callTool(
      "upsert_event_custom_policy",
      { id: "pol_1", title: "New Title", dryRun: false },
      key()
    );
    expect(res.error).toBeUndefined();
    expect(mockPolicyUpdate).toHaveBeenCalledWith({
      where: { id: "pol_1" },
      data: { title: "New Title" },
    });

    mockPolicyUpdate.mockClear();
    mockPolicyFindUnique.mockResolvedValue(policyRow({ eventId: EVENT_B }));
    const wrong = await callTool(
      "upsert_event_custom_policy",
      { id: "pol_1", title: "Hijack", dryRun: false },
      key()
    );
    mockPolicyFindUnique.mockResolvedValue(null);
    const missing = await callTool(
      "upsert_event_custom_policy",
      { id: "pol_missing", title: "Hijack", dryRun: false },
      key()
    );
    expect(wrong.error?.message).toBe(missing.error?.message);
    expect(wrong.error?.message).not.toContain(EVENT_B);
    expect(mockPolicyUpdate).not.toHaveBeenCalled();
  });

  it("re-reads by id inside the transaction and does not write if the row moved", async () => {
    mockPolicyFindUnique
      .mockResolvedValueOnce(policyRow())
      .mockResolvedValueOnce(policyRow({ eventId: EVENT_B }));
    const res = await callTool(
      "upsert_event_custom_policy",
      { id: "pol_1", body: "changed", dryRun: false },
      key()
    );
    expect(res.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(res.error?.message).not.toMatch(/not found/i);
    expect(mockTransaction).toHaveBeenCalled();
    expect(mockPolicyUpdate).not.toHaveBeenCalled();
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
  });

  it("rejects string isPublished and non-integer displayOrder before any policy read", async () => {
    const bool = await callTool(
      "upsert_event_custom_policy",
      { title: "Photo Release", body: "x", isPublished: "false", dryRun: false },
      key()
    );
    expect(bool.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(bool.error?.message).not.toMatch(/boolean/i);
    expect(mockPolicyFindMany).not.toHaveBeenCalled();
    expectNoPolicyWrite();

    const order = await callTool(
      "upsert_event_custom_policy",
      { title: "Photo Release", displayOrder: 1.5, dryRun: false },
      key()
    );
    expect(order.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(order.error?.message).not.toMatch(/integer/i);
    expect(mockPolicyFindMany).not.toHaveBeenCalled();
    expect(mockPolicyUpdate).not.toHaveBeenCalled();

    const textOrder = await callTool(
      "upsert_event_custom_policy",
      { title: "Photo Release", displayOrder: "2", dryRun: false },
      key()
    );
    expect(textOrder.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(textOrder.error?.message).not.toMatch(/integer/i);
    expect(mockPolicyUpdate).not.toHaveBeenCalled();
  });

  it("requires title, body, and isPublished to create, and does not write", async () => {
    const res = await callTool(
      "upsert_event_custom_policy",
      { title: "Photo Release", dryRun: false },
      key()
    );
    expect(res.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(res.error?.message).not.toMatch(/title, body, and isPublished/);
    expect(mockPolicyCreate).not.toHaveBeenCalled();
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
  });

  it("writes the authorized event id when params.eventId names another event", async () => {
    await upsertEventCustomPolicy(
      {
        eventId: EVENT_B,
        title: "Photo Release",
        body: "Bring a camera.",
        isPublished: true,
        dryRun: false,
      },
      key(),
      EVENT_A
    );
    expect(mockPolicyFindMany).toHaveBeenCalledWith({
      where: { eventId: EVENT_A, title: "Photo Release" },
    });
    expect(mockPolicyCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ eventId: EVENT_A }),
    });
  });
});

describe("upsert_legal_document", () => {
  const clean = {
    docType: "TERMS",
    title: "  Terms of Service  ",
    body: "  Real terms for this install.  ",
    isPublished: true,
    effectiveDate: "2026-09-24",
    dryRun: false,
  };

  it("rejects the inputs saveLegalDocument rejects, before a legal-row read", async () => {
    const cases: Array<{ args: Record<string, unknown>; message: RegExp }> = [
      { args: { ...clean, docType: "terms" }, message: /Unknown document type/ },
      { args: { ...clean, title: "   " }, message: /title is required/i },
      { args: { ...clean, title: "T".repeat(201) }, message: /200 characters/ },
      { args: { ...clean, body: "   " }, message: /Body markdown is required/ },
      { args: { ...clean, effectiveDate: "2026-02-31" }, message: /not valid/ },
      {
        args: { ...clean, body: "See {{NOT_A_REAL_TOKEN}} today." },
        message: /Unsubstituted template tokens/,
      },
    ];
    for (const { args, message } of cases) {
      mockLegalFindUnique.mockClear();
      mockLegalUpsert.mockClear();
      mockOrgFindFirst.mockClear();
      mockAuditLogCreate.mockClear();
      const res = await callTool("upsert_legal_document", args, systemKey());
      expect(res.error, JSON.stringify(args.docType ?? args.effectiveDate)).toEqual({ code: -32000, message: "Internal server error" });
      expect(res.error?.message, JSON.stringify(args.docType ?? args.effectiveDate)).not.toMatch(message);
      expect(mockLegalFindUnique).not.toHaveBeenCalled();
      expect(mockLegalUpsert).not.toHaveBeenCalled();
      expect(mockAuditLogCreate).not.toHaveBeenCalled();
    }
  });

  it("rejects publishing bracket placeholders and unmodified templates, including on dry-run", async () => {
    const placeholder = await callTool(
      "upsert_legal_document",
      { ...clean, body: "The host is [ORGANISATION NAME].", dryRun: true },
      systemKey()
    );
    expect(placeholder.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(placeholder.error?.message).not.toMatch(/\[ORGANISATION NAME\]/);
    expectNoLegalRead();
    expect(mockOrgCreate).not.toHaveBeenCalled();

    const fallback = await callTool(
      "upsert_legal_document",
      { ...clean, body: "These terms are a template for counsel.", dryRun: false },
      systemKey()
    );
    expect(fallback.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(fallback.error?.message).not.toMatch(/unmodified legal fallback template/);
    expect(mockLegalUpsert).not.toHaveBeenCalled();
  });

  it("allows a published markdown link label and a draft that still has placeholders", async () => {
    const link = await callTool(
      "upsert_legal_document",
      { ...clean, body: "See [GDPR](https://gdpr.eu) for the regulation." },
      systemKey()
    );
    expect(link.error).toBeUndefined();
    expect(mockLegalUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          body: "See [GDPR](https://gdpr.eu) for the regulation.",
          organizationId: ORG_ID,
        }),
      })
    );

    mockLegalUpsert.mockClear();
    const draft = await callTool(
      "upsert_legal_document",
      {
        docType: "PRIVACY",
        title: "Privacy",
        body: "Draft for [ORGANISATION NAME].",
        isPublished: false,
        dryRun: false,
      },
      systemKey()
    );
    expect(draft.error).toBeUndefined();
    expect(mockLegalUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          body: "Draft for [ORGANISATION NAME].",
          isPublished: false,
          organizationId: ORG_ID,
        }),
      })
    );
  });

  it("keeps {{REFUND_DEADLINE}} when the featured event resolves it, and rejects it otherwise", async () => {
    mockOrgFindFirst.mockResolvedValue({ id: ORG_ID, featuredEventId: EVENT_A });
    mockEventFindUnique.mockResolvedValue({
      startDate: new Date("2027-04-22T16:00:00.000Z"),
      timezone: "America/New_York",
    });
    const ok = await callTool(
      "upsert_legal_document",
      { ...clean, body: "Refunds close on {{REFUND_DEADLINE}}." },
      systemKey()
    );
    expect(ok.error).toBeUndefined();
    expect(mockLegalUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          body: "Refunds close on {{REFUND_DEADLINE}}.",
          organizationId: ORG_ID,
        }),
      })
    );

    mockLegalUpsert.mockClear();
    mockLegalFindUnique.mockClear();
    mockOrgFindFirst.mockResolvedValue({ id: ORG_ID, featuredEventId: null });
    const denied = await callTool(
      "upsert_legal_document",
      { ...clean, body: "Refunds close on {{REFUND_DEADLINE}}." },
      systemKey()
    );
    expect(denied.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(denied.error?.message).not.toMatch(/\{\{REFUND_DEADLINE\}\}/);
    expect(mockLegalUpsert).not.toHaveBeenCalled();
    expect(mockLegalFindUnique).not.toHaveBeenCalled();
  });

  it("commits one audit row with the singleton org id and the trimmed title", async () => {
    const res = await callTool("upsert_legal_document", clean, systemKey());
    expect(res.error).toBeUndefined();
    expect(mockLegalUpsert).toHaveBeenCalledWith({
      where: { organizationId_docType: { organizationId: ORG_ID, docType: "TERMS" } },
      create: {
        organizationId: ORG_ID,
        docType: "TERMS",
        title: "Terms of Service",
        body: "  Real terms for this install.  ",
        effectiveDate: new Date(Date.UTC(2026, 8, 24)),
        isPublished: true,
      },
      update: {
        title: "Terms of Service",
        body: "  Real terms for this install.  ",
        effectiveDate: new Date(Date.UTC(2026, 8, 24)),
        isPublished: true,
      },
    });
    expect(mockAuditLogCreate).toHaveBeenCalledTimes(1);
    expect(mockAuditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: "MCP_UPSERT_LEGAL_DOCUMENT",
        entityType: "organization_legal_document",
        entityId: "doc_1",
        diff: expect.objectContaining({ organizationId: ORG_ID, docType: "TERMS" }),
      }),
    });
    expect(mockRevalidatePath).toHaveBeenCalledWith("/terms");
    expect(mockRevalidatePath).toHaveBeenCalledWith("/organizer/legal");
    expect(mockOrgCreate).not.toHaveBeenCalled();
  });

  it("omitted dryRun does not upsert or audit when the organization already exists", async () => {
    const res = await callTool(
      "upsert_legal_document",
      {
        docType: "TERMS",
        title: "Terms",
        body: "Real terms for this install.",
        isPublished: false,
      },
      systemKey()
    );
    expect(parseResult(res).dryRun).toBe(true);
    expect(mockLegalUpsert).not.toHaveBeenCalled();
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it("dry-run does not write, and a missing organization is reported without getOrCreateOrganization", async () => {
    mockOrgFindFirst.mockResolvedValue(null);
    const res = await callTool(
      "upsert_legal_document",
      { ...clean, isPublished: false, dryRun: true },
      systemKey()
    );
    const body = parseResult(res);
    expect(body.wouldCreateOrganization).toBe(true);
    expect(body.organizationId).toBeNull();
    expect(mockOrgCreate).not.toHaveBeenCalled();
    expect(mockTransaction).not.toHaveBeenCalled();
    expectNoLegalRead();
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
  });

  it("a commit with no organization creates the singleton and upserts that id", async () => {
    mockOrgFindFirst.mockResolvedValue(null);
    const res = await callTool(
      "upsert_legal_document",
      {
        docType: "COOKIE",
        title: "Cookies",
        body: "We use cookies.",
        isPublished: false,
        dryRun: false,
      },
      systemKey()
    );
    expect(res.error).toBeUndefined();
    expect(mockOrgCreate).toHaveBeenCalled();
    expect(mockLegalUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId_docType: { organizationId: "org_created", docType: "COOKIE" },
        },
        create: expect.objectContaining({ organizationId: "org_created" }),
      })
    );
    expect(mockAuditLogCreate).toHaveBeenCalledTimes(1);
  });

  it("rejects a client organizationId and ignores a dummy eventId", async () => {
    const rejected = await callTool(
      "upsert_legal_document",
      { ...clean, organizationId: "org_evil" },
      systemKey()
    );
    expect(rejected.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(rejected.error?.message).not.toMatch(/Unknown parameter: organizationId/);
    expect(mockLegalUpsert).not.toHaveBeenCalled();
    expect(mockOrgFindFirst).not.toHaveBeenCalled();

    const ignored = await callTool(
      "upsert_legal_document",
      { ...clean, isPublished: false, eventId: EVENT_B },
      systemKey()
    );
    expect(ignored.error).toBeUndefined();
    expect(mockLegalUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ organizationId: ORG_ID }),
      })
    );
    const where = mockLegalUpsert.mock.calls[0]![0] as {
      where: { organizationId_docType: { organizationId: string } };
    };
    expect(where.where.organizationId_docType.organizationId).not.toBe(EVENT_B);
  });

  it("rolls the legal-document upsert back when the audit insert throws inside the transaction", async () => {
    const probe = installAuditRollback();
    const res = await callTool(
      "upsert_legal_document",
      {
        docType: "TERMS",
        title: "Terms of Service",
        body: "Real terms for this install.",
        isPublished: false,
        dryRun: false,
      },
      systemKey()
    );
    expect(res.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(probe.committed()).toBe(false);
    expect(probe.txAudit).toHaveBeenCalledTimes(1);
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
    expect(mockLegalUpsert).toHaveBeenCalledTimes(1);
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it("does not write or audit when the stored row already matches", async () => {
    mockLegalFindUnique.mockResolvedValue({
      id: "doc_existing",
      organizationId: ORG_ID,
      docType: "TERMS",
      title: "Terms of Service",
      body: "  Real terms for this install.  ",
      isPublished: true,
      effectiveDate: new Date(Date.UTC(2026, 8, 24)),
    });
    const res = await callTool("upsert_legal_document", clean, systemKey());
    expect(res.error).toBeUndefined();
    expect(mockLegalUpsert).not.toHaveBeenCalled();
    expect(mockAuditLogCreate).not.toHaveBeenCalled();
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it("rejects string isPublished before any read", async () => {
    const res = await callTool(
      "upsert_legal_document",
      { ...clean, isPublished: "false" },
      systemKey()
    );
    expect(res.error).toEqual({ code: -32000, message: "Internal server error" });
    expect(res.error?.message).not.toMatch(/boolean/i);
    expect(mockOrgFindFirst).not.toHaveBeenCalled();
    expectNoLegalRead();
  });
});

describe("legalWriteIsDryRun", () => {
  it("commits only on explicit false", () => {
    expect(legalWriteIsDryRun({})).toBe(true);
    expect(legalWriteIsDryRun({ dryRun: true })).toBe(true);
    expect(legalWriteIsDryRun({ confirm: true })).toBe(true);
    expect(legalWriteIsDryRun({ dryRun: false })).toBe(false);
    expect(legalWriteIsDryRun({ dryRun: "false" })).toBe(false);
  });
});
