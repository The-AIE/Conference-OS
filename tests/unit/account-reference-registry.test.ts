/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  ACCOUNT_REFERENCE_REGISTRY,
  type AccountReferenceEntry,
  JSON_FIELD_CLASSIFICATION,
  MIN_PARSED_MODELS,
  checkRegistryCompleteness,
  parsePrismaSchema,
  type AccountReferencePolicy,
} from "@/lib/identity/account-reference-registry";

const schemaPath = fileURLToPath(
  new URL("../../prisma/schema.prisma", import.meta.url),
);
const schemaText = readFileSync(schemaPath, "utf8");

function field(modelName: string, fieldName: string) {
  const model = parsePrismaSchema(schemaText).models.find(
    (candidate) => candidate.name === modelName,
  );
  return model?.fields.find((candidate) => candidate.name === fieldName);
}

function entry(model: string, fieldName: string, jsonPath?: string) {
  return ACCOUNT_REFERENCE_REGISTRY.find(
    (candidate) =>
      candidate.model === model &&
      candidate.field === fieldName &&
      (jsonPath === undefined
        ? candidate.kind !== "json-path"
        : candidate.jsonPath === jsonPath),
  );
}

describe("parsePrismaSchema", () => {
  it("finds the real schema and known Clerk-id fields", () => {
    const parsed = parsePrismaSchema(schemaText);
    expect(parsed.models.length).toBeGreaterThan(MIN_PARSED_MODELS);

    const profile = field("UserProfile", "clerkUserId");
    expect(profile).toMatchObject({
      typeName: "String",
      list: false,
      optional: false,
    });

    const registration = field("Registration", "clerkUserId");
    expect(registration).toMatchObject({
      typeName: "String",
      list: false,
      optional: true,
    });

    const mentions = field("SupportCaseNote", "mentionedClerkIds");
    expect(mentions).toMatchObject({
      typeName: "String",
      list: true,
    });

    expect(profile?.fieldUnique).toBe(true);
    const score = parsePrismaSchema(schemaText).models.find(
      (model) => model.name === "CfpScore",
    );
    expect(score?.uniqueSets).toContainEqual([
      "submissionId",
      "reviewerClerkId",
    ]);
    expect(parsePrismaSchema(schemaText).problems).toEqual([]);
  });

  it("normalizes @@unique and @@id field lists, including named and sorted forms", () => {
    const parsed = parsePrismaSchema(`
      model SpeakerApplicant {
        clerkUserId String
        otherId String
        @@unique(fields: [clerkUserId])
        @@unique([clerkUserId(sort: Desc)])
        @@unique([clerkUserId(length: 10)])
        @@id([clerkUserId, otherId])
      }
    `);
    const model = parsed.models.find(
      (candidate) => candidate.name === "SpeakerApplicant",
    );
    expect(parsed.problems).toEqual([]);
    expect(model?.uniqueSets).toEqual([
      ["clerkUserId"],
      ["clerkUserId"],
      ["clerkUserId"],
      ["clerkUserId", "otherId"],
    ]);
  });

  it("fails closed when the schema text is empty or too small to be the real file", () => {
    expect(parsePrismaSchema("").models).toEqual([]);
    expect(
      parsePrismaSchema("model Tiny {\n  id String @id\n}\n").models,
    ).toHaveLength(1);
    expect(checkRegistryCompleteness("").length).toBeGreaterThan(0);
    expect(
      checkRegistryCompleteness("model Tiny {\n  id String @id\n}\n").some(
        (problem) => problem.includes("models"),
      ),
    ).toBe(true);
  });
});

