/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { CoverageModel, RedactOp } from "./inventory";

export type PrimaryOperation = RedactOp
  | { readonly op: "literal"; readonly value: string; readonly preserveEmpty?: boolean; readonly input?: "json" }
  | { readonly op: "pairedAlias"; readonly fields: readonly string[] };

export type PrimaryModel = Omit<CoverageModel, "redact"> & {
  redact: Readonly<Record<string, PrimaryOperation>>;
  /** Each partition requires its own current mailbox; no parent or other side grants it. */
  mailboxPartitions?: ReadonlyArray<{ email: string; fields: readonly string[] }>;
};

const name = { firstName: "name", lastName: "name" } as const;
const redacted = { op: "literal", value: "[redacted]" } as const;
const blank = { op: "literal", value: "" } as const;
const pairedAlias = { op: "pairedAlias", fields: ["email", "emailNormalized"] } as const;

/** Shared primary-field policies for catalog erasure, verification and export. */
export const PRIMARY_MODELS: readonly PrimaryModel[] = [
  {
    delegate: "registration", model: "Registration", ownership: "owned", exportFields: [],
    email: ["email"], phone: ["phone"], id: [["clerkUserId", "clerk"]],
    // Verified account ownership also covers an alternate mailbox.
    redact: { ...name, email: "aliasAny", phone: "null", emailVerifyTokenHash: "null", emailVerifyExpiresAt: "null",
      phoneVerifyCodeHash: "null", phoneVerifyExpiresAt: "null", transferTokenHash: "null", transferTokenExpiresAt: "null" },
  },
  {
    delegate: "registrationAnswer", model: "RegistrationAnswer", ownership: "owned", exportFields: [],
    id: [["registrationId", "registration"]], ownedVia: ["registrationId"],
    ownershipJustification: "The current parent registration must belong to the subject before planning an answer write.",
    redact: { value: { ...redacted, input: "json" } },
  },
  {
    delegate: "scholarshipApplication", model: "ScholarshipApplication", ownership: "owned", exportFields: [],
    email: ["email"], phone: ["phone"], id: [["registrationId", "registration"]], ownedVia: ["registrationId"],
    ownershipJustification: "The application email must match its owned registration's pre-erasure email.",
    redact: { ...name, email: "aliasAny", phone: "null", organization: "null", linkedinUrl: "null", xHandle: "null",
      referredBy: "null", categoryDetail: "null", careerSituation: "text", whyAttending: "text" },
  },
  {
    delegate: "virtualRegistration", model: "VirtualRegistration", ownership: "owned", exportFields: [], email: ["email"],
    redact: { ...name, email: "aliasRow", organization: "null" },
    id: [["registrationId", "registration"]], ownedVia: ["registrationId"],
    ownershipJustification: "The virtual attendee email must match its owned registration's pre-erasure email.",
  },
  {
    delegate: "ticketOrder", model: "TicketOrder", ownership: "owned", exportFields: [], email: ["purchaserEmail", "billingEmail"],
    redact: { purchaserFirstName: "name", purchaserLastName: "name", purchaserEmail: "alias",
      billingCompany: { op: "literal", value: "Redacted", preserveEmpty: true }, billingContactName: "name",
      billingEmail: "alias", billingAddress: redacted, taxId: "null" },
    mailboxPartitions: [
      { email: "purchaserEmail", fields: ["purchaserFirstName", "purchaserLastName", "purchaserEmail"] },
      { email: "billingEmail", fields: ["billingCompany", "billingContactName", "billingEmail", "billingAddress", "taxId"] },
    ],
  },
  {
    delegate: "groupSeat", model: "GroupSeat", ownership: "owned", exportFields: [], email: ["inviteEmail"],
    redact: { inviteEmail: "alias" }, mailboxPartitions: [{ email: "inviteEmail", fields: ["inviteEmail"] }],
  },
  {
    delegate: "cfpSubmission", model: "CfpSubmission", ownership: "owned", exportFields: [],
    email: ["email"], id: [["clerkUserId", "clerk"]],
    redact: { ...name, email: "aliasAny", bio: "text", photoUrl: "null", organization: "null", jobTitle: "null",
      linkedinUrl: "null", xHandle: "null", youtubeUrl: "null", websiteUrl: "null", speakerNotes: "null", coPresentersJson: "null",
      travelDetails: "null", avNeeds: "null", shirtSize: "null" },
  },
  {
    delegate: "speakerComm", model: "SpeakerComm", ownership: "owned", exportFields: [], email: ["recipientEmail"],
    redact: { recipientName: "name", recipientEmail: "aliasAny", body: "text", subject: "text" },
    id: [["cfpSubmissionId", "cfp"]], ownedVia: ["cfpSubmissionId"],
    ownershipJustification: "The communication recipient email must match its owned CFP submission's pre-erasure email.",
  },
  {
    delegate: "volunteerProfile", model: "VolunteerProfile", ownership: "owned", exportFields: [],
    email: ["email", "emailNormalized"], phone: ["phone"],
    redact: { name: "name", email: pairedAlias, emailNormalized: pairedAlias, phone: "null", interests: "empty",
      availability: blank, skills: blank, otherHelp: blank, internalNotes: blank,
      status: { op: "literal", value: "WITHDRAWN" }, statusUpdatedAt: "null", statusUpdatedById: "null" },
  },
  {
    delegate: "volunteerBenefitGrant", model: "VolunteerBenefitGrant", ownership: "owned", exportFields: [],
    id: [["profileId", "volunteer"]], ownedVia: ["profileId"],
    ownershipJustification: "The current parent volunteer profile must belong to the subject before planning a grant write.",
    redact: { labelSnapshot: redacted, conditionsSnapshot: redacted },
  },
];
