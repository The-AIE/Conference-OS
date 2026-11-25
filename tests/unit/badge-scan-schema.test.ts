/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #119 (2107-c1): the badge-scanning schema contract. Schema persistence and
 * referential actions only, never token acceptance. Prisma.dmmf isn't
 * available from this repo's generator, so models, fields, types,
 * optionality, lists and @@unique sets come from parsePrismaSchema; enum
 * values, defaults, @@index, relation names and onDelete come from anchored
 * regexes on the schema text; foreign-key ON DELETE clauses and unique
 * indexes come from the migration SQL.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lintMigrationSql } from "../../scripts/migration-lint.mjs";
import {
  parsePrismaSchema,
  type ParsedPrismaModel,
} from "@/lib/identity/account-reference-registry";

const SCHEMA = readFileSync("prisma/schema.prisma", "utf8");
const MIGRATION_PATH =
  "prisma/migrations/20261124153518_badge_scan_and_sponsor_reps/migration.sql";
const MIGRATION = readFileSync(MIGRATION_PATH, "utf8");
const parsed = parsePrismaSchema(SCHEMA);

type FieldShape = { type: string; optional?: boolean; list?: boolean };

/**
 * The one expected shape for every new or changed model (AC1-AC6).
 * `unique` lists the @@unique sets that must exist; a later child may add
 * more (AC1 leaves the one-live-token rule to 2107-c2). `noUnique` is for a
 * model whose AC forbids any uniqueness rule.
 */
const EXPECTED: Record<
  string,
  { fields: Record<string, FieldShape>; unique?: string[][]; noUnique?: true }
> = {
  BadgeToken: {
    fields: {
      id: { type: "String" },
      eventId: { type: "String" },
      event: { type: "Event" },
      registrationId: { type: "String" },
      registration: { type: "Registration" },
      jti: { type: "String" },
      keyId: { type: "String" },
      issuedAt: { type: "DateTime" },
      expiresAt: { type: "DateTime" },
      revokedAt: { type: "DateTime", optional: true },
      replacedById: { type: "String", optional: true },
      replacedBy: { type: "BadgeToken", optional: true },
      replaces: { type: "BadgeToken", list: true },
    },
    // jti's uniqueness is the field-level @unique checked below; any rule
    // for unrevoked tokens belongs to 2107-c2 (AC1).
  },
  EventSponsorRep: {
    fields: {
      id: { type: "String" },
      eventSponsorId: { type: "String" },
      eventSponsor: { type: "EventSponsor" },
      clerkUserId: { type: "String" },
      isSponsorAdmin: { type: "Boolean" },
      // Owner decision 4: no human adder for invite, MCP or backfill rows.
      addedByUserId: { type: "String", optional: true },
      createdAt: { type: "DateTime" },
      removedAt: { type: "DateTime", optional: true },
    },
    unique: [["eventSponsorId", "clerkUserId"]],
  },
  BadgeScanDisclosure: {
    fields: {
      id: { type: "String" },
      eventId: { type: "String" },
      event: { type: "Event" },
      // Owner decision 1: the record outlives a deleted registration.
      scannedRegistrationId: { type: "String", optional: true },
      scannedRegistration: { type: "Registration", optional: true },
      scannerClerkUserId: { type: "String" },
      eventSponsorId: { type: "String", optional: true },
      eventSponsor: { type: "EventSponsor", optional: true },
      // Owner decision 8: the company, kept after the sponsor is removed.
      sponsorId: { type: "String", optional: true },
      kind: { type: "BadgeScanKind" },
      fields: { type: "String", list: true },
      createdAt: { type: "DateTime" },
      hiddenAt: { type: "DateTime", optional: true },
    },
    // AC3: "No uniqueness constraint: one row per scan event", so repeat
    // scans of one registration are allowed.
    noUnique: true,
  },
};

/** New fields on existing models (AC4-AC6); other fields are left alone. */
const ADDED_FIELDS: Record<string, Record<string, FieldShape>> = {
  Lead: {
    capturedByUserId: { type: "String", optional: true },
    assignedToUserId: { type: "String", optional: true },
    registrationId: { type: "String", optional: true },
    registration: { type: "Registration", optional: true },
    assignedAt: { type: "DateTime", optional: true },
  },
  Event: {
    badgeScanMode: { type: "BadgeScanMode" },
    badgeScanEnabled: { type: "Boolean" },
    badgeTokens: { type: "BadgeToken", list: true },
    badgeScanDisclosures: { type: "BadgeScanDisclosure", list: true },
  },
  Registration: {
    badgeTokens: { type: "BadgeToken", list: true },
    badgeScanDisclosures: { type: "BadgeScanDisclosure", list: true },
    leads: { type: "Lead", list: true },
  },
  EventSponsor: {
    reps: { type: "EventSponsorRep", list: true },
    badgeScanDisclosures: { type: "BadgeScanDisclosure", list: true },
  },
};

