/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { NextRequest } from "next/server";
import {
  API_SURFACE,
  DOCUMENTED_API_SCOPES,
  NONEXISTENT_V1_PATHS,
  getApiSurfaceManifest,
} from "../../src/lib/api-surface";
import { buildOpenApiDocument } from "../../src/lib/openapi";
import { GET as docsGet } from "../../src/app/api/docs/route";
import type { ApiScope } from "../../src/lib/api-auth";

const ROOT = join(__dirname, "../..");
const API_ROOT = join(ROOT, "src/app/api");

const METHOD_RE =
  /export\s+async\s+function\s+(GET|POST|PUT|PATCH|DELETE|HEAD)\b/g;
const REEXPORT_RE =
  /export\s+const\s+\{\s*([^}]+)\s*\}\s*=\s*serve\s*\(/;

function walkRouteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkRouteFiles(full));
      continue;
    }
    if (name === "route.ts" || name === "route.tsx") {
      out.push(full);
    }
  }
  return out;
}

function fileToOpenApiPath(abs: string): string {
  const rel = relative(join(ROOT, "src/app"), abs).replace(/\\/g, "/");
  return (
    "/" +
    rel
      .replace(/\/route\.tsx?$/, "")
      .replace(/\[([^\]]+)\]/g, "{$1}")
  );
}

function methodsInSource(source: string, reexported: boolean | undefined): Set<string> {
  const found = new Set<string>();
  let m: RegExpExecArray | null;
  const re = new RegExp(METHOD_RE.source, "g");
  while ((m = re.exec(source)) !== null) {
    found.add(m[1]);
  }
  if (reexported || found.size === 0) {
    const reexport = source.match(REEXPORT_RE);
    if (reexport) {
      for (const part of reexport[1].split(",")) {
        const name = part.trim();
        if (name) found.add(name);
      }
    }
  }
  return found;
}

describe("API surface catalog (issue #724)", () => {
  it("lists every route file under src/app/api exactly once", () => {
    const files = walkRouteFiles(API_ROOT).map((f) =>
      relative(ROOT, f).replace(/\\/g, "/")
    );
    const catalogSources = API_SURFACE.map((r) => r.source).sort();
    const disk = [...files].sort();
    expect(catalogSources).toEqual(disk);
  });

  it("resolves every catalog source path and matches methods", () => {
    for (const route of API_SURFACE) {
      const abs = join(ROOT, route.source);
      expect(existsSync(abs), `missing ${route.source}`).toBe(true);
      const text = readFileSync(abs, "utf8");
      const onDisk = methodsInSource(text, route.reexportedMethods);
      const catalog = new Set(route.operations.map((op) => op.method));
      expect(
        [...catalog].sort(),
        `methods for ${route.path}`
      ).toEqual([...onDisk].sort());
      expect(fileToOpenApiPath(abs)).toBe(route.path);
    }
  });

  it("keeps paths sorted and unique", () => {
    const paths = API_SURFACE.map((r) => r.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect([...paths].sort((a, b) => a.localeCompare(b))).toEqual(paths);
  });

  it("does not claim nonexistent v1 endpoints", () => {
    const paths = new Set(API_SURFACE.map((r) => r.path));
    for (const ghost of NONEXISTENT_V1_PATHS) {
      expect(paths.has(ghost), ghost).toBe(false);
    }
  });

  it("documents every ApiScope string used by validateApiKey", () => {
    // Importing the type is compile-time; runtime list must stay in sync with
    // the union in api-auth.ts — checked by including known scopes.
    const required: ApiScope[] = [
      "events:read",
      "events:write",
      "registrations:read",
      "registrations:write",
      "scholarships:read",
      "scholarships:write",
      "cfp:read",
      "cfp:write",
      "sessions:read",
      "sessions:write",
      "rooms:read",
      "rooms:write",
      "sponsors:read",
      "sponsors:write",
      "comms:read",
      "comms:write",
      "reports:read",
      "faq:read",
      "faq:write",
      "checkin:write",
      "mcp",
    ];
    expect([...DOCUMENTED_API_SCOPES].sort()).toEqual([...required].sort());
  });

  it("OpenAPI paths are exactly the catalog paths", () => {
    const doc = buildOpenApiDocument();
    expect(doc.openapi).toBe("3.1.0");
    const openapiPaths = Object.keys(doc.paths).sort();
    const catalogPaths = API_SURFACE.map((r) => r.path).sort();
    expect(openapiPaths).toEqual(catalogPaths);
    for (const route of API_SURFACE) {
      const item = doc.paths[route.path];
      for (const op of route.operations) {
        expect(item[op.method.toLowerCase()]).toBeDefined();
      }
    }
    for (const ghost of NONEXISTENT_V1_PATHS) {
      expect(doc.paths[ghost]).toBeUndefined();
    }
  });

  it("GET /api/docs serves openapi + api manifests", async () => {
    const openapiRes = await docsGet(
      new NextRequest("http://localhost/api/docs?manifest=openapi")
    );
    expect(openapiRes.status).toBe(200);
    const openapi = await openapiRes.json();
    expect(openapi.openapi).toBe("3.1.0");
    expect(openapi.paths["/api/v1/events"]).toBeDefined();
    expect(openapi.paths["/api/v1/events/{slug}/cfp"]).toBeUndefined();

    const apiRes = await docsGet(
      new NextRequest("http://localhost/api/docs?manifest=api")
    );
    expect(apiRes.status).toBe(200);
    const surface = await apiRes.json();
    expect(surface.counts.routes).toBe(API_SURFACE.length);
    expect(surface.routes.length).toBe(API_SURFACE.length);

    const indexRes = await docsGet(new NextRequest("http://localhost/api/docs"));
    const index = await indexRes.json();
    expect(index.developerApi?.openapiHref).toBe("/api/docs?manifest=openapi");
    expect(index.developerApi?.surfaceHref).toBe("/api/docs?manifest=api");
  });

  it("manifest helper matches catalog counts", () => {
    const m = getApiSurfaceManifest();
    expect(m.counts.routes).toBe(API_SURFACE.length);
    expect(m.counts.operations).toBe(
      API_SURFACE.reduce((n, r) => n + r.operations.length, 0)
    );
  });
});
