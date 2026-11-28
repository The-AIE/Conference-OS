/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { COMM_CHANNELS, COMM_CATEGORIES } from "@/lib/comm-preferences";
import { SPONSOR_DATA_SHARING_PURPOSE } from "@/lib/sponsor-consent";
import { RECORDING_PHOTO_RELEASE_PURPOSE } from "@/lib/recording-release-consent";
import { INVITEE_STATUSES } from "@/lib/invite-lists";
import { BUG_REPORT_STATUSES } from "@/lib/bug-reports";
import { COVERAGE_MODELS } from "./coverage-models";

/** Pure policy only: callers must validate row/parent ownership before projection. */
export type FieldKind = "handle" | "text" | "email" | "phone" | "strings" | "json" | "answer"
  | "integer" | "number" | "boolean" | "date";
type AuthoredKind = "text" | "strings" | "json" | "answer";
type ScalarKind = Exclude<FieldKind, AuthoredKind>;
export type FieldTreatment = ScalarKind | `${ScalarKind}?`
  | { readonly kind: AuthoredKind | `${AuthoredKind}?`; readonly authored: "subject" | "identity" | "other"; readonly reason: string }
  | { readonly values: readonly string[]; readonly nullable?: boolean };
export type ExportPolicy = {
  readonly model: string;
  readonly delegate: string;
  readonly exportFields: readonly string[];
  readonly fields: Readonly<Record<string, FieldTreatment>>;
  readonly shared?: boolean;
};

function defineExportPolicy(
  model: string, delegate: string, fields: Record<string, FieldTreatment>,
): ExportPolicy {
  for (const treatment of Object.values(fields)) {
    if (typeof treatment === "object") {
      if ("values" in treatment) Object.freeze(treatment.values);
      Object.freeze(treatment);
    }
  }
  return Object.freeze({ model, delegate, fields: Object.freeze(fields), exportFields: Object.freeze(Object.keys(fields)) });
}

