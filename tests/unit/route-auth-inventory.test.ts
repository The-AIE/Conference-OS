/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  ROUTE_AUTH_GUARD_TYPES,
  ROUTE_AUTH_INVENTORY,
  collectInventoryViolations,
  listInventoriedRouteFiles,
} from "@/lib/route-auth-inventory";

const ROOT = join(__dirname, "../..");
const API_ROOT = join(ROOT, "src/app/api");
const ROUTE_FILE = /^route\.(ts|tsx|js|jsx)$/;

function walkRouteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkRouteFiles(full));
      continue;
    }
    if (ROUTE_FILE.test(name)) out.push(full);
  }
  return out;
}

function readSources(paths: string[]): Record<string, string> {
  return Object.fromEntries(
    paths.map((path) => [path, readFileSync(join(ROOT, path), "utf8")])
  );
}

describe("route-auth inventory drift (CONVENTIONS.md §1.5)", () => {
  const diskFiles = walkRouteFiles(API_ROOT)
    .map((f) => relative(ROOT, f).replace(/\\/g, "/"))
    .sort((a, b) => a.localeCompare(b));

  it("covers every src/app/api/**/route.{ts,tsx,js} exactly once", () => {
    expect(listInventoriedRouteFiles()).toEqual(diskFiles);
    expect(diskFiles).toHaveLength(Object.keys(ROUTE_AUTH_INVENTORY).length);
    // 65 includes the public event banner image and POST /api/public/bug-reports (#2341).
    expect(diskFiles).toHaveLength(65);
  });

  it("uses only the declared guard types", () => {
    const allowed = new Set<string>(ROUTE_AUTH_GUARD_TYPES);
    for (const [path, guard] of Object.entries(ROUTE_AUTH_INVENTORY)) {
      expect(allowed.has(guard), `${path} has unknown guard ${guard}`).toBe(
        true
      );
    }
  });

  it("declared guard actually gates the handler (not a comment or unused import)", () => {
    const sources = readSources(diskFiles);
    expect(collectInventoryViolations(ROUTE_AUTH_INVENTORY, sources)).toEqual(
      []
    );
  });
});