describe("checkRegistryCompleteness", () => {
  it("accepts prisma/schema.prisma as checked in", () => {
    expect(checkRegistryCompleteness(schemaText)).toEqual([]);
  });

  it("reports a Clerk-id column and a Json field added only to the schema text", () => {
    const mutated = schemaText.replace(
      "model Venue {\n",
      "model Venue {\n  deletedByClerkId String?\n  extra Json?\n",
    );
    expect(mutated).not.toBe(schemaText);

    const problems = checkRegistryCompleteness(mutated);
    expect(problems.some((problem) => problem.includes("Venue.deletedByClerkId"))).toBe(
      true,
    );
    expect(problems.some((problem) => problem.includes("Venue.extra"))).toBe(
      true,
    );
  });

  it("requires unique-collapse when a Clerk-id column is added to @@unique", () => {
    const mutated = schemaText.replace(
      "model SpeakerApplicant {",
      "model SpeakerApplicant {\n  @@unique([clerkUserId])",
    );
    expect(mutated).not.toBe(schemaText);
    const problems = checkRegistryCompleteness(mutated);
    expect(
      problems.some(
        (problem) =>
          problem.includes("SpeakerApplicant.clerkUserId") &&
          problem.includes("unique-collapse"),
      ),
    ).toBe(true);
  });

  it("reports fields that Prisma accepts behind an inline block comment", () => {
    const mutated = schemaText.replace(
      "model Venue {\n",
      "model Venue {\n  /* optional owner */ clerkUserId String?\n  /* metadata */ extra Json?\n",
    );
    expect(mutated).not.toBe(schemaText);
    const problems = checkRegistryCompleteness(mutated);
    expect(
      problems.some((problem) => problem.includes("Venue.clerkUserId")),
    ).toBe(true);
    expect(problems.some((problem) => problem.includes("Venue.extra"))).toBe(
      true,
    );
  });

  it("reports a model whose declaration follows a block comment", () => {
    const mutated = schemaText.replace(
      "model Venue {\n",
      "/* concealed\nowner */ model HiddenGrant {\n  clerkUserId String\n}\nmodel Venue {\n",
    );
    expect(mutated).not.toBe(schemaText);
    const problems = checkRegistryCompleteness(mutated);
    expect(
      problems.some((problem) => problem.includes("HiddenGrant.clerkUserId")),
    ).toBe(true);
  });

  it("reports unrecognized model and top-level lines instead of skipping them", () => {
    const mutated = schemaText.replace(
      "model Venue {\n",
      "model Venue {\n  this is not prisma\n}\nbogus top level\n",
    );
    expect(mutated).not.toBe(schemaText);
    const problems = checkRegistryCompleteness(mutated);
    expect(
      problems.some(
        (problem) => problem.includes("Venue") && problem.includes("not prisma"),
      ),
    ).toBe(true);
    expect(problems.some((problem) => problem.includes("bogus top level"))).toBe(
      true,
    );
  });

  it("requires unique-collapse for the named @@unique(fields:) form", () => {
    const mutated = schemaText.replace(
      "model SpeakerApplicant {",
      "model SpeakerApplicant {\n  @@unique(fields: [clerkUserId])",
    );
    expect(mutated).not.toBe(schemaText);
    const problems = checkRegistryCompleteness(mutated);
    expect(
      problems.some(
        (problem) =>
          problem.includes("SpeakerApplicant.clerkUserId") &&
          problem.includes("unique-collapse"),
      ),
    ).toBe(true);
  });

  it("requires unique-collapse when @@unique names a field with sort args", () => {
    const mutated = schemaText.replace(
      "model SpeakerApplicant {",
      "model SpeakerApplicant {\n  @@unique([clerkUserId(sort: Desc)])",
    );
    expect(mutated).not.toBe(schemaText);
    const problems = checkRegistryCompleteness(mutated);
    expect(
      problems.some(
        (problem) =>
          problem.includes("SpeakerApplicant.clerkUserId") &&
          problem.includes("unique-collapse"),
      ),
    ).toBe(true);
  });

  it("requires unique-collapse when a field-level @id is the Clerk-id column", () => {
    const mutated = schemaText
      .replace(
        "model CfpCommunicationSettings {\n  id                    String   @id @default(cuid())\n",
        "model CfpCommunicationSettings {\n  id                    String   @unique @default(cuid())\n",
      )
      .replace(
        "  updatedByClerkId      String\n",
        "  updatedByClerkId      String   @id\n",
      );
    expect(mutated).not.toBe(schemaText);

    const parsed = parsePrismaSchema(mutated);
    const model = parsed.models.find(
      (candidate) => candidate.name === "CfpCommunicationSettings",
    );
    expect({
      parseProblems: parsed.problems,
      fieldUnique: model?.fields.find(
        (candidate) => candidate.name === "updatedByClerkId",
      )?.fieldUnique,
      problems: checkRegistryCompleteness(mutated).filter((problem) =>
        problem.includes("CfpCommunicationSettings"),
      ),
    }).toEqual({
      parseProblems: [],
      fieldUnique: true,
      problems: [
        "CfpCommunicationSettings.updatedByClerkId is part of a unique key but policy is move; expected unique-collapse",
      ],
    });
  });

  it("ignores fields: inside a quoted @@unique map and still flags the positional Clerk id", () => {
    // emailNorm is a real SpeakerApplicant column (String @unique); no rename.
    const probe =
      '@@unique([clerkUserId], map: "linked_user, fields: [emailNorm]")';
    const mutated = schemaText.replace(
      "model SpeakerApplicant {",
      `model SpeakerApplicant {\n  ${probe}`,
    );
    expect(mutated).not.toBe(schemaText);

    const parsed = parsePrismaSchema(mutated);
    const model = parsed.models.find(
      (candidate) => candidate.name === "SpeakerApplicant",
    );
    expect({
      parseProblems: parsed.problems,
      uniqueSets: model?.uniqueSets,
      problems: checkRegistryCompleteness(mutated).filter((problem) =>
        problem.includes("SpeakerApplicant"),
      ),
    }).toEqual({
      parseProblems: [],
      uniqueSets: [["clerkUserId"]],
      problems: [
        "SpeakerApplicant.clerkUserId is part of a unique key but policy is move; expected unique-collapse",
      ],
    });
  });

  it("accepts credential for a Clerk id in a unique key, since a credential never moves", () => {
    // EventSponsorRep.clerkUserId is in @@unique([eventSponsorId, clerkUserId])
    // and is a credential (#357 r4685328460); a move policy there still fails.
    expect(
      checkRegistryCompleteness(schemaText).filter((problem) => problem.includes("EventSponsorRep")),
    ).toEqual([]);
    const entry = ACCOUNT_REFERENCE_REGISTRY.find(
      (candidate) => candidate.model === "EventSponsorRep" && candidate.field === "clerkUserId",
    );
    expect(entry?.policy).toBe("credential");
    // A removed rep row stays put as history rather than moving into the
    // kept account's unique key (#357 r4686757097). The marker is data the
    // planner can read, not only prose (#357 r4687944428).
    expect(entry?.inactiveWhen).toBe("removedAt");
  });

  it("requires inactiveWhen for a credential in a composite key, and checks the field it names", () => {
    const rep = ACCOUNT_REFERENCE_REGISTRY.find(
      (candidate) => candidate.model === "EventSponsorRep" && candidate.field === "clerkUserId",
    );
    if (!rep) throw new Error("EventSponsorRep.clerkUserId row missing");
    const withRep = (replacement: AccountReferenceEntry) =>
      ACCOUNT_REFERENCE_REGISTRY.map((candidate) => (candidate === rep ? replacement : candidate));
    const repProblems = (schema: string, registry: readonly AccountReferenceEntry[]) =>
      checkRegistryCompleteness(schema, registry).filter((problem) => problem.includes("EventSponsorRep"));

    const { inactiveWhen: _dropped, ...noMarker } = rep;
    expect(repProblems(schemaText, withRep(noMarker))).toEqual([
      "EventSponsorRep.clerkUserId is a credential in a composite unique key but has no inactiveWhen; name the field that marks an inactive row",
    ]);
    expect(repProblems(schemaText, withRep({ ...rep, inactiveWhen: "deletedAt" }))).toEqual([
      "EventSponsorRep.clerkUserId inactiveWhen deletedAt is not a field of EventSponsorRep",
    ]);
    expect(repProblems(schemaText, withRep({ ...rep, inactiveWhen: "createdAt" }))).toEqual([
      "EventSponsorRep.clerkUserId inactiveWhen createdAt must be a nullable DateTime field (got DateTime)",
    ]);
    // Not a column at all (#357 r4691062847): a relation field, the Clerk-id
    // column itself, a member of its unique key, a nullable non-timestamp.
    expect(repProblems(schemaText, withRep({ ...rep, inactiveWhen: "eventSponsor" }))).toEqual([
      "EventSponsorRep.clerkUserId inactiveWhen eventSponsor must be a nullable DateTime field (got EventSponsor)",
    ]);
    expect(repProblems(schemaText, withRep({ ...rep, inactiveWhen: "clerkUserId" }))).toEqual([
      "EventSponsorRep.clerkUserId inactiveWhen clerkUserId is the Clerk-id field itself",
    ]);
    expect(repProblems(schemaText, withRep({ ...rep, inactiveWhen: "eventSponsorId" }))).toEqual([
      "EventSponsorRep.clerkUserId inactiveWhen eventSponsorId is in a unique key with clerkUserId",
    ]);
    expect(repProblems(schemaText, withRep({ ...rep, inactiveWhen: "addedByUserId" }))).toEqual([
      "EventSponsorRep.clerkUserId inactiveWhen addedByUserId must be a nullable DateTime field (got String?)",
    ]);
    expect(repProblems(schemaText, withRep({ ...rep, policy: "move" }))).toEqual([
      "EventSponsorRep.clerkUserId is part of a unique key but policy is move; expected unique-collapse, or credential with inactiveWhen for an access grant",
      "EventSponsorRep.clerkUserId sets inactiveWhen but policy is move; only credential rows use it",
    ]);
  });

  it("moves a lead assignment with the person, since the rep row, not the assignment, grants access (#357 r4691062043)", () => {
    // A credential assignment could never fire its own block: the rep row
    // behind it blocks first, and clearing that (removedAt) left the leads on
    // a retired id. Moving it follows the person; the rep row stays the
    // credential an owner re-grants.
    const lead = ACCOUNT_REFERENCE_REGISTRY.find(
      (candidate) => candidate.model === "Lead" && candidate.field === "assignedToUserId",
    );
    const rep = ACCOUNT_REFERENCE_REGISTRY.find(
      (candidate) => candidate.model === "EventSponsorRep" && candidate.field === "clerkUserId",
    );
    expect(lead?.policy).toBe("move");
    expect(lead?.inactiveWhen).toBeUndefined();
    expect(rep?.policy).toBe("credential");
    expect(checkRegistryCompleteness(schemaText).filter((problem) => problem.startsWith("Lead."))).toEqual([]);
  });

  it("records a status-valued inactive marker as data, and checks it (#357 r4691063131)", () => {
    const reviewer = ACCOUNT_REFERENCE_REGISTRY.find(
      (candidate) => candidate.model === "CfpReviewer" && candidate.field === "clerkUserId",
    );
    if (!reviewer) throw new Error("CfpReviewer.clerkUserId row missing");
    expect(reviewer.inactiveWhen).toEqual({ field: "status", equals: "REMOVED" });
    const reviewerProblems = (inactiveWhen: NonNullable<AccountReferenceEntry["inactiveWhen"]>) =>
      checkRegistryCompleteness(
        schemaText,
        ACCOUNT_REFERENCE_REGISTRY.map((candidate) => (candidate === reviewer ? { ...reviewer, inactiveWhen } : candidate)),
      ).filter((problem) => problem.startsWith("CfpReviewer.clerkUserId"));
    expect(reviewerProblems(reviewer.inactiveWhen!)).toEqual([]);
    expect(reviewerProblems({ field: "state", equals: "REMOVED" })).toEqual([
      "CfpReviewer.clerkUserId inactiveWhen state is not a field of CfpReviewer",
    ]);
    expect(reviewerProblems({ field: "createdAt", equals: "REMOVED" })).toEqual([
      "CfpReviewer.clerkUserId inactiveWhen createdAt must be a String field to compare with a value (got DateTime)",
    ]);
    expect(reviewerProblems({ field: "status", equals: " " })).toEqual([
      "CfpReviewer.clerkUserId inactiveWhen status needs a non-empty value",
    ]);
  });

  it("rejects credential for a Clerk id that is unique on its own, since that would block every merge", () => {
    // One row per account (like UserProfile.clerkUserId): a credential there
    // makes the planner block every merge (#357 r4686759170). Both spellings
    // of a single-column key fail; the composite key above passes.
    const line = "  clerkUserId    String\n  isSponsorAdmin Boolean      @default(false)\n";
    expect(schemaText).toContain(line);
    const expected = [
      "EventSponsorRep.clerkUserId is part of a unique key but policy is credential; expected unique-collapse",
    ];
    const fieldLevel = schemaText.replace(
      line,
      "  clerkUserId    String       @unique\n  isSponsorAdmin Boolean      @default(false)\n",
    );
    const modelLevel = schemaText.replace(
      "model EventSponsorRep {",
      "model EventSponsorRep {\n  @@unique([clerkUserId])",
    );
    for (const mutated of [fieldLevel, modelLevel]) {
      expect(mutated).not.toBe(schemaText);
      expect(parsePrismaSchema(mutated).problems).toEqual([]);
      expect(
        checkRegistryCompleteness(mutated).filter((problem) => problem.includes("EventSponsorRep")),
      ).toEqual(expected);
    }
  });

  it("locks policies the merge planner will branch on", () => {
    const expected: Array<[string, string, AccountReferencePolicy]> = [
      ["Registration", "clerkUserId", "financial"],
      ["ApiKey", "createdBy", "credential"],
      ["McpOAuthAuthorizationCode", "clerkUserId", "credential"],
      ["EventMember", "userId", "credential"],
      ["EventCheckinAssignment", "userId", "credential"],
      ["EventCheckinAssignment", "createdBy", "immutable"],
      ["EventCheckinAssignment", "revokedBy", "immutable"],
      ["Sponsor", "clerkUserId", "credential"],
      ["PartnerOnboardingInvite", "clerkUserId", "credential"],
      ["EventSponsorRep", "clerkUserId", "credential"],
      ["Lead", "assignedToUserId", "move"],
      // One scan, one answer: both columns name the scanner and move (#357 r4687943493).
      ["Lead", "capturedByUserId", "move"],
      ["BadgeScanDisclosure", "scannerClerkUserId", "move"],
      ["AuditLog", "actorId", "immutable"],
      ["AuditLog", "entityId", "immutable"],
      ["RateLimitBucket", "id", "not-a-clerk-id"],
      ["DomainEvent", "actorId", "immutable"],
      ["UserProfile", "clerkUserId", "unique-collapse"],
      ["UserBadge", "clerkUserId", "unique-collapse"],
      ["SupportCaseViewer", "clerkId", "unique-collapse"],
      ["CfpScore", "reviewerClerkId", "unique-collapse"],
      ["CfpReviewRecusal", "reviewerClerkId", "unique-collapse"],
      ["KarmaLedgerEntry", "oneTimeKey", "unique-collapse"],
      ["SessionSignup", "clerkUserId", "domain-collision"],
      ["EventReview", "clerkUserId", "domain-collision"],
      ["SessionReview", "clerkUserId", "domain-collision"],
      ["SponsorBenefitStatus", "completedBy", "move"],
      ["SponsorInventoryCommitment", "updatedBy", "move"],
      ["RevenueTarget", "updatedBy", "move"],
      ["SpeakerComm", "triggeredBy", "move"],
      ["Broadcast", "createdBy", "move"],
      ["SavedSegment", "createdBy", "move"],
      ["AdAssetSet", "createdBy", "move"],
      ["EmbedConfig", "createdBy", "move"],
      ["MediaRegistration", "reviewedBy", "move"],
      ["MediaPartnerApplication", "reviewedBy", "move"],
      ["PartnerOnboardingInvite", "clerkInvitationId", "not-a-clerk-id"],
      ["PartnerOnboardingInvite", "clerkSignInTokenId", "not-a-clerk-id"],
      ["ScholarshipApplication", "referredBy", "not-a-clerk-id"],
    ];

    for (const [model, fieldName, policy] of expected) {
      expect(entry(model, fieldName)?.policy).toBe(policy);
    }

    expect(entry("KarmaLedgerEntry", "oneTimeKey")?.reason.toLowerCase()).toContain(
      "embed",
    );
    expect(entry("SupportCaseNote", "mentionedClerkIds")?.kind).toBe("array");
    expect(
      entry("KarmaLedgerEntry", "metadata", "visitorClerkId"),
    ).toMatchObject({ kind: "json-path", policy: "domain-collision" });
    expect(
      entry("SupportSavedView", "filtersJson", "assignee"),
    ).toMatchObject({ kind: "json-path", policy: "move" });

    expect(
      JSON_FIELD_CLASSIFICATION["KarmaLedgerEntry.metadata"]?.classification,
    ).toBe("identity-bearing");
    expect(
      JSON_FIELD_CLASSIFICATION["SupportSavedView.filtersJson"]?.classification,
    ).toBe("identity-bearing");
  });
});

// A unique check-in credential must not relax the guard for other credentials.
it("requires collision handling for other unique credentials", () => {
  const mutated = schemaText.replace(/(model EventMember \{[\s\S]*?\n\s+userId\s+String\??)/, "$1 @unique");
  expect(mutated).not.toBe(schemaText);
  expect(checkRegistryCompleteness(mutated)).toContain("EventMember.userId is part of a unique key but policy is credential; expected unique-collapse");
});
