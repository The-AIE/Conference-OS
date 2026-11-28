/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readSchemaModels } from "./data-subject-pii-inventory.test";
import { EXPORT_POLICIES, validateExportPolicy } from "@/lib/data-subject-rights/export-fields";
import { PRIMARY_EXPORT_POLICIES } from "@/lib/data-subject-rights/primary-export";
import { COVERAGE_MODELS } from "@/lib/data-subject-rights/coverage-models";
import { ERASE_DELEGATES, ERASE_MODELS } from "@/lib/data-subject-rights/inventory";

const schema = readFileSync("prisma/schema.prisma", "utf8");
const models = readSchemaModels(schema);
const enums = new Map([...schema.matchAll(/^enum (\w+) \{([^}]+)\}/gm)].map(match => [
  match[1], [...match[2]!.matchAll(/^\s*(\w+)\s*(?:\/\/[^\n]*)?$/gm)].map(item => item[1]),
]));
const schemaType: Record<string, string[]> = {
  handle: ["String"], text: ["String"], email: ["String"], phone: ["String"],
  strings: ["String[]"], json: ["Json", "CreditBodyKind[]"], answer: ["Json"],
  integer: ["Int"], number: ["Float"], boolean: ["Boolean"], date: ["DateTime"],
};

describe("export policy schema and drift guards", () => {
  it.each(EXPORT_POLICIES)("validates every $model field type and nullable/enum contract against the schema", policy => {
    validateExportPolicy(policy);
    const fields = models.get(policy.model);
    expect(fields, policy.model).toBeDefined();
    for (const [name, treatment] of Object.entries(policy.fields)) {
      const field = fields!.find(item => item.name === name);
      expect(field, `${policy.model}.${name}`).toBeDefined();
      const nullable = typeof treatment === "string" ? treatment.endsWith("?") : Boolean(treatment.nullable);
      expect(nullable, `${policy.model}.${name}`).toBe(field!.optional);
      if (typeof treatment === "object") {
        expect([...treatment.values].sort()).toEqual(enums.get(field!.type.replace(/\?$/, ""))?.slice().sort());
      } else {
        const kind = treatment.replace(/\?$/, "");
        expect(schemaType[kind], kind).toContain(field!.type.replace(/\?$/, ""));
      }
      expect(name).not.toMatch(/token|secret|hash|password|challenge|clerk|endpoint|p256dh|^auth$|(?:registration|contact|profile|event|actor|entity)Id/i);
    }
  });
  it("matches exact primary delegates and has no catalog/primary overlap", () => {
    expect(PRIMARY_EXPORT_POLICIES.map(p => p.delegate)).toEqual([...ERASE_DELEGATES]);
    expect(PRIMARY_EXPORT_POLICIES.map(p => p.model)).toEqual([...ERASE_MODELS]);
    expect(COVERAGE_MODELS.some(p => PRIMARY_EXPORT_POLICIES.some(primary => primary.model === p.model))).toBe(false);
  });
  it("requires every catalog output field and shared/linked restriction", () => {
    for (const catalog of COVERAGE_MODELS.filter(p => p.ownership === "owned")) {
      const policy = EXPORT_POLICIES.find(p => p.model === catalog.model)!;
      expect(Object.keys(policy.fields).sort()).toEqual([...catalog.exportFields].sort());
      expect(Boolean(policy.shared)).toBe(Boolean(catalog.shared));
      if (catalog.ownedColumns) {
        expect(policy.exportFields.every(field => catalog.ownedColumns!.includes(field))).toBe(true);
      }
      expect(() => validateExportPolicy({ ...policy, shared: !policy.shared })).toThrow();
      expect(() => validateExportPolicy({ ...policy, exportFields: policy.exportFields.slice(1) })).toThrow();
      expect(() => validateExportPolicy({ ...policy, exportFields: [...policy.exportFields, policy.exportFields[0]!] })).toThrow();
    }
  });
});