describe("route-auth inventory mutation fixtures", () => {
  it("fails when a public inventory entry actually calls a Clerk/API-key guard", () => {
    const path = "src/app/api/planted-public-with-guard/route.ts";
    const source = `
export async function POST(request: Request) {
  return validateApiKey(request, "events:read");
}
`;
    expect(
      collectInventoryViolations(
        { [path]: "public" },
        { [path]: source }
      )
    ).toEqual([
      {
        path,
        reason: "classified public but calls validateApiKey(",
      },
    ]);
  });

  it("fails when the declared guard is only a comment", () => {
    const path = "src/app/api/planted-comment-only/route.ts";
    const source = `
import { NextResponse } from "next/server";
// requireAdminApi() gates this route
export async function POST() {
  return NextResponse.json({ ok: true });
}
`;
    expect(
      collectInventoryViolations(
        { [path]: "clerk_admin" },
        { [path]: source }
      )
    ).toEqual([
      {
        path,
        reason:
          "declared clerk_admin but none of requireAdminApi(, requireAdmin( appear as a real guard",
      },
    ]);
  });

  it("fails when the declared guard is only an unused import", () => {
    const path = "src/app/api/planted-import-only/route.ts";
    const source = `
import { requireAdminApi } from "@/lib/auth";
export async function POST() {
  return new Response("ok");
}
`;
    expect(
      collectInventoryViolations(
        { [path]: "clerk_admin" },
        { [path]: source }
      )
    ).toEqual([
      {
        path,
        reason:
          "declared clerk_admin but none of requireAdminApi(, requireAdmin( appear as a real guard",
      },
    ]);
  });

  it("fails when the declared guard is only a string literal", () => {
    const path = "src/app/api/planted-string-literal/route.ts";
    const source = `
export async function POST() {
  const note = "requireAdminApi(";
  return new Response(note);
}
`;
    expect(
      collectInventoryViolations(
        { [path]: "clerk_admin" },
        { [path]: source }
      )
    ).toEqual([
      {
        path,
        reason:
          "declared clerk_admin but none of requireAdminApi(, requireAdmin( appear as a real guard",
      },
    ]);
  });

  it("accepts clerk_session when requireAuthenticatedActorApi is actually called", () => {
    const path = "src/app/api/planted-session-actor-api/route.ts";
    const source = `
import { requireAuthenticatedActorApi } from "@/lib/auth";
export async function GET() {
  const gate = await requireAuthenticatedActorApi();
  if (gate.error) return gate.error;
  return Response.json({ ok: true });
}
`;
    expect(
      collectInventoryViolations({ [path]: "clerk_session" }, { [path]: source })
    ).toEqual([]);
  });

  it("fails clerk_session when requireAuthenticatedActorApi is only imported or commented", () => {
    const path = "src/app/api/planted-session-actor-comment/route.ts";
    const source = `
import { requireAuthenticatedActorApi } from "@/lib/auth";
// requireAuthenticatedActorApi() gates this route
export async function GET() {
  return Response.json({ ok: true });
}
`;
    expect(
      collectInventoryViolations({ [path]: "clerk_session" }, { [path]: source })
    ).toEqual([
      {
        path,
        reason:
          "declared clerk_session but none of getCurrentUser(, getCurrentSubject(, currentUser(, requireEventMemberAction(, requireAuthenticatedActorApi(, auth( appear as a real guard",
      },
    ]);
  });

  it("fails when a public inventory entry calls requireAuthenticatedActorApi", () => {
    const path = "src/app/api/planted-public-actor-api/route.ts";
    const source = `
export async function GET() {
  return requireAuthenticatedActorApi();
}
`;
    expect(
      collectInventoryViolations({ [path]: "public" }, { [path]: source })
    ).toEqual([
      {
        path,
        reason: "classified public but calls requireAuthenticatedActorApi(",
      },
    ]);
  });

  it("fails when a public inventory entry calls requireEventCheckinAccessApi", () => {
    const path = "src/app/api/planted-public-event-checkin/route.ts";
    const source = `
export async function POST() {
  return requireEventCheckinAccessApi("event_1");
}
`;
    expect(
      collectInventoryViolations({ [path]: "public" }, { [path]: source })
    ).toEqual([
      {
        path,
        reason: "classified public but calls requireEventCheckinAccessApi(",
      },
    ]);
  });

  it("fails when a public inventory entry calls requireCheckinOrAdminApi", () => {
    const path = "src/app/api/planted-public-checkin-guard/route.ts";
    const source = `
export async function POST() {
  return requireCheckinOrAdminApi();
}
`;
    expect(
      collectInventoryViolations({ [path]: "public" }, { [path]: source })
    ).toEqual([
      {
        path,
        reason: "classified public but calls requireCheckinOrAdminApi(",
      },
    ]);
  });

  it("fails when the real embed-access route is reclassified as public", () => {
    const path = "src/app/api/public/embed-access/route.ts";
    const source = readFileSync(join(ROOT, path), "utf8");
    expect(
      collectInventoryViolations({ [path]: "public" }, { [path]: source })
    ).toEqual([
      {
        path,
        reason: "classified public but calls embedConfig.findUnique(",
      },
    ]);
  });

  it("fails when the real invoice-pdf route is reclassified as public", () => {
    const path = "src/app/api/invoices/[token]/pdf/route.ts";
    const source = readFileSync(join(ROOT, path), "utf8");
    expect(
      collectInventoryViolations({ [path]: "public" }, { [path]: source })
    ).toEqual([
      {
        path,
        reason: "classified public but calls ticketInvoice.findUnique(",
      },
    ]);
  });

  it("fails when a public route's only guard call is inside a template interpolation", () => {
    const path = "src/app/api/planted-public-template-interpolation/route.ts";
    const source = `
export async function POST() {
  const note = \`x \${requireAdminApi()}\`;
  return new Response(note);
}
`;
    expect(
      collectInventoryViolations({ [path]: "public" }, { [path]: source })
    ).toEqual([
      {
        path,
        reason: "classified public but calls requireAdminApi(",
      },
    ]);
  });

  it("does not flag a public route whose only forbidden name is a string decoy", () => {
    const path = "src/app/api/planted-public-string-decoy/route.ts";
    const source = `
export async function POST() {
  const note = "requireAdminApi(";
  return new Response(note);
}
`;
    expect(
      collectInventoryViolations({ [path]: "public" }, { [path]: source })
    ).toEqual([]);
  });

  it("does not flag a public route whose only forbidden name is template static text", () => {
    const path = "src/app/api/planted-public-template-decoy/route.ts";
    const source = `
export async function POST() {
  const note = \`requireAdminApi(\`;
  return new Response(note);
}
`;
    expect(
      collectInventoryViolations({ [path]: "public" }, { [path]: source })
    ).toEqual([]);
  });

  it("fails when a public route's only guard call is inside a comment-shaped template interpolation", () => {
    const path = "src/app/api/planted-public-template-comment-shape/route.ts";
    const source = `
export async function POST() {
  const note = \`/* \${requireAdminApi()} */\`;
  return new Response(note);
}
`;
    expect(
      collectInventoryViolations({ [path]: "public" }, { [path]: source })
    ).toEqual([
      {
        path,
        reason: "classified public but calls requireAdminApi(",
      },
    ]);
  });

  it("fails when a public route hides a guard call after a string that looks like a line comment", () => {
    const path = "src/app/api/planted-public-string-line-comment/route.ts";
    const source = `
export async function POST() {
  "//"; return requireAdminApi();
}
`;
    expect(
      collectInventoryViolations({ [path]: "public" }, { [path]: source })
    ).toEqual([
      {
        path,
        reason: "classified public but calls requireAdminApi(",
      },
    ]);
  });
});