function model(name: string): ParsedPrismaModel {
  const found = parsed.models.find((m) => m.name === name);
  if (!found) throw new Error(`model ${name} not found`);
  return found;
}

function shapeOf(m: ParsedPrismaModel, field: string): FieldShape | undefined {
  const f = m.fields.find((x) => x.name === field);
  if (!f) return undefined;
  return {
    type: f.typeName,
    ...(f.optional ? { optional: true } : {}),
    ...(f.list ? { list: true } : {}),
  };
}

/** The text of one model or enum block, anchored at its opening line. */
function block(kind: "model" | "enum", name: string): string {
  const match = SCHEMA.match(new RegExp(`^${kind} ${name} \\{\\n([\\s\\S]*?)^\\}`, "m"));
  if (!match) throw new Error(`${kind} ${name} not found`);
  return match[1];
}

/** The attribute text of one field line inside a model. */
function fieldLine(modelName: string, field: string): string {
  const line = block("model", modelName)
    .split("\n")
    .find((l) => new RegExp(`^\\s+${field}\\s`).test(l));
  if (!line) throw new Error(`${modelName}.${field} not found`);
  return line.trim();
}

/** Executable SQL: comments stripped, whitespace collapsed. */
const SQL = MIGRATION.split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n")
  .replace(/\s+/g, " ");

/**
 * "<target> <ON DELETE>" for the foreign key from `columns` of `table`.
 * `targets` defaults to the target's id; a composite key names both lists.
 */
function foreignKey(table: string, columns: string | string[], targets: string[] = ["id"]): string {
  const list = (names: string[]) => names.map((name) => `"${name}"`).join(", ");
  const from = list(typeof columns === "string" ? [columns] : columns);
  const escape = (text: string) => text.replace(/[()]/g, "\\$&");
  const match = SQL.match(
    new RegExp(
      `ALTER TABLE "${table}" ADD CONSTRAINT "[^"]+" FOREIGN KEY ${escape(`(${from})`)} REFERENCES "([^"]+)"${escape(`(${list(targets)})`)} ON DELETE (CASCADE|SET NULL|RESTRICT|NO ACTION)`
    )
  );
  if (!match) throw new Error(`no foreign key for ${table}.${from}`);
  return `${match[1]} ${match[2]}`;
}

