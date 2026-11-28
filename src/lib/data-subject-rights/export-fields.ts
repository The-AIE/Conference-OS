/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { COVERAGE_MODELS } from "./coverage-models";
import { PRIMARY_EXPORT_POLICIES, defineExportPolicy, type ExportPolicy, type FieldTreatment } from "./primary-export";

/** Reviewed scalar types, independent of erasure operations; no default treatment. */
const COVERAGE_FIELDS: Readonly<Record<string, Readonly<Record<string, FieldTreatment>>>> = Object.freeze({
  DirectoryConnection: {
    source: "text", createdAt: "date",
  },
  MessageBlock: {
    createdAt: "date",
  },
  Session: {
    speakerName: "text?", speakerTitle: "text?", speakerCompany: "text?", speakerBio: "text?", speakerPhoto: "text?",
    speakerXHandle: "text?", speakerLinkedin: "text?",
  },
  SessionSpeaker: {
    id: "handle", name: "text", title: "text?", company: "text?", imageUrl: "text?", linkedinUrl: "text?", bio: "text?",
    displayOrder: "integer",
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
    id: "handle", purchaserFirstName: "text", purchaserLastName: "text", purchaserEmail: "email", quantity: "integer",
    unitPriceCents: "integer", amountCents: "integer", currency: "text",
    paymentMethod: { values: ["INVOICE", "STRIPE"] },
    paymentStatus: { values: ["PENDING", "PAID", "CANCELLED", "EXPIRED"] },
    status: { values: ["PENDING", "ACTIVE", "CANCELLED", "EXPIRED"] }, claimExpiresAt: "date", paidAt: "date?",
    createdAt: "date", updatedAt: "date",
  },
  SpeakerApplicant: {
    id: "handle", emailNorm: "email", firstName: "text", lastName: "text", organization: "text?", jobTitle: "text?",
    linkedinUrl: "text?", outreachOptIn: "boolean", disposition: "text?", notes: "text?", firstSeenAt: "date",
    lastSeenAt: "date",
  },
  SupportChat: {
    id: "handle", visitorEmail: "email?", visitorName: "text?", escalated: "boolean", escalatedAt: "date?",
    flagged: "boolean", flagReason: "text?", resolvedAt: "date?", topic: "text?", sentiment: "text?", createdAt: "date",
    updatedAt: "date",
  },
  NewsletterSubscriber: {
    id: "handle", email: "email", source: "text", createdAt: "date",
  },
  BroadcastRecipient: {
    id: "handle", name: "text?", email: "email?", phone: "phone?", channel: { values: ["EMAIL", "SMS", "BOTH"] },
    status: { values: ["PENDING", "SCHEDULED", "SENT", "DELIVERED", "OPENED", "CLICKED", "BOUNCED", "FAILED"] },
    error: "text?", createdAt: "date",
  },
  VolunteerSignup: {
    id: "handle", name: "text", email: "email", phone: "phone?", notes: "text?",
    status: { values: ["SIGNED_UP", "CONFIRMED", "CANCELLED"] }, createdAt: "date", updatedAt: "date",
  },
  SessionSignup: {
    id: "handle", name: "text", email: "email", status: { values: ["SIGNED_UP", "WAITLISTED", "CANCELLED"] },
    createdAt: "date", updatedAt: "date",
  },
  SponsorCompTicket: {
    id: "handle", claimedByEmail: "email?", status: { values: ["ALLOCATED", "SENT", "CLAIMED", "REVOKED"] },
    createdAt: "date", updatedAt: "date",
  },
  CfpReviewer: {
    id: "handle", email: "email", name: "text?", status: "text", inviteSentAt: "date?", createdAt: "date",
    updatedAt: "date",
  },
  EulaAcceptance: {
    id: "handle", version: "text", acceptedByEmail: "email?", ipAddress: "text?", acceptedAt: "date", createdAt: "date",
  },
  BugReport: {
    id: "handle", title: "text", description: "text", pageContext: "json?", reporterName: "text?",
    reporterEmail: "email?", status: "text", type: "text", severity: "text?", createdAt: "date", updatedAt: "date",
  },
  AttendeeConsent: {
    id: "handle", attendeeEmail: "email", purpose: "text", consentText: "text", consentVersion: "text?",
    granted: "boolean", scope: "json?", sourceIp: "text?", grantedAt: "date", withdrawnAt: "date?", createdAt: "date",
    updatedAt: "date",
  },
  CommPreference: {
    id: "handle", email: "email", phone: "phone?", channel: "text", category: "text", optedIn: "boolean",
    createdAt: "date", updatedAt: "date",
  },
  Invitee: {
    id: "handle", email: "email", name: "text?", status: "text", invitedAt: "date?", openedAt: "date?",
    registeredAt: "date?", suppressed: "boolean", createdAt: "date", updatedAt: "date",
  },
  CrmContact: {
    id: "handle", email: "email", firstName: "text?", lastName: "text?", phone: "phone?", companyName: "text?",
    jobTitle: "text?", source: "text?", isProspect: "boolean", tags: "strings", roleHints: "strings", createdAt: "date",
    updatedAt: "date",
  },
  CrmContactEnrichment: {
    id: "handle", companyName: "text?", jobTitle: "text?", linkedInUrl: "text?", companySize: "text?",
    industry: "text?", provider: "text?", fetchedAt: "date", confidence: "number?", createdAt: "date",
    updatedAt: "date",
  },
  CrmContactLink: {
    id: "handle",
    subjectKind: { values: ["REGISTRATION", "SPEAKER", "SPONSOR_CONTACT", "EVENT_SPONSOR", "VENDOR", "VOLUNTEER", "PARTNER"] },
    createdAt: "date",
  },
  PushSubscription: {
    id: "handle", email: "email?", userAgent: "text?", createdAt: "date", updatedAt: "date",
  },
  EventMember: {
    id: "handle", email: "email", role: { values: ["OWNER", "ADMIN", "REVIEWER"] }, status: "text", createdAt: "date",
    updatedAt: "date",
  },
  CeProgramRole: {
    id: "handle", role: { values: ["PROGRAM_ADMIN", "CONTENT_REVIEWER", "EVENT_MONITOR", "PRIVACY_OWNER"] },
    email: "email", name: "text?", createdAt: "date", updatedAt: "date",
  },
  SupportCase: {
    id: "handle", fromEmail: "email", fromName: "text?", csatScore: "integer?", csatComment: "text?",
  },
  SupportCaseParticipant: {
    id: "handle", email: "email", name: "text?", source: { values: ["TO", "CC", "MANUAL"] }, createdAt: "date",
  },
  MediaRegistration: {
    id: "handle", firstName: "text", lastName: "text", email: "email", outlet: "text", roleTitle: "text",
    portfolioUrl: "text?", coverageIntent: "text", datesAttending: "text",
    status: { values: ["SUBMITTED", "APPROVED", "DENIED"] }, reviewNotes: "text?", revokedAt: "date?",
    createdAt: "date", updatedAt: "date",
  },
  Lead: {
    id: "handle", source: { values: ["BOOTH_SCAN", "VIRTUAL_BOOTH"] }, firstName: "text?", lastName: "text?",
    email: "email?", companyName: "text?", jobTitle: "text?", capturedAt: "date",
  },
  OrgPartnerContact: {
    id: "handle", name: "text", email: "email",
    role: { values: ["BILLING", "SIGNATORY", "MARKETING", "ONSITE", "OTHER"] }, isPrimary: "boolean", createdAt: "date",
    updatedAt: "date",
  },
  PartnerOnboardingInvite: {
    id: "handle", email: "email", status: { values: ["PENDING", "REDEEMED", "EXPIRED", "REVOKED"] }, wizardStep: "text",
    expiresAt: "date", redeemedAt: "date?", revokedAt: "date?", completedAt: "date?", createdAt: "date",
    updatedAt: "date",
  },
  DirectoryProfile: {
    id: "handle", visible: "boolean", fieldVisibility: "json",
    contactPolicy: { values: ["EVERYONE", "MUTUAL_ONLY", "NOBODY"] }, bio: "text?", interests: "strings",
    photoUrl: "text?", xHandle: "text?", linkedinUrl: "text?", websiteUrl: "text?", githubUrl: "text?",
    createdAt: "date", updatedAt: "date",
  },
  DirectoryConnectToken: {
    id: "handle", active: "boolean", createdAt: "date", revokedAt: "date?",
  },
  UserProfile: {
    id: "handle", city: "text?", state: "text?", workplace: "text?", jobTitle: "text?", bio: "text?", xHandle: "text?",
    linkedinUrl: "text?", githubUrl: "text?", youtubeUrl: "text?", websiteUrl: "text?", avatarUrl: "text?",
    createdAt: "date", updatedAt: "date",
  },
  CeParticipantProfile: {
    id: "handle", profession: "text?", jurisdiction: "text?", requestedBodies: "json", licenseIdsJson: "json?",
    createdAt: "date", updatedAt: "date",
  },
  TermsAcceptance: {
    id: "handle", docType: { values: ["TERMS", "PRIVACY", "COOKIE", "CODE_OF_CONDUCT", "ACCESSIBILITY", "REFUNDS"] },
    contentSnapshot: "text", documentUpdatedAt: "date", ip: "text?", userAgent: "text?", acceptedAt: "date",
  },
  SessionReview: {
    id: "handle", rating: "integer", comment: "text?", attendeeName: "text?",
    status: { values: ["PENDING", "APPROVED", "REJECTED"] }, isHighlighted: "boolean",
    source: { values: ["WEB", "SMS"] }, createdAt: "date",
  },
  EventReview: {
    id: "handle", rating: "integer", npsScore: "integer?", comment: "text?", attendeeName: "text?",
    status: { values: ["PENDING", "APPROVED", "REJECTED"] }, isHighlighted: "boolean",
    source: { values: ["WEB", "SMS"] }, createdAt: "date",
  },
  DomainEvent: {
    id: "handle", name: "text", actorType: { values: ["HUMAN", "API_KEY", "AGENT", "SYSTEM"] }, payload: "json",
    dispatchedAt: "date?", createdAt: "date",
  },
  AuditLog: {
    id: "handle", actorType: { values: ["HUMAN", "API_KEY", "AGENT", "SYSTEM"] }, action: "text", entityType: "text",
    diff: "json?", createdAt: "date",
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
