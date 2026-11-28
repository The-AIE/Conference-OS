/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { COVERAGE_MODELS } from "./coverage-models";

/** Pure policy only: callers must validate row/parent ownership before projection. */
export type FieldKind = "handle" | "text" | "email" | "phone" | "strings" | "json" | "answer"
  | "integer" | "number" | "boolean" | "date";
type AuthoredKind = "text" | "strings" | "json" | "answer";
type ScalarKind = Exclude<FieldKind, AuthoredKind>;
export type FieldTreatment = ScalarKind | `${ScalarKind}?`
  | { readonly kind: AuthoredKind | `${AuthoredKind}?`; readonly authored: "subject" | "other"; readonly reason: string }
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
    id: "handle", firstName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, lastName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, email: "email", phone: "phone?",
    organization: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, jobTitle: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, status: { values: ["PENDING", "GROUP_RESERVED", "CONFIRMED", "CANCELLED", "CHECKED_IN", "DISPUTED"] },
    registrationSource: { values: ["NATIVE", "EVENTBRITE", "CSV"] }, smsConsent: "boolean?", smsConsentAt: "date?", checkInAt: "date?", paidAmountCents: "integer?", isScholarship: "boolean", isMediaCredential: "boolean", createdAt: "date",
  }),
  defineExportPolicy("RegistrationAnswer", "registrationAnswer", {
    id: "handle", value: { kind: "answer", authored: "subject", reason: "Own submission/profile input." }, createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("ScholarshipApplication", "scholarshipApplication", {
    id: "handle", firstName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, lastName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, email: "email", phone: "phone?",
    organization: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, categoryDetail: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, careerSituation: { kind: "text", authored: "subject", reason: "Own submission/profile input." },
    whyAttending: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, linkedinUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, xHandle: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    referredBy: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, selfIdGender: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, selfIdRaceEthnicity: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    selfIdDisability: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, employmentStatus: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, homeState: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    status: { values: ["PENDING", "APPROVED", "DENIED", "CODE_SENT", "REGISTERED"] }, createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("VirtualRegistration", "virtualRegistration", {
    id: "handle", firstName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, lastName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, email: "email",
    organization: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, joinedAt: "date?", leftAt: "date?", watchTimeSeconds: "integer?", createdAt: "date",
  }),
  defineExportPolicy("TicketOrder", "ticketOrder", {
    id: "handle", purchaserFirstName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, purchaserLastName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, purchaserEmail: "email",
    billingCompany: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, billingContactName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, billingEmail: "email",
    billingAddress: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, taxId: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, amountCents: "integer", currency: { kind: "text", authored: "other", reason: "Authorship not assured." },
    paymentMethod: { values: ["INVOICE", "STRIPE"] }, paymentStatus: { values: ["PENDING", "PAID", "CANCELLED", "EXPIRED"] }, dueAt: "date", paidAt: "date?", createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("GroupSeat", "groupSeat", {
    id: "handle", inviteEmail: "email?", claimedAt: "date?", revokedAt: "date?", createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("CfpSubmission", "cfpSubmission", {
    id: "handle", firstName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, lastName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, email: "email", bio: { kind: "text", authored: "subject", reason: "Own submission/profile input." },
    photoUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, organization: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, jobTitle: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    linkedinUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, xHandle: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, youtubeUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    websiteUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, talkTitle: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, talkAbstract: { kind: "text", authored: "subject", reason: "Own submission/profile input." },
    trackPreference: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, slidesUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, videoUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    speakerNotes: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, travelNeeds: "boolean", travelDetails: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    avNeeds: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, shirtSize: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    status: { values: ["SUBMITTED", "UNDER_REVIEW", "ACCEPTED", "DECLINED", "WAITLISTED", "WITHDRAWN", "CONFIRMED", "NO_SHOW"] }, createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("SpeakerComm", "speakerComm", {
    id: "handle", recipientEmail: "email", recipientName: { kind: "text", authored: "other", reason: "Authorship not assured." },
    commType: { values: ["CFP_RECEIVED", "CFP_UNDER_REVIEW", "CFP_ACCEPTED", "CFP_DECLINED", "CFP_WAITLISTED", "CONFIRM_ATTENDANCE", "SESSION_DETAILS", "LOGISTICS_REMINDER", "TALK_PREP_CHECKLIST", "SLIDE_SUBMISSION_REMINDER", "FINAL_BRIEFING", "DAY_BEFORE_REMINDER", "MORNING_OF", "POST_EVENT_THANKYOU", "RECORDING_AVAILABLE", "NEXT_CFP_INVITE", "CUSTOM"] },
    subject: { kind: "text?", authored: "other", reason: "Authorship not assured." }, body: { kind: "text", authored: "other", reason: "Authorship not assured." }, status: { values: ["PENDING", "SCHEDULED", "SENT", "DELIVERED", "OPENED", "CLICKED", "BOUNCED", "FAILED"] },
    sentAt: "date?", openedAt: "date?", scheduledFor: "date?", createdAt: "date",
  }),
  defineExportPolicy("VolunteerProfile", "volunteerProfile", {
    id: "handle", email: "email", emailNormalized: "email", name: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, phone: "phone?", interests: { kind: "strings", authored: "subject", reason: "Own submission/profile input." },
    availability: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, skills: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, otherHelp: { kind: "text", authored: "subject", reason: "Own submission/profile input." },
    internalNotes: { kind: "text", authored: "other", reason: "Authorship not assured." }, status: { values: ["INTERESTED", "CONTACTED", "APPROVED", "DECLINED", "WITHDRAWN"] }, statusUpdatedAt: "date?", createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("VolunteerBenefitGrant", "volunteerBenefitGrant", {
    id: "handle", labelSnapshot: { kind: "text", authored: "other", reason: "Authorship not assured." }, conditionsSnapshot: { kind: "text", authored: "other", reason: "Authorship not assured." }, status: { values: ["PENDING", "FULFILLED"] },
    fulfilledAt: "date?", createdAt: "date", updatedAt: "date",
  }),
]);

/** Reviewed scalar types, independent of erasure operations; no default treatment. */
const COVERAGE_FIELDS: Readonly<Record<string, Readonly<Record<string, FieldTreatment>>>> = Object.freeze({
  DirectoryConnection: {
    source: { kind: "text", authored: "other", reason: "Authorship not assured." }, createdAt: "date",
  },
  MessageBlock: {
    createdAt: "date",
  },
  Session: {
    speakerName: { kind: "text?", authored: "other", reason: "Authorship not assured." }, speakerTitle: { kind: "text?", authored: "other", reason: "Authorship not assured." }, speakerCompany: { kind: "text?", authored: "other", reason: "Authorship not assured." },
    speakerBio: { kind: "text?", authored: "other", reason: "Authorship not assured." }, speakerPhoto: { kind: "text?", authored: "other", reason: "Authorship not assured." }, speakerXHandle: { kind: "text?", authored: "other", reason: "Authorship not assured." },
    speakerLinkedin: { kind: "text?", authored: "other", reason: "Authorship not assured." },
  },
  SessionSpeaker: {
    id: "handle", name: { kind: "text", authored: "other", reason: "Authorship not assured." }, title: { kind: "text?", authored: "other", reason: "Authorship not assured." }, company: { kind: "text?", authored: "other", reason: "Authorship not assured." },
    imageUrl: { kind: "text?", authored: "other", reason: "Authorship not assured." }, linkedinUrl: { kind: "text?", authored: "other", reason: "Authorship not assured." }, bio: { kind: "text?", authored: "other", reason: "Authorship not assured." }, displayOrder: "integer",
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
    id: "handle", purchaserFirstName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, purchaserLastName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, purchaserEmail: "email", quantity: "integer",
    unitPriceCents: "integer", amountCents: "integer", currency: { kind: "text", authored: "other", reason: "Authorship not assured." }, paymentMethod: { values: ["INVOICE", "STRIPE"] }, paymentStatus: { values: ["PENDING", "PAID", "CANCELLED", "EXPIRED"] },
    status: { values: ["PENDING", "ACTIVE", "CANCELLED", "EXPIRED"] }, claimExpiresAt: "date", paidAt: "date?", createdAt: "date", updatedAt: "date",
  },
  SpeakerApplicant: {
    id: "handle", emailNorm: "email", firstName: { kind: "text", authored: "other", reason: "Authorship not assured." }, lastName: { kind: "text", authored: "other", reason: "Authorship not assured." }, organization: { kind: "text?", authored: "other", reason: "Authorship not assured." },
    jobTitle: { kind: "text?", authored: "other", reason: "Authorship not assured." }, linkedinUrl: { kind: "text?", authored: "other", reason: "Authorship not assured." }, outreachOptIn: "boolean", disposition: { kind: "text?", authored: "other", reason: "Authorship not assured." },
    notes: { kind: "text?", authored: "other", reason: "Authorship not assured." }, firstSeenAt: "date", lastSeenAt: "date",
  },
  SupportChat: {
    id: "handle", visitorEmail: "email?", visitorName: { kind: "text?", authored: "other", reason: "Authorship not assured." }, escalated: "boolean", escalatedAt: "date?", flagged: "boolean", flagReason: { kind: "text?", authored: "other", reason: "Authorship not assured." }, resolvedAt: "date?",
    topic: { kind: "text?", authored: "other", reason: "Authorship not assured." }, sentiment: { kind: "text?", authored: "other", reason: "Authorship not assured." }, createdAt: "date", updatedAt: "date",
  },
  NewsletterSubscriber: {
    id: "handle", email: "email", source: { kind: "text", authored: "other", reason: "Authorship not assured." }, createdAt: "date",
  },
  BroadcastRecipient: {
    id: "handle", name: { kind: "text?", authored: "other", reason: "Authorship not assured." }, email: "email?", phone: "phone?", channel: { values: ["EMAIL", "SMS", "BOTH"] }, status: { values: ["PENDING", "SCHEDULED", "SENT", "DELIVERED", "OPENED", "CLICKED", "BOUNCED", "FAILED"] },
    error: { kind: "text?", authored: "other", reason: "Authorship not assured." }, createdAt: "date",
  },
  VolunteerSignup: {
    id: "handle", name: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, email: "email", phone: "phone?", notes: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    status: { values: ["SIGNED_UP", "CONFIRMED", "CANCELLED"] }, createdAt: "date", updatedAt: "date",
  },
  SessionSignup: {
    id: "handle", name: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, email: "email", status: { values: ["SIGNED_UP", "WAITLISTED", "CANCELLED"] }, createdAt: "date", updatedAt: "date",
  },
  SponsorCompTicket: {
    id: "handle", claimedByEmail: "email?", status: { values: ["ALLOCATED", "SENT", "CLAIMED", "REVOKED"] }, createdAt: "date", updatedAt: "date",
  },
  CfpReviewer: {
    id: "handle", email: "email", name: { kind: "text?", authored: "other", reason: "Authorship not assured." }, status: { kind: "text", authored: "other", reason: "Authorship not assured." }, inviteSentAt: "date?", createdAt: "date", updatedAt: "date",
  },
  EulaAcceptance: {
    id: "handle", version: { kind: "text", authored: "other", reason: "Authorship not assured." }, acceptedByEmail: "email?", ipAddress: { kind: "text?", authored: "other", reason: "Authorship not assured." }, acceptedAt: "date", createdAt: "date",
  },
  BugReport: {
    id: "handle", title: { kind: "text", authored: "other", reason: "Authorship not assured." }, description: { kind: "text", authored: "other", reason: "Authorship not assured." }, pageContext: { kind: "json?", authored: "other", reason: "Authorship not assured." },
    reporterName: { kind: "text?", authored: "other", reason: "Authorship not assured." }, reporterEmail: "email?", status: { kind: "text", authored: "other", reason: "Authorship not assured." }, type: { kind: "text", authored: "other", reason: "Authorship not assured." },
    severity: { kind: "text?", authored: "other", reason: "Authorship not assured." }, createdAt: "date", updatedAt: "date",
  },
  AttendeeConsent: {
    id: "handle", attendeeEmail: "email", purpose: { kind: "text", authored: "other", reason: "Authorship not assured." }, consentText: { kind: "text", authored: "other", reason: "Authorship not assured." }, consentVersion: { kind: "text?", authored: "other", reason: "Authorship not assured." },
    granted: "boolean", scope: { kind: "json?", authored: "other", reason: "Authorship not assured." }, sourceIp: { kind: "text?", authored: "other", reason: "Authorship not assured." }, grantedAt: "date", withdrawnAt: "date?", createdAt: "date", updatedAt: "date",
  },
  CommPreference: {
    id: "handle", email: "email", phone: "phone?", channel: { kind: "text", authored: "other", reason: "Authorship not assured." }, category: { kind: "text", authored: "other", reason: "Authorship not assured." }, optedIn: "boolean", createdAt: "date", updatedAt: "date",
  },
  Invitee: {
    id: "handle", email: "email", name: { kind: "text?", authored: "other", reason: "Authorship not assured." }, status: { kind: "text", authored: "other", reason: "Authorship not assured." }, invitedAt: "date?", openedAt: "date?",
    registeredAt: "date?", suppressed: "boolean", createdAt: "date", updatedAt: "date",
  },
  CrmContact: {
    id: "handle", email: "email", firstName: { kind: "text?", authored: "other", reason: "Authorship not assured." }, lastName: { kind: "text?", authored: "other", reason: "Authorship not assured." }, phone: "phone?",
    companyName: { kind: "text?", authored: "other", reason: "Authorship not assured." }, jobTitle: { kind: "text?", authored: "other", reason: "Authorship not assured." }, source: { kind: "text?", authored: "other", reason: "Authorship not assured." }, isProspect: "boolean",
    tags: { kind: "strings", authored: "other", reason: "Authorship not assured." }, roleHints: { kind: "strings", authored: "other", reason: "Authorship not assured." }, createdAt: "date", updatedAt: "date",
  },
  CrmContactEnrichment: {
    id: "handle", companyName: { kind: "text?", authored: "other", reason: "Authorship not assured." }, jobTitle: { kind: "text?", authored: "other", reason: "Authorship not assured." }, linkedInUrl: { kind: "text?", authored: "other", reason: "Authorship not assured." },
    companySize: { kind: "text?", authored: "other", reason: "Authorship not assured." }, industry: { kind: "text?", authored: "other", reason: "Authorship not assured." }, provider: { kind: "text?", authored: "other", reason: "Authorship not assured." },
    fetchedAt: "date", confidence: "number?", createdAt: "date", updatedAt: "date",
  },
  CrmContactLink: {
    id: "handle", subjectKind: { values: ["REGISTRATION", "SPEAKER", "SPONSOR_CONTACT", "EVENT_SPONSOR", "VENDOR", "VOLUNTEER", "PARTNER"] }, createdAt: "date",
  },
  PushSubscription: {
    id: "handle", email: "email?", userAgent: { kind: "text?", authored: "other", reason: "Authorship not assured." }, createdAt: "date", updatedAt: "date",
  },
  EventMember: {
    id: "handle", email: "email", role: { values: ["OWNER", "ADMIN", "REVIEWER"] }, status: { kind: "text", authored: "other", reason: "Authorship not assured." }, createdAt: "date", updatedAt: "date",
  },
  CeProgramRole: {
    id: "handle", role: { values: ["PROGRAM_ADMIN", "CONTENT_REVIEWER", "EVENT_MONITOR", "PRIVACY_OWNER"] }, email: "email", name: { kind: "text?", authored: "other", reason: "Authorship not assured." }, createdAt: "date", updatedAt: "date",
  },
  SupportCase: {
    id: "handle", fromEmail: "email", fromName: { kind: "text?", authored: "other", reason: "Authorship not assured." }, csatScore: "integer?", csatComment: { kind: "text?", authored: "other", reason: "Authorship not assured." },
  },
  SupportCaseParticipant: {
    id: "handle", email: "email", name: { kind: "text?", authored: "other", reason: "Authorship not assured." }, source: { values: ["TO", "CC", "MANUAL"] }, createdAt: "date",
  },
  MediaRegistration: {
    id: "handle", firstName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, lastName: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, email: "email",
    outlet: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, roleTitle: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, portfolioUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    coverageIntent: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, datesAttending: { kind: "text", authored: "subject", reason: "Own submission/profile input." }, status: { values: ["SUBMITTED", "APPROVED", "DENIED"] },
    reviewNotes: { kind: "text?", authored: "other", reason: "Authorship not assured." }, revokedAt: "date?", createdAt: "date", updatedAt: "date",
  },
  Lead: {
    id: "handle", source: { values: ["BOOTH_SCAN", "VIRTUAL_BOOTH"] }, firstName: { kind: "text?", authored: "other", reason: "Authorship not assured." }, lastName: { kind: "text?", authored: "other", reason: "Authorship not assured." }, email: "email?",
    companyName: { kind: "text?", authored: "other", reason: "Authorship not assured." }, jobTitle: { kind: "text?", authored: "other", reason: "Authorship not assured." }, capturedAt: "date",
  },
  OrgPartnerContact: {
    id: "handle", name: { kind: "text", authored: "other", reason: "Authorship not assured." }, email: "email", role: { values: ["BILLING", "SIGNATORY", "MARKETING", "ONSITE", "OTHER"] }, isPrimary: "boolean", createdAt: "date", updatedAt: "date",
  },
  PartnerOnboardingInvite: {
    id: "handle", email: "email", status: { values: ["PENDING", "REDEEMED", "EXPIRED", "REVOKED"] }, wizardStep: { kind: "text", authored: "other", reason: "Authorship not assured." }, expiresAt: "date", redeemedAt: "date?", revokedAt: "date?", completedAt: "date?", createdAt: "date",
    updatedAt: "date",
  },
  DirectoryProfile: {
    id: "handle", visible: "boolean", fieldVisibility: { kind: "json", authored: "subject", reason: "Own submission/profile input." }, contactPolicy: { values: ["EVERYONE", "MUTUAL_ONLY", "NOBODY"] }, bio: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    interests: { kind: "strings", authored: "subject", reason: "Own submission/profile input." }, photoUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, xHandle: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    linkedinUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, websiteUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, githubUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    createdAt: "date", updatedAt: "date",
  },
  DirectoryConnectToken: {
    id: "handle", active: "boolean", createdAt: "date", revokedAt: "date?",
  },
  UserProfile: {
    id: "handle", city: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, state: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, workplace: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    jobTitle: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, bio: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, xHandle: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    linkedinUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, githubUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, youtubeUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    websiteUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, avatarUrl: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, createdAt: "date", updatedAt: "date",
  },
  CeParticipantProfile: {
    id: "handle", profession: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, jurisdiction: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    requestedBodies: { kind: "json", authored: "subject", reason: "Own submission/profile input." }, licenseIdsJson: { kind: "json?", authored: "subject", reason: "Own submission/profile input." }, createdAt: "date", updatedAt: "date",
  },
  TermsAcceptance: {
    id: "handle", docType: { values: ["TERMS", "PRIVACY", "COOKIE", "CODE_OF_CONDUCT", "ACCESSIBILITY", "REFUNDS"] }, contentSnapshot: { kind: "text", authored: "other", reason: "Authorship not assured." }, documentUpdatedAt: "date",
    ip: { kind: "text?", authored: "other", reason: "Authorship not assured." }, userAgent: { kind: "text?", authored: "other", reason: "Authorship not assured." }, acceptedAt: "date",
  },
  SessionReview: {
    id: "handle", rating: "integer", comment: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, attendeeName: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    status: { values: ["PENDING", "APPROVED", "REJECTED"] }, isHighlighted: "boolean", source: { values: ["WEB", "SMS"] }, createdAt: "date",
  },
  EventReview: {
    id: "handle", rating: "integer", npsScore: "integer?", comment: { kind: "text?", authored: "subject", reason: "Own submission/profile input." }, attendeeName: { kind: "text?", authored: "subject", reason: "Own submission/profile input." },
    status: { values: ["PENDING", "APPROVED", "REJECTED"] }, isHighlighted: "boolean", source: { values: ["WEB", "SMS"] }, createdAt: "date",
  },
  DomainEvent: {
    id: "handle", name: { kind: "text", authored: "other", reason: "Authorship not assured." }, actorType: { values: ["HUMAN", "API_KEY", "AGENT", "SYSTEM"] }, payload: { kind: "json", authored: "other", reason: "Authorship not assured." }, dispatchedAt: "date?", createdAt: "date",
  },
  AuditLog: {
    id: "handle", actorType: { values: ["HUMAN", "API_KEY", "AGENT", "SYSTEM"] }, action: { kind: "text", authored: "other", reason: "Authorship not assured." }, entityType: { kind: "text", authored: "other", reason: "Authorship not assured." },
    diff: { kind: "json?", authored: "other", reason: "Authorship not assured." }, createdAt: "date",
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