describe("badge scanning schema (#119, 2107-c1)", () => {
  it("parses the checked-in schema without problems", () => {
    expect(parsed.problems).toEqual([]);
  });

  it("defines each new model with the expected fields and unique sets", () => {
    for (const [name, expected] of Object.entries(EXPECTED)) {
      const m = model(name);
      // Every specified field with its exact shape, compared one field at a
      // time: a field turning optional or into a list fails, while a field a
      // later child adds does not. (toMatchObject on the whole map would miss
      // a required field going optional, since `optional` is only present
      // when true.) Unique sets follow the same rule: each specified set must
      // exist, and a set a later child adds does not fail, except on a model
      // whose AC forbids uniqueness.
      for (const [field, shape] of Object.entries(expected.fields)) {
        expect(shapeOf(m, field), `${name}.${field}`).toEqual(shape);
      }
      for (const set of expected.unique ?? []) {
        expect(m.uniqueSets, name).toContainEqual(set);
      }
      if (expected.noUnique) {
        expect(m.uniqueSets, name).toEqual([]);
        // A field-level @unique counts too: on scannerClerkUserId it would
        // stop one scanner scanning twice. Only the @id key may be unique.
        expect(
          m.fields.filter((f) => f.fieldUnique).map((f) => f.name),
          name,
        ).toEqual(["id"]);
      }
    }
    expect(model("BadgeToken").fields.find((f) => f.name === "jti")?.fieldUnique).toBe(true);
  });

  it("adds the new fields to existing models, nullable or defaulted", () => {
    for (const [name, fields] of Object.entries(ADDED_FIELDS)) {
      const m = model(name);
      for (const [field, shape] of Object.entries(fields)) {
        expect(shapeOf(m, field), `${name}.${field}`).toEqual(shape);
      }
    }
    // A required capturedByUserId or registrationId would make booth-token
    // leads uncreatable or unreadable.
    expect(shapeOf(model("Lead"), "capturedByUserId")?.optional).toBe(true);
    expect(shapeOf(model("Lead"), "registrationId")?.optional).toBe(true);
    // Owner decision 5: registrationId leads, so the unique also serves registration deletes.
    expect(model("Lead").uniqueSets).toContainEqual(["registrationId", "eventSponsorId"]);
    // The existing offline-replay key is untouched.
    expect(model("Lead").uniqueSets).toContainEqual(["capturedByTokenId", "idempotencyKey"]);
  });

  it("declares the enums with exactly their values", () => {
    const values = (name: string) =>
      block("enum", name)
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("//"));
    expect(values("BadgeScanMode")).toEqual(["LEGACY", "SIGNED"]);
    expect(values("BadgeScanKind")).toEqual(["ATTENDEE", "SPONSOR"]);
    // The existing sources stay and BADGE_SCAN is added; a later source
    // added by another change doesn't fail this.
    expect(values("LeadSource")).toEqual(expect.arrayContaining(["BOOTH_SCAN", "VIRTUAL_BOOTH", "BADGE_SCAN"]));
  });

  it("defaults badge scanning off and LEGACY, and the other defaults as specified", () => {
    expect(fieldLine("Event", "badgeScanMode")).toMatch(/@default\(LEGACY\)/);
    expect(fieldLine("Event", "badgeScanEnabled")).toMatch(/@default\(false\)$/);
    expect(fieldLine("EventSponsorRep", "isSponsorAdmin")).toMatch(/@default\(false\)$/);
    expect(fieldLine("BadgeScanDisclosure", "fields")).toMatch(/^fields\s+String\[\]\s+@default\(\[\]\)$/);
    expect(SQL).toContain(`"badgeScanEnabled" BOOLEAN NOT NULL DEFAULT false`);
    expect(SQL).toContain(`"badgeScanMode" "BadgeScanMode" NOT NULL DEFAULT 'LEGACY'`);
  });

  it("names the relations and sets onDelete on the owning side", () => {
    expect(fieldLine("BadgeToken", "replacedBy")).toMatch(
      /@relation\("BadgeTokenReplacement", fields: \[replacedById\], references: \[id\], onDelete: SetNull\)/
    );
    expect(fieldLine("BadgeToken", "replaces")).toMatch(/@relation\("BadgeTokenReplacement"\)$/);
    expect(fieldLine("EventSponsorRep", "eventSponsor")).toMatch(
      /@relation\("EventSponsorRepMembership", fields: \[eventSponsorId\], references: \[id\], onDelete: Cascade\)/
    );
    expect(fieldLine("EventSponsor", "reps")).toMatch(/@relation\("EventSponsorRepMembership"\)$/);
    expect(fieldLine("BadgeToken", "event")).toMatch(/onDelete: Cascade\)/);
    expect(fieldLine("BadgeToken", "registration")).toMatch(
      /@relation\(fields: \[registrationId, eventId\], references: \[id, eventId\], onDelete: Cascade\)/
    );
    expect(fieldLine("BadgeScanDisclosure", "event")).toMatch(/onDelete: Cascade\)/);
    expect(fieldLine("BadgeScanDisclosure", "scannedRegistration")).toMatch(/onDelete: SetNull\)/);
    // A snapshot, not a relation: it must survive the Sponsor row too.
    expect(fieldLine("BadgeScanDisclosure", "sponsorId")).toMatch(/^sponsorId\s+String\?$/);
    expect(fieldLine("BadgeScanDisclosure", "eventSponsor")).toMatch(/onDelete: SetNull\)/);
    expect(fieldLine("Lead", "registration")).toMatch(/onDelete: SetNull\)/);
  });

  it("indexes the lookups the later children need", () => {
    expect(block("model", "BadgeToken")).toMatch(/^\s+@@index\(\[registrationId, revokedAt\]\)$/m);
    // The reverse rep lookup: which sponsors is this signed-in user a rep for.
    expect(block("model", "EventSponsorRep")).toMatch(/^\s+@@index\(\[clerkUserId\]\)$/m);
  });

  it("indexes every new foreign key by its own column, so cascades and SET NULLs don't scan", () => {
    // Postgres checks a child FK once per deleted parent row; without an
    // index leading with the column, an event delete scans these tables
    // once per registration.
    expect(block("model", "BadgeToken")).toMatch(/^\s+@@index\(\[eventId\]\)$/m);
    expect(block("model", "BadgeToken")).toMatch(/^\s+@@index\(\[replacedById\]\)$/m);
    expect(block("model", "BadgeScanDisclosure")).toMatch(/^\s+@@index\(\[eventId\]\)$/m);
    expect(block("model", "BadgeScanDisclosure")).toMatch(/^\s+@@index\(\[scannedRegistrationId\]\)$/m);
    expect(block("model", "BadgeScanDisclosure")).toMatch(/^\s+@@index\(\[eventSponsorId\]\)$/m);
    // Owner decision 5: Lead's unique leads with registrationId, so no
    // separate registrationId index (and no composite beside eventId).
    expect(block("model", "Lead")).toMatch(/^\s+@@unique\(\[registrationId, eventSponsorId\]\)$/m);
    expect(block("model", "Lead")).not.toMatch(/^\s+@@index\(\[registrationId\]\)$/m);
    expect(block("model", "BadgeScanDisclosure")).not.toMatch(/@@index\(\[eventId, scannedRegistrationId\]\)/);
    for (const index of [
      'CREATE INDEX "BadgeToken_eventId_idx" ON "BadgeToken"("eventId");',
      'CREATE INDEX "BadgeToken_replacedById_idx" ON "BadgeToken"("replacedById");',
      'CREATE INDEX "EventSponsorRep_clerkUserId_idx" ON "EventSponsorRep"("clerkUserId");',
      'CREATE INDEX "BadgeScanDisclosure_eventId_idx" ON "BadgeScanDisclosure"("eventId");',
      'CREATE INDEX "BadgeScanDisclosure_scannedRegistrationId_idx" ON "BadgeScanDisclosure"("scannedRegistrationId");',
      'CREATE INDEX "BadgeScanDisclosure_eventSponsorId_idx" ON "BadgeScanDisclosure"("eventSponsorId");',
    ]) {
      expect(SQL).toContain(index);
    }
  });

  it("carries the same referential actions into the migration's foreign keys", () => {
    expect(foreignKey("BadgeToken", "eventId")).toBe("Event CASCADE");
    // Same-event by foreign key (#357 r4691063812): the token's
    // registration must belong to the token's event, and the single-column
    // key it replaced is gone.
    expect(foreignKey("BadgeToken", ["registrationId", "eventId"], ["id", "eventId"])).toBe("Registration CASCADE");
    expect(() => foreignKey("BadgeToken", "registrationId")).toThrow("no foreign key");
    expect(foreignKey("BadgeToken", "replacedById")).toBe("BadgeToken SET NULL");
    expect(foreignKey("EventSponsorRep", "eventSponsorId")).toBe("EventSponsor CASCADE");
    expect(foreignKey("BadgeScanDisclosure", "eventId")).toBe("Event CASCADE");
    // Deleting a registration keeps the record of who received its data.
    expect(foreignKey("BadgeScanDisclosure", "scannedRegistrationId")).toBe("Registration SET NULL");
    // Removing a sponsor must keep the disclosure, not delete it.
    expect(foreignKey("BadgeScanDisclosure", "eventSponsorId")).toBe("EventSponsor SET NULL");
    expect(foreignKey("Lead", "registrationId")).toBe("Registration SET NULL");
  });

  it("creates the unique indexes in the migration", () => {
    expect(SQL).toContain('CREATE UNIQUE INDEX "BadgeToken_jti_key" ON "BadgeToken"("jti");');
    // The target of BadgeToken's same-event key; trivially unique (id is the
    // primary key), so it can't fail on existing rows.
    expect(block("model", "Registration")).toMatch(/^\s+@@unique\(\[id, eventId\]\)$/m);
    expect(SQL).toContain('CREATE UNIQUE INDEX "Registration_id_eventId_key" ON "Registration"("id", "eventId");');
    expect(SQL).toContain(
      'CREATE UNIQUE INDEX "EventSponsorRep_eventSponsorId_clerkUserId_key" ON "EventSponsorRep"("eventSponsorId", "clerkUserId");'
    );
    expect(SQL).toContain(
      'CREATE UNIQUE INDEX "Lead_registrationId_eventSponsorId_key" ON "Lead"("registrationId", "eventSponsorId");'
    );
  });

  it("is additive: every statement passes the migration lint with no override or exception", () => {
    // The same classifier CI runs on this file (#357 r4687944947): it
    // rejects drops, renames, retypes, rewrites and NOT NULL without a
    // default, so this test doesn't keep its own copy of those rules.
    const result = lintMigrationSql(MIGRATION);
    expect(result.rejected).toEqual([]);
    expect(result.safe).toBe(true);
    expect(result.override).toBe(false);
    for (const { operation, statement } of result.approved) {
      expect(operation, statement).not.toMatch(/override|exempted/);
    }
    const addedColumns = [...SQL.matchAll(/ADD COLUMN "(\w+)"/g)].map((m) => m[1]);
    expect(addedColumns.length).toBe(6);
  });
});
