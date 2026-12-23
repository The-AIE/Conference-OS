/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpAuthContext } from "@/lib/mcp-acl";
import type { InstallUpdateDeps, PromoteInput } from "@/lib/install-updates";

const state = vi.hoisted(() => ({
  rootAudit: vi.fn(), txAudit: vi.fn(), eventCreate: vi.fn(), trackCreate: vi.fn(),
  imageUpdate: vi.fn(), karmaUpdate: vi.fn(), upload: vi.fn(), deps: {} as InstallUpdateDeps,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }), usePathname: () => "/activity",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/db", () => {
  const event = { findUnique: async () => ({ id: "event-a", slug: "event-a", updatedAt: new Date("2026-01-01"), pageConfig: null }) };
  return { prisma: {
    event: { ...event, findMany: async () => [], create: state.eventCreate },
    auditLog: { create: state.rootAudit },
    karmaActivity: { findUnique: async () => ({ id: "activity", key: "fixture" }), update: state.karmaUpdate },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      event: { ...event, updateMany: state.imageUpdate },
      track: { findMany: async () => [], create: state.trackCreate },
      auditLog: { create: state.txAudit },
    }),
  } };
});
vi.mock("uploadthing/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("uploadthing/server")>(),
  UTApi: class { uploadFiles = state.upload; },
}));
// Keep the real promotion orchestration and default Prisma audit port. Only
// external ports/environment are supplied, so this cannot contact a provider.
vi.mock("@/lib/install-updates", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/install-updates")>();
  return { ...original, promoteInstall: (input: PromoteInput) => original.promoteInstall(input, state.deps) };
});
import { mcpAuditActor } from "@/lib/mcp-acl";
import { audit, auditLogCreateData } from "@/lib/mcp-tools/_shared";
import { prisma } from "@/lib/db";
import { handleMcpRequest } from "@/lib/mcp-server";
import { createMemoryPromoteLock } from "@/lib/install-updates";
import { ActivityFeedClient } from "@/app/(admin)/organizer/events/[slug]/activity/activity-feed-client";

const ctx: McpAuthContext = { keyId: "authenticated-key", eventId: null, scopes: ["mcp"], role: "cos_admin", principalType: "API_KEY" };
const spoof = { actorType: "HUMAN", actorId: "client-actor", principalType: "CLERK", actor: { actorType: "SYSTEM", actorId: "nested-client" } };
const hostile = { ...spoof, diff: { ...spoof }, headers: { ...spoof } };
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
async function call(name: string, args: Record<string, unknown>, auth = ctx) {
  const response = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, auth);
  expect(response.error).toBeUndefined();
  return JSON.parse((response.result as { content: { text: string }[] }).content[0].text);
}
function expectActor(mock: typeof state.rootAudit, action: string, actorType = "AGENT", actorId = ctx.keyId) {
  expect(mock.mock.calls).toHaveLength(1);
  expect(mock.mock.calls[0][0].data).toMatchObject({ actorType, actorId, action });
}
beforeEach(() => {
  vi.clearAllMocks();
  state.rootAudit.mockResolvedValue({ id: "audit-root" });
  state.txAudit.mockResolvedValue({ id: "audit-tx", createdAt: new Date("2026-12-01") });
  state.eventCreate.mockResolvedValue({ id: "created-event", name: "Event", slug: "event", status: "DRAFT" });
  state.trackCreate.mockImplementation(async ({ data }) => ({ ...data, id: "created-track" }));
  state.imageUpdate.mockResolvedValue({ count: 1 });
  state.karmaUpdate.mockImplementation(async ({ data }) => ({ id: "activity", key: "fixture", ...data }));
  state.upload.mockResolvedValue({ data: { key: "image", ufsUrl: "https://app-test.ufs.sh/f/image" } });
  vi.stubEnv("UPLOADTHING_TOKEN", "test-upload-configuration");
});
afterEach(() => vi.unstubAllEnvs());

