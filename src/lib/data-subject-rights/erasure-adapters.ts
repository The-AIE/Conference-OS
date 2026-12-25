/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from "@prisma/client";
import type { DataSubjectDb } from "./subject";
import { releaseSponsorMemberships } from "@/lib/sponsor-membership-write";
import { ERASURE_TOKEN, type ErasureDelta } from "./erasure-plan";
import { freshErasedCapability } from "./alias";
import { PRIMARY_MODELS } from "./primary-models";
import { COVERAGE_MODELS } from "./coverage-models";
const readModels = new Set([...PRIMARY_MODELS, ...COVERAGE_MODELS].map(s => s.model).concat(["DataSubjectRequest", "VolunteerWaiverAcceptance"]));
export type ErasureRow = Record<string, unknown> & { id: string };
export async function readErasureRows(db: DataSubjectDb, model: string, ids: readonly string[]): Promise<ErasureRow[]> {
  if (!readModels.has(model)) throw new Error("Unknown erasure reader");
  const rows: ErasureRow[] = [];
  const sorted = [...new Set(ids)].sort();
  for (let offset = 0; offset < sorted.length; offset += 100) {
    const where = { id: { in: sorted.slice(offset, offset + 100) } };
    const args = { where, orderBy: { id: "asc" as const } };
    let batch: ErasureRow[];
    switch (model) {
      case "Registration": batch = await db.registration.findMany(args); break;
      case "RegistrationAnswer": batch = await db.registrationAnswer.findMany(args); break;
      case "ScholarshipApplication": batch = await db.scholarshipApplication.findMany(args); break;
      case "VirtualRegistration": batch = await db.virtualRegistration.findMany(args); break;
      case "TicketOrder": batch = await db.ticketOrder.findMany(args); break;
      case "GroupSeat": batch = await db.groupSeat.findMany(args); break;
      case "CfpSubmission": batch = await db.cfpSubmission.findMany(args); break;
      case "SpeakerComm": batch = await db.speakerComm.findMany(args); break;
      case "VolunteerProfile": batch = await db.volunteerProfile.findMany({ ...args, include: { waiverAcceptances: { select: { id: true }, take: 1 } } }); break;
      case "VolunteerBenefitGrant": batch = await db.volunteerBenefitGrant.findMany(args); break;
      case "Event": batch = await db.event.findMany(args); break;
      case "Organization": batch = await db.organization.findMany(args); break;
      case "GroupOrder": batch = await db.groupOrder.findMany(args); break;
      case "SpeakerApplicant": batch = await db.speakerApplicant.findMany(args); break;
      case "SupportChat": batch = await db.supportChat.findMany(args); break;
      case "NewsletterSubscriber": batch = await db.newsletterSubscriber.findMany(args); break;
      case "BroadcastRecipient": batch = await db.broadcastRecipient.findMany(args); break;
      case "VolunteerSignup": batch = await db.volunteerSignup.findMany(args); break;
      case "SessionSignup": batch = await db.sessionSignup.findMany(args); break;
      case "SponsorCompTicket": batch = await db.sponsorCompTicket.findMany(args); break;
      case "CfpReviewer": batch = await db.cfpReviewer.findMany(args); break;
      case "EulaAcceptance": batch = await db.eulaAcceptance.findMany(args); break;
      case "BugReport": batch = await db.bugReport.findMany(args); break;
      case "AttendeeConsent": batch = await db.attendeeConsent.findMany(args); break;
      case "CommPreference": batch = await db.commPreference.findMany(args); break;
      case "Invitee": batch = await db.invitee.findMany(args); break;
      case "CrmContact": batch = await db.crmContact.findMany(args); break;
      case "CrmContactEnrichment": batch = await db.crmContactEnrichment.findMany(args); break;
      case "CrmContactLink": batch = await db.crmContactLink.findMany(args); break;
      case "PushSubscription": batch = await db.pushSubscription.findMany(args); break;
      case "EventMember": batch = await db.eventMember.findMany(args); break;
      case "CeProgramRole": batch = await db.ceProgramRole.findMany(args); break;
      case "SupportCase": batch = await db.supportCase.findMany(args); break;
      case "SupportCaseParticipant": batch = await db.supportCaseParticipant.findMany(args); break;
      case "MediaRegistration": batch = await db.mediaRegistration.findMany(args); break;
      case "Lead": batch = await db.lead.findMany(args); break;
      case "CommunityPartnerOrganizer": batch = await db.communityPartnerOrganizer.findMany(args); break;
      case "OrgPartnerContact": batch = await db.orgPartnerContact.findMany(args); break;
      case "PartnerOnboardingInvite": batch = await db.partnerOnboardingInvite.findMany(args); break;
      case "QueueRoutingRule": batch = await db.queueRoutingRule.findMany(args); break;
      case "DirectoryProfile": batch = await db.directoryProfile.findMany(args); break;
      case "DirectoryConnectToken": batch = await db.directoryConnectToken.findMany(args); break;
      case "UserProfile": batch = await db.userProfile.findMany(args); break;
      case "CeParticipantProfile": batch = await db.ceParticipantProfile.findMany(args); break;
      case "TermsAcceptance": batch = await db.termsAcceptance.findMany(args); break;
      case "SessionReview": batch = await db.sessionReview.findMany(args); break;
      case "EventReview": batch = await db.eventReview.findMany(args); break;
      case "DirectoryConnection": batch = await db.directoryConnection.findMany(args); break;
      case "MessageBlock": batch = await db.messageBlock.findMany(args); break;
      case "Session": batch = await db.session.findMany(args); break;
      case "SessionSpeaker": batch = await db.sessionSpeaker.findMany(args); break;
      case "UserBadge": batch = await db.userBadge.findMany(args); break;
      case "KarmaLedgerEntry": batch = await db.karmaLedgerEntry.findMany(args); break;
      case "McpOAuthAuthorizationCode": batch = await db.mcpOAuthAuthorizationCode.findMany(args); break;
      case "DomainEvent": batch = await db.domainEvent.findMany(args); break;
      case "AuditLog": batch = await db.auditLog.findMany(args); break;
      case "DataSubjectRequest": batch = await db.dataSubjectRequest.findMany(args); break;
      case "VolunteerWaiverAcceptance": batch = await db.volunteerWaiverAcceptance.findMany(args); break;
      default: throw new Error("Unknown erasure reader");
    }
    const seen = new Set<string>();
    for (const row of batch) {
      if (!where.id.in.includes(row.id) || seen.has(row.id)) throw new Error("Invalid erasure row");
      seen.add(row.id); rows.push(row);
    }
  }
  return rows;
}
/** The closed dispatch casts a planner-validated payload to each concrete Prisma input. */
export async function applyErasureDelta(db: DataSubjectDb, model: string, row: ErasureRow, delta: ErasureDelta): Promise<ErasureDelta> {
  const data = Object.fromEntries(Object.entries(delta).map(([field, value]) => [field, value === ERASURE_TOKEN ? freshErasedCapability() : value]));
  const spec = [...PRIMARY_MODELS, ...COVERAGE_MODELS].find(s => s.model === model);
  const owning = [...spec?.email ?? [], ...(spec?.id ?? []).flatMap(([field, , kind]) => kind ? [field, kind] : [field]), ...(spec?.actor ? ["actorId"] : [])];
  const where = { id: row.id, ...Object.fromEntries(owning.map(field => [field, row[field]])) };
  let result: { count: number };
  switch (model) {
    case "Registration": result = await db.registration.updateMany({ where, data: data as Prisma.RegistrationUpdateManyMutationInput }); break;
    case "RegistrationAnswer": result = await db.registrationAnswer.updateMany({ where, data: data as Prisma.RegistrationAnswerUpdateManyMutationInput }); break;
    case "ScholarshipApplication": result = await db.scholarshipApplication.updateMany({ where, data: data as Prisma.ScholarshipApplicationUpdateManyMutationInput }); break;
    case "VirtualRegistration": result = await db.virtualRegistration.updateMany({ where, data: data as Prisma.VirtualRegistrationUpdateManyMutationInput }); break;
    case "TicketOrder": result = await db.ticketOrder.updateMany({ where, data: data as Prisma.TicketOrderUpdateManyMutationInput }); break;
    case "GroupSeat": result = await db.groupSeat.updateMany({ where, data: data as Prisma.GroupSeatUpdateManyMutationInput }); break;
    case "CfpSubmission": result = await db.cfpSubmission.updateMany({ where, data: data as Prisma.CfpSubmissionUpdateManyMutationInput }); break;
    case "SpeakerComm": result = await db.speakerComm.updateMany({ where, data: data as Prisma.SpeakerCommUpdateManyMutationInput }); break;
    case "VolunteerProfile": result = await db.volunteerProfile.updateMany({ where, data: data as Prisma.VolunteerProfileUpdateManyMutationInput }); break;
    case "VolunteerBenefitGrant": result = await db.volunteerBenefitGrant.updateMany({ where, data: data as Prisma.VolunteerBenefitGrantUpdateManyMutationInput }); break;
    case "GroupOrder": result = await db.groupOrder.updateMany({ where, data: data as Prisma.GroupOrderUpdateManyMutationInput }); break;
    case "SpeakerApplicant": result = await db.speakerApplicant.updateMany({ where, data: data as Prisma.SpeakerApplicantUpdateManyMutationInput }); break;
    case "SupportChat": result = await db.supportChat.updateMany({ where, data: data as Prisma.SupportChatUpdateManyMutationInput }); break;
    case "NewsletterSubscriber": result = await db.newsletterSubscriber.updateMany({ where, data: data as Prisma.NewsletterSubscriberUpdateManyMutationInput }); break;
    case "BroadcastRecipient": result = await db.broadcastRecipient.updateMany({ where, data: data as Prisma.BroadcastRecipientUpdateManyMutationInput }); break;
    case "VolunteerSignup": result = await db.volunteerSignup.updateMany({ where, data: data as Prisma.VolunteerSignupUpdateManyMutationInput }); break;
    case "SessionSignup": result = await db.sessionSignup.updateMany({ where, data: data as Prisma.SessionSignupUpdateManyMutationInput }); break;
    case "SponsorCompTicket": result = await db.sponsorCompTicket.updateMany({ where, data: data as Prisma.SponsorCompTicketUpdateManyMutationInput }); break;
    case "CfpReviewer": result = await db.cfpReviewer.updateMany({ where, data: data as Prisma.CfpReviewerUpdateManyMutationInput }); break;
    case "EulaAcceptance": result = await db.eulaAcceptance.updateMany({ where, data: data as Prisma.EulaAcceptanceUpdateManyMutationInput }); break;
    case "BugReport": result = await db.bugReport.updateMany({ where, data: data as Prisma.BugReportUpdateManyMutationInput }); break;
    case "AttendeeConsent": result = await db.attendeeConsent.updateMany({ where, data: data as Prisma.AttendeeConsentUpdateManyMutationInput }); break;
    case "CommPreference": result = await db.commPreference.updateMany({ where, data: data as Prisma.CommPreferenceUpdateManyMutationInput }); break;
    case "Invitee": result = await db.invitee.updateMany({ where, data: data as Prisma.InviteeUpdateManyMutationInput }); break;
    case "CrmContact": result = await db.crmContact.updateMany({ where, data: data as Prisma.CrmContactUpdateManyMutationInput }); break;
    case "CrmContactEnrichment": result = await db.crmContactEnrichment.updateMany({ where, data: data as Prisma.CrmContactEnrichmentUpdateManyMutationInput }); break;
    case "PushSubscription": result = await db.pushSubscription.updateMany({ where, data: data as Prisma.PushSubscriptionUpdateManyMutationInput }); break;
    case "EventMember": result = await db.eventMember.updateMany({ where, data: data as Prisma.EventMemberUpdateManyMutationInput }); break;
    case "CeProgramRole": result = await db.ceProgramRole.updateMany({ where, data: data as Prisma.CeProgramRoleUpdateManyMutationInput }); break;
    case "SupportCase": result = await db.supportCase.updateMany({ where, data: data as Prisma.SupportCaseUpdateManyMutationInput }); break;
    case "SupportCaseParticipant": result = await db.supportCaseParticipant.updateMany({ where, data: data as Prisma.SupportCaseParticipantUpdateManyMutationInput }); break;
    case "MediaRegistration": result = await db.mediaRegistration.updateMany({ where, data: data as Prisma.MediaRegistrationUpdateManyMutationInput }); break;
    case "Lead": result = await db.lead.updateMany({ where, data: data as Prisma.LeadUpdateManyMutationInput }); break;
    case "CommunityPartnerOrganizer":
      result = await db.communityPartnerOrganizer.updateMany({ where, data: data as Prisma.CommunityPartnerOrganizerUpdateManyMutationInput });
      break;
    case "OrgPartnerContact": result = await db.orgPartnerContact.updateMany({ where, data: data as Prisma.OrgPartnerContactUpdateManyMutationInput }); break;
    case "PartnerOnboardingInvite":
      result = await db.partnerOnboardingInvite.updateMany({ where, data: data as Prisma.PartnerOnboardingInviteUpdateManyMutationInput });
      // Detachment ends only this invitation's authority. Preserve the
      // erasure projection, independent grants and the historical rep row.
      if (result.count === 1 && data.clerkUserId === null && typeof row.clerkUserId === "string" &&
          typeof row.eventSponsorId === "string") {
        await releaseSponsorMemberships(db, [{ id: row.id, eventSponsorId: row.eventSponsorId }]);
      }
      break;
    case "DirectoryProfile": result = await db.directoryProfile.updateMany({ where, data: data as Prisma.DirectoryProfileUpdateManyMutationInput }); break;
    case "DirectoryConnectToken": result = await db.directoryConnectToken.updateMany({ where, data: data as Prisma.DirectoryConnectTokenUpdateManyMutationInput }); break;
    case "UserProfile": result = await db.userProfile.updateMany({ where, data: data as Prisma.UserProfileUpdateManyMutationInput }); break;
    case "CeParticipantProfile": result = await db.ceParticipantProfile.updateMany({ where, data: data as Prisma.CeParticipantProfileUpdateManyMutationInput }); break;
    case "TermsAcceptance": result = await db.termsAcceptance.updateMany({ where, data: data as Prisma.TermsAcceptanceUpdateManyMutationInput }); break;
    case "SessionReview": result = await db.sessionReview.updateMany({ where, data: data as Prisma.SessionReviewUpdateManyMutationInput }); break;
    case "EventReview": result = await db.eventReview.updateMany({ where, data: data as Prisma.EventReviewUpdateManyMutationInput }); break;
    case "Session": result = await db.session.updateMany({ where, data: data as Prisma.SessionUpdateManyMutationInput }); break;
    case "SessionSpeaker": result = await db.sessionSpeaker.updateMany({ where, data: data as Prisma.SessionSpeakerUpdateManyMutationInput }); break;
    case "UserBadge": result = await db.userBadge.updateMany({ where, data: data as Prisma.UserBadgeUpdateManyMutationInput }); break;
    case "KarmaLedgerEntry": result = await db.karmaLedgerEntry.updateMany({ where, data: data as Prisma.KarmaLedgerEntryUpdateManyMutationInput }); break;
    case "McpOAuthAuthorizationCode": result = await db.mcpOAuthAuthorizationCode.updateMany({ where, data: data as Prisma.McpOAuthAuthorizationCodeUpdateManyMutationInput }); break;
    case "DomainEvent": result = await db.domainEvent.updateMany({ where, data: data as Prisma.DomainEventUpdateManyMutationInput }); break;
    case "AuditLog": result = await db.auditLog.updateMany({ where, data: data as Prisma.AuditLogUpdateManyMutationInput }); break;
    default: throw new Error("Unknown erasure writer");
  }
  if (result.count !== 1) throw new Error("Erasure write count mismatch");
  return data;
}