/** Explicit primary allowlists; these do not add a second erasure/discovery policy. */
export const PRIMARY_EXPORT_POLICIES: readonly ExportPolicy[] = Object.freeze([
  defineExportPolicy("Registration", "registration", {
    id: "handle", firstName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, lastName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, email: "email", phone: "phone?",
    organization: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, jobTitle: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, status: { values: ["PENDING", "GROUP_RESERVED", "CONFIRMED", "CANCELLED", "CHECKED_IN", "DISPUTED"] },
    registrationSource: { values: ["NATIVE", "EVENTBRITE", "CSV"] }, smsConsent: "boolean?", smsConsentAt: "date?", checkInAt: "date?", paidAmountCents: "integer?", isScholarship: "boolean", isMediaCredential: "boolean", createdAt: "date",
  }),
  defineExportPolicy("RegistrationAnswer", "registrationAnswer", {
    id: "handle", value: { kind: "answer", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("ScholarshipApplication", "scholarshipApplication", {
    id: "handle", firstName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, lastName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, email: "email", phone: "phone?",
    organization: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, categoryDetail: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, careerSituation: { kind: "text", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    whyAttending: { kind: "text", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, linkedinUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, xHandle: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    referredBy: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, selfIdGender: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, selfIdRaceEthnicity: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    selfIdDisability: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, employmentStatus: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, homeState: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    status: { values: ["PENDING", "APPROVED", "DENIED", "CODE_SENT", "REGISTERED"] }, createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("VirtualRegistration", "virtualRegistration", {
    id: "handle", firstName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, lastName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, email: "email",
    organization: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, joinedAt: "date?", leftAt: "date?", watchTimeSeconds: "integer?", createdAt: "date",
  }),
  defineExportPolicy("TicketOrder", "ticketOrder", {
    id: "handle", purchaserFirstName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, purchaserLastName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, purchaserEmail: "email",
    billingCompany: { kind: "text", authored: "subject", reason: "Billing details entered by the purchaser; exported as stored only to the purchaser, including third-party details. For a billing-contact-only subject this field is other." }, billingContactName: { kind: "text", authored: "subject", reason: "Billing details entered by the purchaser; exported as stored only to the purchaser, including third-party details. For a billing-contact-only subject this field is other." }, billingEmail: "email",
    billingAddress: { kind: "text", authored: "subject", reason: "Billing details entered by the purchaser; exported as stored only to the purchaser, including third-party details. For a billing-contact-only subject this field is other." }, taxId: { kind: "text?", authored: "subject", reason: "Billing details entered by the purchaser; exported as stored only to the purchaser, including third-party details. For a billing-contact-only subject this field is other." }, amountCents: "integer", currency: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." },
    paymentMethod: { values: ["INVOICE", "STRIPE"] }, paymentStatus: { values: ["PENDING", "PAID", "CANCELLED", "EXPIRED"] }, dueAt: "date", paidAt: "date?", createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("GroupSeat", "groupSeat", {
    id: "handle", inviteEmail: "email?", claimedAt: "date?", revokedAt: "date?", createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("CfpSubmission", "cfpSubmission", {
    id: "handle", firstName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, lastName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, email: "email", bio: { kind: "text", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    photoUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, organization: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, jobTitle: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." },
    linkedinUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, xHandle: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, youtubeUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    websiteUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, talkTitle: { kind: "text", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, talkAbstract: { kind: "text", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    trackPreference: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, slidesUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, videoUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    speakerNotes: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, travelNeeds: "boolean", travelDetails: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    avNeeds: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, shirtSize: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    status: { values: ["SUBMITTED", "UNDER_REVIEW", "ACCEPTED", "DECLINED", "WAITLISTED", "WITHDRAWN", "CONFIRMED", "NO_SHOW"] }, createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("SpeakerComm", "speakerComm", {
    id: "handle", recipientEmail: "email", recipientName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." },
    commType: { values: ["CFP_RECEIVED", "CFP_UNDER_REVIEW", "CFP_ACCEPTED", "CFP_DECLINED", "CFP_WAITLISTED", "CONFIRM_ATTENDANCE", "SESSION_DETAILS", "LOGISTICS_REMINDER", "TALK_PREP_CHECKLIST", "SLIDE_SUBMISSION_REMINDER", "FINAL_BRIEFING", "DAY_BEFORE_REMINDER", "MORNING_OF", "POST_EVENT_THANKYOU", "RECORDING_AVAILABLE", "NEXT_CFP_INVITE", "CUSTOM"] },
    subject: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, body: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, status: { values: ["PENDING", "SCHEDULED", "SENT", "DELIVERED", "OPENED", "CLICKED", "BOUNCED", "FAILED"] },
    sentAt: "date?", openedAt: "date?", scheduledFor: "date?", createdAt: "date",
  }),
  defineExportPolicy("VolunteerProfile", "volunteerProfile", {
    id: "handle", email: "email", emailNormalized: "email", name: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, phone: "phone?", interests: { kind: "strings", authored: "other", reason: "Organizer-editable volunteer profile text; only exact subject identifiers are retained." },
    availability: { kind: "text", authored: "other", reason: "Organizer-editable volunteer profile text; only exact subject identifiers are retained." }, skills: { kind: "text", authored: "other", reason: "Organizer-editable volunteer profile text; only exact subject identifiers are retained." }, otherHelp: { kind: "text", authored: "other", reason: "Organizer-editable volunteer profile text; only exact subject identifiers are retained." },
    internalNotes: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, status: { values: ["INTERESTED", "CONTACTED", "APPROVED", "DECLINED", "WITHDRAWN"] }, statusUpdatedAt: "date?", createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("VolunteerBenefitGrant", "volunteerBenefitGrant", {
    id: "handle", labelSnapshot: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, conditionsSnapshot: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, status: { values: ["PENDING", "FULFILLED"] },
    fulfilledAt: "date?", createdAt: "date", updatedAt: "date",
  }),
]);

/** Reviewed scalar types, independent of erasure operations; no default treatment. */
const COVERAGE_FIELDS: Readonly<Record<string, Readonly<Record<string, FieldTreatment>>>> = Object.freeze({
  DirectoryConnection: {
    source: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, createdAt: "date",
  },
  MessageBlock: {
    createdAt: "date",
  },
  Session: {
    speakerName: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, speakerTitle: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, speakerCompany: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." },
    speakerBio: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, speakerPhoto: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, speakerXHandle: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." },
    speakerLinkedin: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." },
  },
  SessionSpeaker: {
    id: "handle", name: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, title: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, company: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." },
    imageUrl: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, linkedinUrl: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, bio: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, displayOrder: "integer",
  },
  UserBadge: {
    id: "handle", awardedAt: "date",
  },
  KarmaLedgerEntry: {
    id: "handle", points: "integer", createdAt: "date",
  },
  McpOAuthAuthorizationCode: {
    id: "handle", expiresAt: "date", usedAt: "date?", createdAt: "date",
  },
  GroupOrder: {
    id: "handle", purchaserFirstName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, purchaserLastName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, purchaserEmail: "email", quantity: "integer",
    unitPriceCents: "integer", amountCents: "integer", currency: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, paymentMethod: { values: ["INVOICE", "STRIPE"] }, paymentStatus: { values: ["PENDING", "PAID", "CANCELLED", "EXPIRED"] },
    status: { values: ["PENDING", "ACTIVE", "CANCELLED", "EXPIRED"] }, claimExpiresAt: "date", paidAt: "date?", createdAt: "date", updatedAt: "date",
  },
  SpeakerApplicant: {
    id: "handle", emailNorm: "email", firstName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, lastName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, organization: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." },
    jobTitle: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, linkedinUrl: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, outreachOptIn: "boolean", disposition: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." },
    notes: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, firstSeenAt: "date", lastSeenAt: "date",
  },
  SupportChat: {
    id: "handle", visitorEmail: "email?", visitorName: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, escalated: "boolean", escalatedAt: "date?", flagged: "boolean", flagReason: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, resolvedAt: "date?",
    topic: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, sentiment: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, createdAt: "date", updatedAt: "date",
  },
  NewsletterSubscriber: {
    id: "handle", email: "email", source: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, createdAt: "date",
  },
  BroadcastRecipient: {
    id: "handle", name: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, email: "email?", phone: "phone?", channel: { values: ["EMAIL", "SMS", "BOTH"] }, status: { values: ["PENDING", "SCHEDULED", "SENT", "DELIVERED", "OPENED", "CLICKED", "BOUNCED", "FAILED"] },
    error: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, createdAt: "date",
  },
  VolunteerSignup: {
    id: "handle", name: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, email: "email", phone: "phone?", notes: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    status: { values: ["SIGNED_UP", "CONFIRMED", "CANCELLED"] }, createdAt: "date", updatedAt: "date",
  },
  SessionSignup: {
    id: "handle", name: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, email: "email", status: { values: ["SIGNED_UP", "WAITLISTED", "CANCELLED"] }, createdAt: "date", updatedAt: "date",
  },
  SponsorCompTicket: {
    id: "handle", claimedByEmail: "email?", status: { values: ["ALLOCATED", "SENT", "CLAIMED", "REVOKED"] }, createdAt: "date", updatedAt: "date",
  },
  CfpReviewer: {
    id: "handle", email: "email", name: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, status: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, inviteSentAt: "date?", createdAt: "date", updatedAt: "date",
  },
  EulaAcceptance: {
    id: "handle", version: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, acceptedByEmail: "email?", ipAddress: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, acceptedAt: "date", createdAt: "date",
  },
  BugReport: {
    id: "handle", title: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, description: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, pageContext: { kind: "json?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." },
    reporterName: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, reporterEmail: "email?", status: { values: BUG_REPORT_STATUSES }, type: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." },
    severity: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, createdAt: "date", updatedAt: "date",
  },
  AttendeeConsent: {
    id: "handle", attendeeEmail: "email", purpose: { values: [SPONSOR_DATA_SHARING_PURPOSE, RECORDING_PHOTO_RELEASE_PURPOSE] }, consentText: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, consentVersion: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." },
    granted: "boolean", scope: { kind: "json?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, sourceIp: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, grantedAt: "date", withdrawnAt: "date?", createdAt: "date", updatedAt: "date",
  },
  CommPreference: {
    id: "handle", email: "email", phone: "phone?", channel: { values: COMM_CHANNELS }, category: { values: COMM_CATEGORIES }, optedIn: "boolean", createdAt: "date", updatedAt: "date",
  },
  Invitee: {
    id: "handle", email: "email", name: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, status: { values: INVITEE_STATUSES }, invitedAt: "date?", openedAt: "date?",
    registeredAt: "date?", suppressed: "boolean", createdAt: "date", updatedAt: "date",
  },
  CrmContact: {
    id: "handle", email: "email", firstName: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, lastName: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, phone: "phone?",
    companyName: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, jobTitle: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, source: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, isProspect: "boolean",
    tags: { kind: "strings", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, roleHints: { kind: "strings", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, createdAt: "date", updatedAt: "date",
  },
  CrmContactEnrichment: {
    id: "handle", companyName: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, jobTitle: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, linkedInUrl: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." },
    companySize: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, industry: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, provider: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." },
    fetchedAt: "date", confidence: "number?", createdAt: "date", updatedAt: "date",
  },
  CrmContactLink: {
    id: "handle", subjectKind: { values: ["REGISTRATION", "SPEAKER", "SPONSOR_CONTACT", "EVENT_SPONSOR", "VENDOR", "VOLUNTEER", "PARTNER"] }, createdAt: "date",
  },
  PushSubscription: {
    id: "handle", email: "email?", userAgent: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, createdAt: "date", updatedAt: "date",
  },
  EventMember: {
    id: "handle", email: "email", role: { values: ["OWNER", "ADMIN", "REVIEWER"] }, status: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, createdAt: "date", updatedAt: "date",
  },
  CeProgramRole: {
    id: "handle", role: { values: ["PROGRAM_ADMIN", "CONTENT_REVIEWER", "EVENT_MONITOR", "PRIVACY_OWNER"] }, email: "email", name: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, createdAt: "date", updatedAt: "date",
  },
  SupportCase: {
    id: "handle", fromEmail: "email", fromName: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, csatScore: "integer?", csatComment: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." },
  },
  SupportCaseParticipant: {
    id: "handle", email: "email", name: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, source: { values: ["TO", "CC", "MANUAL"] }, createdAt: "date",
  },
  MediaRegistration: {
    id: "handle", firstName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, lastName: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, email: "email",
    outlet: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, roleTitle: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, portfolioUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    coverageIntent: { kind: "text", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, datesAttending: { kind: "text", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, status: { values: ["SUBMITTED", "APPROVED", "DENIED"] },
    reviewNotes: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, revokedAt: "date?", createdAt: "date", updatedAt: "date",
  },
  Lead: {
    id: "handle", source: { values: ["BOOTH_SCAN", "VIRTUAL_BOOTH"] }, firstName: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, lastName: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, email: "email?",
    companyName: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, jobTitle: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, capturedAt: "date",
  },
  OrgPartnerContact: {
    id: "handle", name: { kind: "text", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, email: "email", role: { values: ["BILLING", "SIGNATORY", "MARKETING", "ONSITE", "OTHER"] }, isPrimary: "boolean", createdAt: "date", updatedAt: "date",
  },
  PartnerOnboardingInvite: {
    id: "handle", email: "email", status: { values: ["PENDING", "REDEEMED", "EXPIRED", "REVOKED"] }, wizardStep: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, expiresAt: "date", redeemedAt: "date?", revokedAt: "date?", completedAt: "date?", createdAt: "date",
    updatedAt: "date",
  },
  DirectoryProfile: {
    id: "handle", visible: "boolean", fieldVisibility: { kind: "json", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, contactPolicy: { values: ["EVERYONE", "MUTUAL_ONLY", "NOBODY"] }, bio: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    interests: { kind: "strings", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, photoUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, xHandle: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    linkedinUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, websiteUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, githubUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    createdAt: "date", updatedAt: "date",
  },
  DirectoryConnectToken: {
    id: "handle", active: "boolean", createdAt: "date", revokedAt: "date?",
  },
  UserProfile: {
    id: "handle", city: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, state: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, workplace: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." },
    jobTitle: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." }, bio: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, xHandle: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    linkedinUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, githubUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, youtubeUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    websiteUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, avatarUrl: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, createdAt: "date", updatedAt: "date",
  },
  CeParticipantProfile: {
    id: "handle", profession: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, jurisdiction: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." },
    requestedBodies: { kind: "json", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, licenseIdsJson: { kind: "json?", authored: "other", reason: "May contain sealed license identifiers; no field-specific opener is available to this projection." }, createdAt: "date", updatedAt: "date",
  },
  TermsAcceptance: {
    id: "handle", docType: { values: ["TERMS", "PRIVACY", "COOKIE", "CODE_OF_CONDUCT", "ACCESSIBILITY", "REFUNDS"] }, contentSnapshot: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, documentUpdatedAt: "date",
    ip: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, userAgent: { kind: "text?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, acceptedAt: "date",
  },
  SessionReview: {
    id: "handle", rating: "integer", comment: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, attendeeName: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." },
    status: { values: ["PENDING", "APPROVED", "REJECTED"] }, isHighlighted: "boolean", source: { values: ["WEB", "SMS"] }, createdAt: "date",
  },
  EventReview: {
    id: "handle", rating: "integer", npsScore: "integer?", comment: { kind: "text?", authored: "subject", reason: "Subject-authored submission or profile content, entered by the subject or imported on their behalf; exported as stored, including any third-party details." }, attendeeName: { kind: "text?", authored: "identity", reason: "Identity attribute of the row owner, entered by the subject or on their behalf (imports, organizer entry, transfer)." },
    status: { values: ["PENDING", "APPROVED", "REJECTED"] }, isHighlighted: "boolean", source: { values: ["WEB", "SMS"] }, createdAt: "date",
  },
  DomainEvent: {
    id: "handle", name: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, actorType: { values: ["HUMAN", "API_KEY", "AGENT", "SYSTEM"] }, payload: { kind: "json", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, dispatchedAt: "date?", createdAt: "date",
  },
  AuditLog: {
    id: "handle", actorType: { values: ["HUMAN", "API_KEY", "AGENT", "SYSTEM"] }, action: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, entityType: { kind: "text", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." },
    diff: { kind: "json?", authored: "other", reason: "Not a reviewed row-owner identity attribute or exclusively subject-authored text; only exact subject identifiers and declared typed values are retained." }, createdAt: "date",
  },
});

export const EXPORT_POLICIES: readonly ExportPolicy[] = Object.freeze([
  ...PRIMARY_EXPORT_POLICIES,
  ...COVERAGE_MODELS.filter(policy => policy.ownership === "owned").map(policy => {
    const fields = Object.hasOwn(COVERAGE_FIELDS, policy.model) ? COVERAGE_FIELDS[policy.model] : undefined;
    if (!fields) throw new Error("EXPORT_PROJECTION_INVALID");
    const declared = defineExportPolicy(policy.model, policy.delegate, { ...fields });
    return Object.freeze({ ...declared, shared: policy.shared === true, exportFields: Object.freeze([...policy.exportFields]) });
  }),
]);

/** Reject missing/extra fields, changed receivers, and treatments outside the reviewed policy. */
export function validateExportPolicy(policy: ExportPolicy): void {
  const primary = PRIMARY_EXPORT_POLICIES.find(item => item.model === policy.model);
  const coverage = COVERAGE_MODELS.find(item => item.model === policy.model && item.ownership === "owned");
  const expected = primary ?? coverage;
  const fields = primary?.fields ?? COVERAGE_FIELDS[policy.model];
  if (!expected || !fields || expected.delegate !== policy.delegate ||
      Boolean(expected.shared) !== Boolean(policy.shared) ||
      policy.exportFields.length !== expected.exportFields.length ||
      new Set(policy.exportFields).size !== policy.exportFields.length ||
      Object.keys(policy.fields).length !== policy.exportFields.length ||
      Object.keys(fields).length !== policy.exportFields.length ||
      policy.exportFields.some(field => !expected.exportFields.includes(field) ||
        !Object.hasOwn(fields, field) || !Object.hasOwn(policy.fields, field) ||
        JSON.stringify(policy.fields[field]) !== JSON.stringify(fields[field]))) {
    throw new Error("EXPORT_PROJECTION_INVALID");
  }
}
for (const policy of EXPORT_POLICIES) validateExportPolicy(policy);
