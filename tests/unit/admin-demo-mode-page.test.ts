/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireSiteAdmin: vi.fn(),
  eventFindMany: vi.fn(),
  routerRefresh: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
}));
vi.mock("@/lib/event-permission", () => ({
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findMany: mocks.eventFindMany },
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.routerRefresh }),
  usePathname: () => "/organizer/admin/demo-mode",
}));

import AdminDemoModePage from "../../src/app/(admin)/organizer/admin/demo-mode/page";

describe("Site Admin Demo Mode hub (#741)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue("admin-1");
    mocks.eventFindMany.mockResolvedValue([
      {
        id: "evt_1",
        name: "AI Space Jam",
        slug: "ai-space-jam",
        status: "PUBLISHED",
        startDate: new Date("2026-06-01"),
        demoMode: true,
      },
      {
        id: "evt_2",
        name: "Other Event",
        slug: "other",
        status: "DRAFT",
        startDate: new Date("2026-07-01"),
        demoMode: false,
      },
    ]);
  });

  it("requires admin before listing events", async () => {
    const result = await AdminDemoModePage();
    const markup = renderToStaticMarkup(result);

    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.requireAdmin).toHaveBeenCalled();
    expect(mocks.requireAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.eventFindMany.mock.invocationCallOrder[0]
    );
    expect(markup).toContain("Demo Mode");
    expect(markup).toContain("AI Space Jam");
    expect(markup).toContain('data-demo-role="organizer"');
    expect(markup).toContain('data-demo-role="staff"');
    expect(markup).toContain('data-demo-role="volunteer"');
    expect(markup).toContain('data-demo-role="sponsor"');
    expect(markup).toContain('data-demo-role="attendee"');
    // Enabled event exposes default-profile deep links
    expect(markup).toContain('data-demo-default-profile="organizer"');
    expect(markup).toContain('data-demo-default-profile="staff"');
    expect(markup).toContain('data-demo-default-profile="volunteer"');
    expect(markup).toContain('data-demo-default-profile="sponsor"');
    expect(markup).toContain('data-demo-default-profile="attendee"');
    // #1116 persona homes (not public directory / single-tool pages)
    expect(markup).toContain('href="/organizer"');
    expect(markup).toContain('href="/checkin"');
    expect(markup).toContain("/events/ai-space-jam/volunteers?demo=volunteer");
    // React encodes & in HTML attributes as &amp;
    expect(markup).toContain(
      "/demo/role?role=sponsor&amp;event=ai-space-jam"
    );
    expect(markup).toContain('href="/profile"');
    expect(markup).toContain("1 enabled · 2 events");
  });

  it("stops before database access when authorization fails", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));

    await expect(AdminDemoModePage()).rejects.toThrow("Unauthorized");
    expect(mocks.requireSiteAdmin).toHaveBeenCalledWith();
    expect(mocks.eventFindMany).not.toHaveBeenCalled();
  });

  it("selects only non-secret demo fields", async () => {
    await AdminDemoModePage();

    expect(mocks.eventFindMany).toHaveBeenCalledWith({
      orderBy: [{ startDate: "desc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        startDate: true,
        demoMode: true,
      },
    });
    expect(JSON.stringify(mocks.eventFindMany.mock.calls)).not.toMatch(
      /apiKey|webhook|secret|token|password/i
    );
  });
});

describe("Demo Mode not reachable from organizer settings (#741)", () => {
  it("settings client has no Demo Mode component or tab registration", async () => {
    const source = await readFile(
      "src/app/(admin)/organizer/events/[slug]/settings/settings-client.tsx",
      "utf8"
    );
    expect(source).toContain("// Keep Demo Mode controls in Site Admin rather than event settings.");
    expect(source).not.toMatch(/DemoModeSection/);
    expect(source).not.toMatch(/id: 'demo-mode'/);

    const tree = ts.createSourceFile(
      "settings-client.tsx",
      source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const sectionIds: string[] = [];
    const visit = (node: ts.Node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === "SECTIONS" &&
        node.initializer &&
        ts.isArrayLiteralExpression(node.initializer)
      ) {
        for (const element of node.initializer.elements) {
          if (!ts.isObjectLiteralExpression(element)) continue;
          const id = element.properties.find(
            (property): property is ts.PropertyAssignment =>
              ts.isPropertyAssignment(property) &&
              ts.isIdentifier(property.name) &&
              property.name.text === "id",
          );
          if (id && ts.isStringLiteral(id.initializer)) sectionIds.push(id.initializer.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
    expect(sectionIds).toContain("danger-zone");
    expect(sectionIds).not.toContain("demo-mode");
  });

  it("site admin landing links to Demo Mode hub", async () => {
    const source = await readFile(
      "src/app/(admin)/organizer/admin/page.tsx",
      "utf8"
    );
    expect(source).toContain('href="/organizer/admin/demo-mode"');
    expect(source).toContain("Demo Mode");
  });

  it("updateDemoMode remains gated before any write (server action)", async () => {
    const source = await readFile(
      "src/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle.ts",
      "utf8"
    );
    const fnStart = source.indexOf("export async function updateDemoMode");
    expect(fnStart).toBeGreaterThan(-1);
    // Include the full function body (cookie invalidation + revalidatePath).
    const snippet = source.slice(fnStart, fnStart + 2500);
    // #348: the gate is requireEventPermission, which delegates to requireAdmin.
    const gateAt = snippet.indexOf(
      'await requireEventPermission("event:manage", { eventId })'
    );
    const writeAt = snippet.indexOf("prisma.event.update");
    expect(gateAt).toBeGreaterThan(-1);
    expect(writeAt).toBeGreaterThan(gateAt);
    expect(snippet).toMatch(
      /revalidatePath\(`\/organizer\/admin\/demo-mode`\)/
    );
  });

  it("sweeps BOTH single and group open Stripe checkout sessions when demo mode turns on (#1569)", async () => {
    // Primary #1569 prevention: turning demo mode ON must expire+cancel every
    // still-payable Stripe Checkout Session for the event so a pre-toggle URL
    // can never be paid afterward. The group sweep is the twin of the single
    // sweep; dropping either call reopens the toggle-race charge this issue
    // closes, so pin that both are invoked under the `demoMode === true` guard.
    const source = await readFile(
      "src/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle.ts",
      "utf8"
    );
    const fnStart = source.indexOf("export async function updateDemoMode");
    const snippet = source.slice(fnStart, fnStart + 2500);
    const guard = snippet.match(/if \(demoMode === true\) \{([\s\S]*?)\n {2}\}/);
    expect(guard).not.toBeNull();
    const guardBody = guard?.[1] ?? "";
    expect(guardBody).toContain("await sweepOpenDemoCheckoutSessions(eventId)");
    expect(guardBody).toContain(
      "await sweepOpenDemoGroupCheckoutSessions(eventId)"
    );

    // Codex #1583 atomicity: the group sweep's order-cancel and seat-cancel must
    // commit as ONE transaction, or a throw between them leaves the order
    // CANCELLED with seats stuck PENDING and no way to re-sweep. Pin that the
    // sweep body wraps its cancellation in prisma.$transaction.
    const groupFnStart = source.indexOf(
      "async function sweepOpenDemoGroupCheckoutSessions"
    );
    expect(groupFnStart).toBeGreaterThan(-1);
    const groupFnBody = source.slice(groupFnStart, groupFnStart + 1600);
    expect(groupFnBody).toContain("prisma.$transaction");
    // The seat cancel must run on the transaction client (tx.), not autocommit.
    expect(groupFnBody).toMatch(/tx\.registration\.updateMany/);
  });
});