describe("MCP authenticated audit actor (#223)", () => {
  it.each([
    ["API_KEY", undefined, "AGENT", ctx.keyId],
    [undefined, "ignored-user", "AGENT", ctx.keyId],
    [null, "ignored-user", "AGENT", ctx.keyId],
    ["", "ignored-user", "AGENT", ctx.keyId],
    ["unexpected", "ignored-user", "AGENT", ctx.keyId],
    ["clerk", "ignored-user", "AGENT", ctx.keyId],
    ["CLERK", "authenticated-user", "HUMAN", "authenticated-user"],
    ["CLERK", "", "HUMAN", ctx.keyId],
    ["CLERK", null, "HUMAN", ctx.keyId],
    ["CLERK", undefined, "HUMAN", ctx.keyId],
  ])("maps runtime principal %s with Clerk id %s through both audit writers", async (principalType, clerkUserId, actorType, actorId) => {
    // Deliberately malformed runtime values must not widen McpPrincipalType.
    const auth = { ...ctx, principalType, clerkUserId } as McpAuthContext;
    expect(mcpAuditActor(auth)).toEqual({ actorType, actorId });
    await audit(auth, "MCP_TOOL_CALL", "mcp_tool", "read", hostile);
    await prisma.$transaction(async tx => {
      await tx.auditLog.create({ data: auditLogCreateData(auth, "MCP_WRITE", "event", "event-a", hostile) });
    });
    expectActor(state.rootAudit, "MCP_TOOL_CALL", actorType!, actorId!);
    expectActor(state.txAudit, "MCP_WRITE", actorType!, actorId!);
    for (const writer of [state.rootAudit, state.txAudit]) {
      expect(writer.mock.calls[0][0].data.diff).toEqual({ ...hostile, principalType: principalType ?? "API_KEY" });
    }
  });

  it("audits a real read tool despite top-level and nested client identity fields", async () => {
    expect(await call("list_all_events", hostile)).toEqual([]);
    expectActor(state.rootAudit, "MCP_TOOL_CALL");
    expect(state.rootAudit.mock.calls[0][0].data).toMatchObject({
      entityType: "mcp_tool", entityId: "list_all_events",
      diff: { params: hostile, principalType: "API_KEY" },
    });
  });

  it("audits an ordinary system write despite client identity fields", async () => {
    await call("create_event", { ...hostile, name: "Event", startDate: "2027-01-01", endDate: "2027-01-02" });
    expect(state.eventCreate.mock.calls[0][0].data).toMatchObject({ name: "Event", slug: "event" });
    expectActor(state.rootAudit, "MCP_CREATE_EVENT");
    expect(state.rootAudit.mock.calls[0][0].data.entityId).toBe("created-event");
  });

  it("keeps nested diff-bound write data separate from the authenticated actor", async () => {
    await call("update_karma_activity", { ...hostile, id: "activity", providerConfig: hostile });
    expect(state.karmaUpdate.mock.calls[0][0].data.providerConfig).toEqual(hostile);
    expectActor(state.rootAudit, "karma_activity.update");
    expect(state.rootAudit.mock.calls[0][0].data.diff).toEqual({
      key: "fixture", patch: { providerConfig: hostile }, principalType: "API_KEY",
    });
  });

  it("audits a transaction-backed track write using the transaction client", async () => {
    expect(await call("create_track", { eventId: "event-a", name: "Track", confirm: true })).toMatchObject({ created: true, id: "created-track" });
    expectActor(state.txAudit, "MCP_CREATE_TRACK");
    expect(state.txAudit.mock.calls[0][0].data.entityId).toBe("created-track");
    expect(state.rootAudit).not.toHaveBeenCalled();
  });

  it.each([true, false])("audits an upload write with apply=%s", async apply => {
    expect(await call("upload_event_image", { ...hostile, eventId: "event-a", kind: "banner", dataBase64: png, contentType: "image/png", filename: "image.png", apply })).toMatchObject({ url: "https://app-test.ufs.sh/f/image", dryRun: false });
    expectActor(apply ? state.txAudit : state.rootAudit, "MCP_UPLOAD_EVENT_IMAGE");
    expect(apply ? state.rootAudit : state.txAudit).not.toHaveBeenCalled();
    if (apply) expect(state.imageUpdate.mock.calls[0][0].data).toEqual({ bannerUrl: "https://app-test.ufs.sh/f/image" });
  });

  it("persists the authenticated actor through a successful install promotion", async () => {
    const running = "a".repeat(40), release = "b".repeat(40), marker = "c".repeat(40);
    let pin = running;
    state.deps = {
      env: { VERCEL_ENV: "production", VERCEL_PROJECT_NAME: "audit-fixture", VERCEL_GIT_COMMIT_REF: "fixture/release", VERCEL_GIT_COMMIT_SHA: running,
        GITHUB_INSTALL_PROMOTE_BOT_NAME: "fixture[bot]", GITHUB_INSTALL_PROMOTE_BOT_EMAIL: "fixture[bot]@users.noreply.github.com" },
      installMap: { installs: { "audit-fixture": { slug: "fixture", vercelProject: "audit-fixture", pinBranch: "fixture/release" } } },
      lock: createMemoryPromoteLock(),
      github: {
        getRef: async branch => branch === "release" ? release : pin,
        getCommit: async sha => ({ sha, treeSha: sha, parentShas: [], message: "fixture", date: null, author: null }),
        compare: async () => ({ status: "ahead", aheadBy: 1, behindBy: 0, totalCommits: 1, truncated: false, commits: [], files: [] }),
        getMigrationFiles: async () => ({ truncated: false, files: [] }), getFileContent: async () => null,
        listFreezeIssues: async () => [], createCommit: async () => ({ sha: marker }),
        updateRef: async (_branch, sha) => { pin = sha; },
      },
    };
    expect(await call("promote_install", { ...hostile, confirm: true })).toMatchObject({ ok: true, state: "building", promotionSha: marker });
    expect(pin).toBe(marker);
    expectActor(state.rootAudit, "install.promote");
    expect(state.rootAudit.mock.calls[0][0].data.diff).toMatchObject({ ok: true, confirm: true, promotionSha: marker });
  });

  it("keeps REST v1 outside the MCP audit helper import boundary", () => {
    const root = resolve("src/app/api/v1");
    const files = readdirSync(root, { recursive: true }).map(String).filter(file => /\.[cm]?[jt]sx?$/.test(file));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const path = join(root, file);
      const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (ts.isIdentifier(node)) expect(node.text, path).not.toBe("mcpAuditActor");
        if (ts.isStringLiteral(node)) expect(node.text.replaceAll("\\", "/"), path).not.toMatch(/(?:^|\/)mcp-tools\/_shared(?:\.[cm]?[jt]s)?$/);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  });

  it("renders the existing activity-feed Agent label for an MCP audit actor", () => {
    const html = renderToStaticMarkup(createElement(ActivityFeedClient, {
      eventName: "Event", eventSlug: "event", organizerKey: "fixture", initialHidden: [], pageSize: 25, hasMore: false, nextCursor: null,
      initialRows: [{ id: "audit", name: "MCP_CREATE_TRACK", category: "project", categoryLabel: "Projects", summary: "Track created", href: null, ...mcpAuditActor(ctx), createdAt: "2026-01-01T00:00:00Z" }],
    }));
    expect(html).toContain(" · Agent</p>");
    expect(html).not.toContain(" · API key</p>");
  });
});
