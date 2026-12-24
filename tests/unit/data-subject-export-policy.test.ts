/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readSchemaModels } from "./data-subject-pii-inventory.test";
import { EXPORT_POLICIES, validateExportPolicy } from "@/lib/data-subject-rights/export-fields";
import { PRIMARY_EXPORT_POLICIES, type ExportPolicy } from "@/lib/data-subject-rights/export-fields";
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

const stringVocabularies: Record<string, string[]> = {
  "CommPreference.channel": ["email", "sms", "push"],
  "CommPreference.category": ["transactional", "marketing", "event_updates", "community"],
  "Invitee.status": ["INVITED", "OPENED", "REGISTERED", "SUPPRESSED"],
  "BugReport.status": ["OPEN", "TRIAGED", "CLOSED"],
};

describe("export policy schema and drift guards", () => {
  it("explains organizer authorship for masked session speaker fields", () => {
    for (const model of ["Session", "SessionSpeaker"]) {
      const policy = EXPORT_POLICIES.find(policy => policy.model === model)!;
      for (const treatment of Object.values(policy.fields)) {
        if (typeof treatment === "object" && "authored" in treatment && treatment.authored === "other") {
          expect(treatment.reason).toBe("Organizer-editable session speaker content; Clerk ownership does not prove subject authorship. Only exact subject identifiers are retained.");
        }
      }
    }
  });
  it("declares the purchaser condition for every TicketOrder authored field", () => {
    const policy = EXPORT_POLICIES.find(policy => policy.model === "TicketOrder")!;
    const fields = Object.entries(policy.fields).filter(([, treatment]) =>
      typeof treatment === "object" && "authored" in treatment && treatment.authored !== "other");
    expect(fields.map(([name]) => name).sort()).toEqual([
      "billingAddress", "billingCompany", "billingContactName", "purchaserFirstName", "purchaserLastName", "taxId",
    ]);
    for (const [, treatment] of fields) expect(treatment).toMatchObject({ ownerEmailField: "purchaserEmail" });
  });

  it("requires explicit authorship and a reason on every text, string-list and JSON field", () => {
    for (const policy of EXPORT_POLICIES) for (const [name, treatment] of Object.entries(policy.fields)) {
      const type = typeof treatment === "string" ? treatment : "kind" in treatment ? treatment.kind : "enum";
      if (!["text", "strings", "json", "answer"].includes(type.replace(/\?$/, ""))) continue;
      expect(treatment, `${policy.model}.${name}`).toEqual(expect.objectContaining({
        authored: expect.stringMatching(/^(subject|identity|other)$/), reason: expect.stringMatching(/\S/),
      }));
      if (typeof treatment !== "object" || !("authored" in treatment)) throw new Error("Missing authorship");
      if (policy.shared) expect(treatment.authored).toBe("other");
      const { authored: _authored, ...missing } = treatment;
      expect(() => validateExportPolicy({ ...policy, fields: { ...policy.fields, [name]: missing } } as ExportPolicy)).toThrow();
      expect(() => validateExportPolicy({ ...policy, fields: { ...policy.fields, [name]: { ...treatment, authored: treatment.authored === "subject" ? "other" : "subject" } } })).toThrow();
    }
  });
  it("pins the full reviewed subject-authored field list", () => {
    const fields = EXPORT_POLICIES.flatMap(policy => Object.entries(policy.fields).flatMap(([name, treatment]) =>
      typeof treatment === "object" && "authored" in treatment && treatment.authored === "subject" ? [`${policy.model}.${name}`] : []));
    expect(fields.sort()).toEqual([
      "CeParticipantProfile.jurisdiction", "CeParticipantProfile.profession", "CeParticipantProfile.requestedBodies",
      "CfpSubmission.avNeeds", "CfpSubmission.bio", "CfpSubmission.coPresentersJson", "CfpSubmission.linkedinUrl",
      "CfpSubmission.photoUrl", "CfpSubmission.shirtSize", "CfpSubmission.slidesUrl",
      "CfpSubmission.speakerNotes", "CfpSubmission.talkAbstract", "CfpSubmission.talkTitle",
      "CfpSubmission.trackPreference", "CfpSubmission.travelDetails", "CfpSubmission.videoUrl",
      "CfpSubmission.websiteUrl", "CfpSubmission.xHandle", "CfpSubmission.youtubeUrl",
      "DirectoryProfile.bio", "DirectoryProfile.fieldVisibility", "DirectoryProfile.githubUrl",
      "DirectoryProfile.interests", "DirectoryProfile.linkedinUrl", "DirectoryProfile.photoUrl",
      "DirectoryProfile.websiteUrl", "DirectoryProfile.xHandle", "EventReview.comment",
      "MediaRegistration.coverageIntent", "MediaRegistration.datesAttending", "MediaRegistration.portfolioUrl",
      "RegistrationAnswer.value", "ScholarshipApplication.careerSituation", "ScholarshipApplication.categoryDetail",
      "ScholarshipApplication.employmentStatus", "ScholarshipApplication.homeState", "ScholarshipApplication.linkedinUrl",
      "ScholarshipApplication.referredBy", "ScholarshipApplication.selfIdDisability", "ScholarshipApplication.selfIdGender",
      "ScholarshipApplication.selfIdRaceEthnicity", "ScholarshipApplication.whyAttending", "ScholarshipApplication.xHandle",
      "SessionReview.comment", "TicketOrder.billingAddress", "TicketOrder.billingCompany",
      "TicketOrder.billingContactName", "TicketOrder.taxId", "UserProfile.avatarUrl",
      "UserProfile.bio", "UserProfile.city", "UserProfile.githubUrl",
      "UserProfile.linkedinUrl", "UserProfile.state", "UserProfile.websiteUrl",
      "UserProfile.xHandle", "UserProfile.youtubeUrl", "VolunteerSignup.notes",
    ]);
  });

  it("pins the full reviewed row-owner identity field list and literal reason", () => {
    const fields = EXPORT_POLICIES.flatMap(policy => Object.entries(policy.fields).flatMap(([name, treatment]) =>
      typeof treatment === "object" && "authored" in treatment && treatment.authored === "identity" ? [`${policy.model}.${name}`] : []));
    expect(fields.sort()).toEqual([
      "BroadcastRecipient.name", "CeProgramRole.name", "CfpReviewer.name",
      "CfpSubmission.firstName", "CfpSubmission.jobTitle", "CfpSubmission.lastName",
      "CfpSubmission.organization", "CommunityPartnerOrganizer.name", "CrmContact.companyName", "CrmContact.firstName",
      "CrmContact.jobTitle", "CrmContact.lastName", "CrmContactEnrichment.companyName",
      "CrmContactEnrichment.jobTitle", "EventReview.attendeeName", "GroupOrder.purchaserFirstName",
      "GroupOrder.purchaserLastName", "Invitee.name",
      "MediaRegistration.firstName", "MediaRegistration.lastName", "MediaRegistration.outlet",
      "MediaRegistration.roleTitle", "OrgPartnerContact.name", "Registration.firstName",
      "Registration.jobTitle", "Registration.lastName", "Registration.organization",
      "ScholarshipApplication.firstName", "ScholarshipApplication.lastName", "ScholarshipApplication.organization",
      "SessionReview.attendeeName", "SessionSignup.name", "SessionSpeaker.company",
      "SessionSpeaker.name", "SessionSpeaker.title", "SpeakerApplicant.firstName",
      "SpeakerApplicant.jobTitle", "SpeakerApplicant.lastName", "SpeakerApplicant.organization",
      "SpeakerComm.recipientName", "SponsorCompTicket.assigneeName",
      "SupportChat.visitorName", "TicketOrder.purchaserFirstName", "TicketOrder.purchaserLastName",
      "UserProfile.jobTitle", "UserProfile.workplace", "VirtualRegistration.firstName",
      "VirtualRegistration.lastName", "VirtualRegistration.organization", "VolunteerProfile.name",
      "VolunteerSignup.name",
    ]);
    for (const policy of EXPORT_POLICIES) for (const treatment of Object.values(policy.fields)) {
      if (typeof treatment === "object" && "authored" in treatment && treatment.authored === "identity") {
        expect(treatment.reason).toBe("Declared identity attribute; exported as stored only with email or Clerk ownership (directly or through an authorized parent) and no pre-transfer child restriction. Phone-only and pre-transfer ownership use the strict allowlist; purchaser fields also require purchaser ownership.");
      }
    }
  });

  it.each(EXPORT_POLICIES.map(policy => [policy.model, policy] as const))("validates every %s field type and nullable/enum contract against the schema", (_model, policy) => {
    validateExportPolicy(policy);
    const fields = models.get(policy.model);
    expect(fields, policy.model).toBeDefined();
    for (const [name, treatment] of Object.entries(policy.fields)) {
      const field = fields!.find(item => item.name === name);
      expect(field, `${policy.model}.${name}`).toBeDefined();
      const type = typeof treatment === "string" ? treatment : "kind" in treatment ? treatment.kind : "enum";
      const nullable = type.endsWith("?") || (typeof treatment === "object" && "values" in treatment && Boolean(treatment.nullable));
      expect(nullable, `${policy.model}.${name}`).toBe(field!.optional);
      if (typeof treatment === "object" && "values" in treatment) {
        expect(treatment.unknown).toBe(field!.type === "String" ? "redact" : undefined);
        const declared = field!.type === "String" ? stringVocabularies[`${policy.model}.${name}`] : enums.get(field!.type.replace(/\?$/, ""));
        expect([...treatment.values].sort()).toEqual(declared?.slice().sort());
      } else {
        const kind = type.replace(/\?$/, "");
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
