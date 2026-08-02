/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  findForbiddenBoundaryUsages,
  findForbiddenClerkImports,
  findForbiddenIdentityTestOverrides,
} from "./clerk-import-boundary.mjs";

test("Clerk boundary rejects a new direct provider import", () => {
  const result = findForbiddenClerkImports(
    [
      {
        path: "src/app/new-action.ts",
        source: 'const { auth } = await import("@clerk/nextjs/server");',
      },
    ],
    new Set()
  );
  assert.deepEqual(result, ["src/app/new-action.ts"]);
});

test("Clerk boundary rejects side-effect and template-literal imports", () => {
  const result = findForbiddenClerkImports(
    [
      {
        path: "src/app/side-effect.ts",
        source: 'import "@clerk/nextjs/server";',
      },
      {
        path: "src/app/template.ts",
        source: "const sdk = await import(`@clerk/nextjs/server`);",
      },
    ],
    new Set()
  );
  assert.deepEqual(result, [
    "src/app/side-effect.ts",
    "src/app/template.ts",
  ]);
});

test("Clerk boundary rejects a Prettier-wrapped dynamic import", () => {
  const result = findForbiddenClerkImports(
    [
      {
        path: "src/app/wrapped.ts",
        source:
          'const { auth } = await import(\n  "@clerk/nextjs/server"\n);',
      },
    ],
    new Set()
  );
  assert.deepEqual(result, ["src/app/wrapped.ts"]);
});

test("Clerk boundary permits an explicit adapter seam", () => {
  const result = findForbiddenClerkImports(
    [
      {
        path: "src/lib/identity/clerk.ts",
        source: 'const { auth } = await import("@clerk/nextjs/server");',
      },
    ],
    new Set(["src/lib/identity/clerk.ts"])
  );
  assert.deepEqual(result, []);
});

test("Clerk boundary ignores provider-neutral product code", () => {
  const result = findForbiddenClerkImports(
    [
      {
        path: "src/app/action.ts",
        source: 'import { getCurrentUser } from "@/lib/auth";',
      },
    ],
    new Set()
  );
  assert.deepEqual(result, []);
});

test("Clerk boundary scans direct imports represented by root runtime files", () => {
  const result = findForbiddenBoundaryUsages(
    [
      {
        path: "instrumentation.ts",
        source: 'import { auth } from "@clerk/nextjs/server";',
      },
    ],
    new Set()
  );
  assert.deepEqual(result, ["instrumentation.ts"]);
});

test("identity provider override is forbidden in product code", () => {
  const result = findForbiddenIdentityTestOverrides([
    {
      path: "src/app/action.ts",
      source:
        'import { setIdentityProviderForTests } from "@/lib/identity/provider";',
    },
    {
      path: "src/lib/identity/provider.ts",
      source: "export function setIdentityProviderForTests() {}",
    },
  ]);
  assert.deepEqual(result, ["src/app/action.ts"]);
});
