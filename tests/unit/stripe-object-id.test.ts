/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

const leaf = resolve("src/lib/payments/stripe-object-id.ts");
const prefixes = ["pi", "ch", "re", "evt", "dp", "in"] as const;
let stripeObjectId: typeof import("@/lib/payments/stripe-object-id").stripeObjectId;

describe("Stripe object ID parser", () => {
  beforeEach(async () => {
    vi.resetModules();
    ({ stripeObjectId } = await import("@/lib/payments/stripe-object-id"));
  });

  it.each(prefixes)("preserves string and expanded %s IDs after a cold import", (prefix) => {
    const id = `${prefix}_Fixture_123`;
    expect(stripeObjectId(id, prefix)).toBe(id);
    expect(stripeObjectId({ id, object: "expanded", metadata: {} }, prefix)).toBe(id);
    expect(stripeObjectId(`${prefix}_${"a".repeat(200)}`, prefix)).toBe(`${prefix}_${"a".repeat(200)}`);
    expect(stripeObjectId(`${prefix}_a`, prefix)).toBe(`${prefix}_a`);
  });

  it.each(prefixes)("rejects other object prefixes when expecting %s", (prefix) => {
    for (const other of prefixes.filter((candidate) => candidate !== prefix)) {
      expect(stripeObjectId(`${other}_fixture`, prefix)).toBeNull();
      expect(stripeObjectId({ id: `${other}_fixture` }, prefix)).toBeNull();
    }
  });

  it("rejects absent and malformed expanded objects", () => {
    for (const value of [
      null, undefined, false, true, 0, 1, {}, [], ["pi_fixture"],
      { id: null }, { id: undefined }, { id: 1 }, { id: {} },
      { id: { id: "pi_fixture" } }, new String("pi_fixture"),
      Object.assign([], { id: "pi_fixture" }), Object.create({ id: "pi_fixture" }),
    ]) {
      expect(stripeObjectId(value, "pi")).toBeNull();
    }
  });

  it("rejects malformed strings without trimming or coercion", () => {
    for (const id of [
      "", "pi", "pi_", "PI_fixture", "other_fixture", "pi-fixture", "pi_fixture!",
      " pi_fixture", "pi_fixture ", "pi_fixture\n", "pi_fixture\r\n", "pi_fixture\t",
      "pi_fix\nture", "pi_fixture\0", "pi_fixturé", `pi_${"a".repeat(201)}`,
    ]) {
      expect(stripeObjectId(id, "pi")).toBeNull();
      expect(stripeObjectId({ id }, "pi")).toBeNull();
    }
  });

  it("fails closed on an absent or unsupported expected prefix at runtime", () => {
    for (const prefix of [undefined, null, "", "other", "pi_", "p", "PI"]) {
      expect(stripeObjectId("pi_fixture", prefix as "pi")).toBeNull();
    }
  });
});

describe("Stripe object ID dependency boundary", () => {
  it("has no imports or re-exports, including type and deferred dependencies", () => {
    const source = ts.createSourceFile(leaf, readFileSync(leaf, "utf8"), ts.ScriptTarget.Latest, true);
    const dependencies: string[] = [];
    function visit(node: ts.Node) {
      if (
        ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node) ||
        ts.isImportTypeNode(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier) ||
        node.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node) && node.text === "require")
      ) dependencies.push(node.getText(source));
      ts.forEachChild(node, visit);
    }
    visit(source);
    expect(dependencies).toEqual([]);
  });

  it.each([false, true])("loads in a fresh Node process with every dependency forbidden (reverse=%s)", (reverse) => {
    // Native loading has no Vite aliases, application mocks, or warmed module cache.
    // Denying every outgoing edge also denies barrels that could hide the cycle.
    const script = `
      import assert from "node:assert/strict";
      import { registerHooks } from "node:module";
      const leaf = ${JSON.stringify(pathToFileURL(leaf).href)};
      const requests = [];
      registerHooks({ resolve(specifier, context, nextResolve) {
        if (context.parentURL === leaf) {
          requests.push(specifier);
          throw new Error("Stripe ID leaf dependency forbidden");
        }
        return nextResolve(specifier, context);
      } });
      const { stripeObjectId } = await import(leaf);
      const prefixes = ${JSON.stringify(reverse ? [...prefixes].reverse() : prefixes)};
      for (const prefix of prefixes) {
        const id = prefix + "_Fixture_123";
        assert.equal(stripeObjectId(id, prefix), id);
        assert.equal(stripeObjectId({ id }, prefix), id);
        assert.equal(stripeObjectId({ id: "other_fixture" }, prefix), null);
        assert.equal(stripeObjectId(null, prefix), null);
      }
      assert.deepEqual(requests, []);
      process.stdout.write("cold parser passed\\n");
    `;
    expect(execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })).toBe("cold parser passed\n");
  });
});
