/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Prisma } from '@prisma/client';

// Public means eligible for these three boundaries, not permission to expose elsewhere.
export const publicColumns: Record<string, readonly string[]> = {
  Event: 'id name slug description startDate endDate timezone status totalCapacity eventFormat createdAt'.split(' '),
  TicketType: 'id name description price quantity publishRemainingCount isComped isScholarship isVirtual saleStartsAt saleEndsAt tierGroup tierOrder tierProgressionRule sold'.split(' '),
  Session: 'id title description startTime endTime recordingUrl slidesUrl speakerName speakerTitle speakerCompany speakerPhoto speakerBio sessionType isFeatured featuredOrder'.split(' '),
  VirtualSession: 'id provider status recordingUrl attendeeCount peakConcurrent avgWatchTime'.split(' '),
  Venue: 'id name address city state zip country website mapUrl parkingInfo accessibilityInfo'.split(' '),
  Registration: 'id'.split(' '),
  Room: 'id name'.split(' '),
  Track: 'id name description color'.split(' '),
  RegistrationQuestion: 'id label helpText type options required displayOrder ticketTypeIds conditionalQuestionId conditionalEquals'.split(' '),
  FaqItem: 'id question answer category'.split(' '),
};
// Explicitly classified exclusions: schema additions must be reviewed, even if not selected.
const excludedColumns: Record<string, readonly string[]> = {
  Event: 'venueId bannerUrl logoUrl websiteUrl xHandle linkedinUrl hashtag scheduleStatus schedulePublishedAt agentEnabled agentName agentContext agentGreeting agentAvatarUrl supportEmail espProvider espListId espEnabled cfpOpen cfpCloseDate scholarshipOpen scholarshipDenialDiscountPercent ticketSaleOpen externalTicketUrl ticketTransfersEnabled ticketTransferCutoffAt codeOfConduct refundPolicy privacyPolicy termsOfService photoPolicy accessibilityPolicy themePrimaryColor themeAccentColor themeDarkBg themeFont themeButtonStyle gaMeasurementId metaPixelId linkedinPartnerId customHeadScripts webinarProvider webinarAccountId webinarApiKey earlyAccessEmails demoMode seedBatch showProspectusAvailability sessionSignupsEnabled visibility accessPasswordHash customDomain updatedAt eventType reviewIcon features peerMessageDailyLimit sizzleVideoUrl sizzlePosterUrl pressKitBoilerplate badgeScanMode badgeScanEnabled'.split(' '),
  TicketType: 'eventId isVendor roleKind espTagId eventbriteTicketClassId seedBatch createdAt'.split(' '),
  Session: 'eventId trackId roomId slug speakerBlurb speakerXHandle speakerLinkedin speakerClerkUserId capacityOverride signupsEnabled tags slideCount slidesBaseUrl highlightVideoUrl isPublished recapSummary newsletterSummary recapAiGeneratedAt recapPublished seedBatch createdAt'.split(' '),
  VirtualSession: 'sessionId externalId joinUrl hostUrl registrationUrl streamKey streamUrl youtubeVideoId youtubeStreamKey createdAt updatedAt'.split(' '),
  Venue: 'wifiNetwork wifiPassword emergencyContact floorPlanUrl floorPlanUrls createdAt'.split(' '),
  Registration: 'eventId ticketTypeId clerkUserId firstName lastName email avatarUrl organization jobTitle xHandle linkedinUrl phone eventbriteAttendeeId eventbriteOrderId eventbriteBarcode registrationSource smsConsent smsConsentAt smsConsentSource checkInAt qrCode transferTokenHash transferTokenExpiresAt transferLinkSentAt transferredAt transferCount attributionVisitorId firstTouchUtmSource firstTouchUtmMedium firstTouchUtmCampaign firstTouchUtmContent firstTouchUtmTerm lastTouchUtmSource lastTouchUtmMedium lastTouchUtmCampaign lastTouchUtmContent lastTouchUtmTerm firstTouchClickIds lastTouchClickIds stripePaymentId paidAmountCents inventoryExpiresAt stripeCheckoutSessionId ticketOrderId discountCodeId isScholarship isMediaCredential emailVerifiedAt emailVerifyTokenHash emailVerifyExpiresAt phoneVerifiedAt phoneVerifyCodeHash phoneVerifyExpiresAt espSynced status createdAt peerMessagingDisabled'.split(' '),
  Room: 'venueId capacity softCapacity roomType floor building avEquipment accessibleEntrance notes isActive createdAt'.split(' '),
  Track: 'eventId roomId icon orderIndex marketingDescription listed seedBatch'.split(' '),
  RegistrationQuestion: 'eventId active createdAt updatedAt'.split(' '),
  FaqItem: 'eventId isPublished displayOrder seedBatch createdAt updatedAt'.split(' '),
};
export const scalarColumns = Object.fromEntries(Object.keys(publicColumns).map(model => [model,
  Object.keys(Prisma[`${model}ScalarFieldEnum` as keyof typeof Prisma]),
]));
export function assertClassified(columns = scalarColumns) {
  for (const [model, fields] of Object.entries(columns)) {
    const classified = [...publicColumns[model], ...excludedColumns[model]];
    if (new Set(classified).size !== classified.length ||
      [...fields].sort().join(',') !== classified.sort().join(',')) {
      throw new Error(`Classify every ${model} scalar column in the public boundary contract`);
    }
  }
}
assertClassified();
export const privateColumns = Object.fromEntries(Object.entries(scalarColumns).map(([model, fields]) =>
  [model, fields.filter(field => !publicColumns[model].includes(field))]));
export const sentinel = (model: string, field: string) => `SENTINEL_${model}_${field}_END`;
export function sentinelRow(model: string): Record<string, unknown> {
  return Object.fromEntries(scalarColumns[model].map(field => [field, sentinel(model, field)]));
}
export function unexpectedSentinels(output: string, allowed = publicColumns): string[] {
  const permitted = new Set(Object.entries(allowed).flatMap(([model, fields]) => fields.map(field => sentinel(model, field))));
  return [...new Set(output.match(/SENTINEL_\w+_END/g) ?? [])].filter(value => !permitted.has(value));
}
