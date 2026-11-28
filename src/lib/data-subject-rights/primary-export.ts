/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Pure policy only: callers must validate row/parent ownership before projection. */
export type FieldKind = "handle" | "text" | "email" | "phone" | "strings" | "json" | "answer"
  | "integer" | "number" | "boolean" | "date";
export type FieldTreatment = FieldKind | `${FieldKind}?` | { readonly values: readonly string[]; readonly nullable?: boolean };
export type ExportPolicy = {
  readonly model: string;
  readonly delegate: string;
  readonly exportFields: readonly string[];
  readonly fields: Readonly<Record<string, FieldTreatment>>;
  readonly shared?: boolean;
};

export function defineExportPolicy(
  model: string, delegate: string, fields: Record<string, FieldTreatment>,
): ExportPolicy {
  for (const treatment of Object.values(fields)) {
    if (typeof treatment === "object") {
      Object.freeze(treatment.values);
      Object.freeze(treatment);
    }
  }
  return Object.freeze({ model, delegate, fields: Object.freeze(fields), exportFields: Object.freeze(Object.keys(fields)) });
}

/** Explicit primary allowlists; these do not add a second erasure/discovery policy. */
export const PRIMARY_EXPORT_POLICIES: readonly ExportPolicy[] = Object.freeze([
  defineExportPolicy("Registration", "registration", {
    id: "handle", firstName: "text", lastName: "text", email: "email", phone: "phone?", organization: "text?",
    jobTitle: "text?",
    status: { values: ["PENDING", "GROUP_RESERVED", "CONFIRMED", "CANCELLED", "CHECKED_IN", "DISPUTED"] },
    registrationSource: { values: ["NATIVE", "EVENTBRITE", "CSV"] }, smsConsent: "boolean?", smsConsentAt: "date?",
    checkInAt: "date?", paidAmountCents: "integer?", isScholarship: "boolean", isMediaCredential: "boolean",
    createdAt: "date",
  }),
  defineExportPolicy("RegistrationAnswer", "registrationAnswer", {
    id: "handle", value: "answer", createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("ScholarshipApplication", "scholarshipApplication", {
    id: "handle", firstName: "text", lastName: "text", email: "email", phone: "phone?", organization: "text?",
    categoryDetail: "text?", careerSituation: "text", whyAttending: "text", linkedinUrl: "text?", xHandle: "text?",
    referredBy: "text?", selfIdGender: "text?", selfIdRaceEthnicity: "text?", selfIdDisability: "text?",
    employmentStatus: "text?", homeState: "text?",
    status: { values: ["PENDING", "APPROVED", "DENIED", "CODE_SENT", "REGISTERED"] }, createdAt: "date",
    updatedAt: "date",
  }),
  defineExportPolicy("VirtualRegistration", "virtualRegistration", {
    id: "handle", firstName: "text", lastName: "text", email: "email", organization: "text?", joinedAt: "date?",
    leftAt: "date?", watchTimeSeconds: "integer?", createdAt: "date",
  }),
  defineExportPolicy("TicketOrder", "ticketOrder", {
    id: "handle", purchaserFirstName: "text", purchaserLastName: "text", purchaserEmail: "email",
    billingCompany: "text", billingContactName: "text", billingEmail: "email", billingAddress: "text", taxId: "text?",
    amountCents: "integer", currency: "text", paymentMethod: { values: ["INVOICE", "STRIPE"] },
    paymentStatus: { values: ["PENDING", "PAID", "CANCELLED", "EXPIRED"] }, dueAt: "date", paidAt: "date?",
    createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("GroupSeat", "groupSeat", {
    id: "handle", inviteEmail: "email?", claimedAt: "date?", revokedAt: "date?", createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("CfpSubmission", "cfpSubmission", {
    id: "handle", firstName: "text", lastName: "text", email: "email", bio: "text", photoUrl: "text?",
    organization: "text?", jobTitle: "text?", linkedinUrl: "text?", xHandle: "text?", youtubeUrl: "text?",
    websiteUrl: "text?", talkTitle: "text", talkAbstract: "text", trackPreference: "text?", slidesUrl: "text?",
    videoUrl: "text?", speakerNotes: "text?", travelNeeds: "boolean", travelDetails: "text?", avNeeds: "text?",
    shirtSize: "text?",
    status: { values: ["SUBMITTED", "UNDER_REVIEW", "ACCEPTED", "DECLINED", "WAITLISTED", "WITHDRAWN", "CONFIRMED", "NO_SHOW"] },
    createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("SpeakerComm", "speakerComm", {
    id: "handle", recipientEmail: "email", recipientName: "text",
    commType: { values: ["CFP_RECEIVED", "CFP_UNDER_REVIEW", "CFP_ACCEPTED", "CFP_DECLINED", "CFP_WAITLISTED", "CONFIRM_ATTENDANCE", "SESSION_DETAILS", "LOGISTICS_REMINDER", "TALK_PREP_CHECKLIST", "SLIDE_SUBMISSION_REMINDER", "FINAL_BRIEFING", "DAY_BEFORE_REMINDER", "MORNING_OF", "POST_EVENT_THANKYOU", "RECORDING_AVAILABLE", "NEXT_CFP_INVITE", "CUSTOM"] },
    subject: "text?", body: "text",
    status: { values: ["PENDING", "SCHEDULED", "SENT", "DELIVERED", "OPENED", "CLICKED", "BOUNCED", "FAILED"] },
    sentAt: "date?", openedAt: "date?", scheduledFor: "date?", createdAt: "date",
  }),
  defineExportPolicy("VolunteerProfile", "volunteerProfile", {
    id: "handle", email: "email", emailNormalized: "email", name: "text", phone: "phone?", interests: "strings",
    availability: "text", skills: "text", otherHelp: "text", internalNotes: "text",
    status: { values: ["INTERESTED", "CONTACTED", "APPROVED", "DECLINED", "WITHDRAWN"] }, statusUpdatedAt: "date?",
    createdAt: "date", updatedAt: "date",
  }),
  defineExportPolicy("VolunteerBenefitGrant", "volunteerBenefitGrant", {
    id: "handle", labelSnapshot: "text", conditionsSnapshot: "text", status: { values: ["PENDING", "FULFILLED"] },
    fulfilledAt: "date?", createdAt: "date", updatedAt: "date",
  }),
]);
