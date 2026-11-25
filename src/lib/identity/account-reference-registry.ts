/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Classified locations that can hold a Clerk user id (#2095 slice 1a).
 * Data only — nothing here reads or writes the database. A later slice
 * plans the merge from this registry.
 *
 * Completeness limit: `checkRegistryCompleteness` only requires a registry
 * row for String / String[] columns whose names contain "clerk", end in
 * By / UserId / ActorId / OwnerId / AssigneeId / ReviewerId / AuthorId
 * (case-insensitive), or are the exact actor names below. A column with an
 * unrelated name is invisible. `KarmaLedgerEntry.oneTimeKey` is registered
 * by hand because it embeds a Clerk id. Json values under a field classified
 * `no-identity` are also invisible even if some writer stuffs an id in.
 */

export const ACCOUNT_REFERENCE_POLICIES = [
  "move",
  "unique-collapse",
  "domain-collision",
  "credential",
  "financial",
  "immutable",
  "not-a-clerk-id",
] as const;

export type AccountReferencePolicy =
  (typeof ACCOUNT_REFERENCE_POLICIES)[number];

export type AccountReferenceKind = "scalar" | "array" | "json-path";

export type AccountReferenceEntry = {
  model: string;
  field: string;
  kind: AccountReferenceKind;
  jsonPath?: string;
  policy: AccountReferencePolicy;
  reason: string;
  /**
   * Credential rows only: a nullable field on the same model whose non-null
   * value marks the row inactive (for example `removedAt`). An inactive row
   * grants nothing; the planner leaves it on the merged-away account and
   * doesn't block on it. Required for a credential in a composite unique key.
   */
  inactiveWhen?: string;
  /**
   * Credential rows only: the grant row this one depends on, for a row that
   * means something only while another model's row is active (a lead
   * assignment needs an active rep row). `match` maps each grant field to
   * the field of this row it must equal; the grant is inactive when its
   * `inactiveWhen` field is non-null. With no active grant the row grants
   * nothing; the planner leaves it on the merged-away account.
   */
  activeWhile?: {
    model: string;
    match: Record<string, string>;
    inactiveWhen: string;
  };
};

export type JsonFieldClass = "identity-bearing" | "no-identity";

export type JsonFieldClassification = {
  classification: JsonFieldClass;
  reason: string;
};

/** Fail closed if a parse returns this many models or fewer. */
export const MIN_PARSED_MODELS = 150;

const EXACT_ACTOR_FIELDS = new Set([
  "createdBy",
  "updatedBy",
  "completedBy",
  "reviewedBy",
  "triggeredBy",
  "resolvedBy",
  "approvedBy",
  "decidedBy",
]);

/**
 * Case-insensitive on purpose. The slice spec wrote `UserId` and `ActorId`
 * with capitals, which misses Prisma camelCase `userId` and `actorId`
 * (EventMember.userId, AuditLog.actorId, DomainEvent.actorId).
 */
const IDENTITY_NAME_SUFFIX =
  /(By|ByUserId|UserId|ActorId|OwnerId|AssigneeId|ReviewerId|AuthorId)$/i;

export function isDiscoveredIdentityFieldName(name: string): boolean {
  return (
    /clerk/i.test(name) ||
    IDENTITY_NAME_SUFFIX.test(name) ||
    EXACT_ACTOR_FIELDS.has(name)
  );
}

function row(
  model: string,
  field: string,
  policy: AccountReferencePolicy,
  reason: string,
  kind: "scalar" | "array" = "scalar",
): AccountReferenceEntry {
  return { model, field, kind, policy, reason };
}

function jsonRow(
  model: string,
  field: string,
  jsonPath: string,
  policy: AccountReferencePolicy,
  reason: string,
): AccountReferenceEntry {
  return { model, field, kind: "json-path", jsonPath, policy, reason };
}

export const ACCOUNT_REFERENCE_REGISTRY: readonly AccountReferenceEntry[] = [
  row("Registration", "clerkUserId", "financial", "Payment-bearing registration. Also stores synthetic placeholders (media_, scholarship_, group_, invite_claim_, sponsor_comp_, anon_transfer_), not only Clerk ids. Planner decides; do not blindly reassign."),
  row("ScholarshipApplication", "referredBy", "not-a-clerk-id", "Applicant free text from the scholarship form (who referred you), not a Clerk user id."),
  row("ScholarshipApplication", "reviewedBy", "not-a-clerk-id", "No writer assigns this column (approve/deny update status only) and the apply form does not submit it. Unlike MediaRegistration.reviewedBy, nothing stores a Clerk user id here."),
  row("SpeakerApplicant", "clerkUserId", "move", "Clerk user linked by a verified-email match. Reassign the link to the kept account."),
  row("CfpSubmission", "clerkUserId", "move", "Clerk user linked to the submission. Reassign to the kept account."),
  row("CfpSubmissionNote", "authorClerkId", "move", "Clerk user who wrote the note. Attribution follows the person."),
  row("CfpCommunicationSettings", "updatedByClerkId", "move", "Clerk user who last updated CFP communication settings."),
  row("CfpScore", "reviewerClerkId", "unique-collapse", "@@unique([submissionId, reviewerClerkId]). Same reviewer cannot score one submission twice. Later slice resolves the collision (refuse; do not drop a score)."),
  row("CfpReviewRecusal", "reviewerClerkId", "unique-collapse", "@@unique([submissionId, reviewerClerkId]). Same reviewer cannot recuse twice on one submission. Later slice resolves the collision."),
  row("CfpReviewRecusal", "clearedByClerkId", "move", "Clerk user who cleared the recusal. Not part of the unique key."),
  row("SpeakerComm", "triggeredBy", "move", "CFP admin path stores the acting Clerk id. MCP send stores the API key id instead (handlers.ts ctx.keyId). Planner rewrites only Clerk ids."),
  row("Session", "speakerClerkUserId", "move", "Clerk user of the primary speaker. Reassign the link."),
  row("SessionSpeaker", "clerkUserId", "move", "Clerk user linked to this speaker row. Reassign the link."),
  row("SponsorBenefitStatus", "completedBy", "move", "Schema comment: Clerk user id of the sponsor or organizer who completed the benefit."),
  row("SponsorInventoryCommitment", "updatedBy", "move", "Schema comment: Clerk user id of the organizer who updated the commitment."),
  row("Sponsor", "clerkUserId", "credential", "Clerk user linked to the sponsor. sponsorForUser reads this id before the contact email, and sponsor portal actions permit sponsorship mutations from that row. authorizePartnerLogoUpload accepts it too. Moving it transfers the grant. Planner blocks; an owner re-grants by hand."),
  row("ApiKey", "createdBy", "credential", "Clerk user who owns the key (mcp-oauth.ts writes createdBy from clerkUserId). The key grants access and must never transfer; planner blocks."),
  row("SessionReview", "clerkUserId", "domain-collision", "One review per signed-in user per session (reviews route findFirst). No @@unique on the Clerk id."),
  row("AuditLog", "actorId", "immutable", "Append-only actor. HUMAN rows store a Clerk user id; API_KEY, AGENT, and SYSTEM store other ids. History is never rewritten."),
  row("AuditLog", "entityId", "immutable", "Append-only audit subject. entityType User stores the Clerk user id (setup/actions.ts writes entityId from the acting user). History is never rewritten."),
  row("DomainEvent", "actorId", "immutable", "Activity/outbox actor, same ActorType shape as AuditLog. Feed history is never rewritten."),
  row("UserProfile", "clerkUserId", "unique-collapse", "@unique identity of the profile row. The kept account already owns its key; later slice merges fields and deletes the duplicate row instead of reassigning the id."),
  row("Broadcast", "createdBy", "move", "Organizer attribution. messaging/actions.ts may store an email or a Clerk id (user.email or user.id). Planner rewrites only the retired Clerk id."),
  row("RevenueTarget", "updatedBy", "move", "Schema comment: Clerk user id of the organizer who updated the target."),
  row("VolunteerSignup", "clerkUserId", "move", "Clerk user on the signup. De-dupe is by email, not by this column, so it is not a domain collision."),
  row("VolunteerProfile", "statusUpdatedById", "move", "Organizer Clerk id recorded when a volunteer profile status changes. The column name ends in ById, which the name detector does not treat as a Clerk id, so it is registered by hand. Operational attribution follows the kept account."),
  row("VolunteerWaiverVersion", "createdById", "immutable", "Organizer Clerk id on an append-only waiver text version. Later services insert a new version instead of editing text. Account merge must not rewrite who wrote the version."),
  row("VolunteerWaiverVersion", "approvedById", "immutable", "Organizer Clerk id that approved a waiver text version. Approval attribution on the version row is not rewritten by account merge."),
  row("VolunteerBenefitGrant", "fulfilledById", "move", "Organizer Clerk id that marked a configured volunteer benefit fulfilled. Fulfillment does not issue a ticket. Attribution follows the kept account."),
  row("SessionSignup", "clerkUserId", "domain-collision", "One active reservation per user per session (schedule/actions.ts findFirst on SIGNED_UP/WAITLISTED). No @@unique on the Clerk id."),
  row("CfpReviewer", "clerkUserId", "credential", "Links a CFP reviewer assignment to a Clerk user. An assignment that is not REMOVED grants review access and must not transfer; planner blocks."),
  row("CfpReviewer", "invitedByClerkId", "move", "Clerk user who sent the reviewer invite. Attribution, not the access grant."),
  row("EventReview", "clerkUserId", "domain-collision", "One review per signed-in attendee per event (review/actions.ts findFirst). No @@unique on the Clerk id."),
  row("EulaAcceptance", "acceptedByClerkId", "move", "Clerk user who accepted the EULA. Reassign so the surviving account keeps the acceptance record."),
  row("DataSubjectRequest", "requestedByClerkId", "move", "Clerk user who filed the privacy request. The request follows the person."),
  row("KarmaLedgerEntry", "clerkUserId", "move", "Ledger owner. Reassign together with oneTimeKey, which embeds this id."),
  row("KarmaLedgerEntry", "oneTimeKey", "unique-collapse", "oneTimeAwardKey embeds the Clerk user id as length:clerkUserId:activityKey (karma.ts) and the column is @unique. Later slice resolves the collision; rewriting only clerkUserId is not enough."),
  jsonRow("KarmaLedgerEntry", "metadata", "visitorClerkId", "domain-collision", "refer_click stores and dedupes on metadata.visitorClerkId (referral.ts). No DB unique on the path, so rewriting the visitor id can collide with an award the kept account already has."),
  row("UserBadge", "clerkUserId", "unique-collapse", "@@unique([clerkUserId, badgeId]). Same badge on both accounts collapses; the badge row has no independent payload."),
  row("BugReport", "reporterClerkId", "move", "Clerk user who filed the report. Attribution follows the person."),
  row("Referral", "referrerClerkId", "move", "Clerk user who owns the referral code. Reassign to the kept account."),
  row("AttendeeConsent", "clerkUserId", "move", "Clerk user the consent was recorded for. Reassign so the kept account keeps the grant."),
  row("CommPreference", "clerkUserId", "move", "Clerk user on a channel preference. Uniqueness is (email, channel, category), not this column."),
  row("SavedSegment", "createdBy", "move", "Clerk user who saved the segment (segments actions write userId)."),
  row("AdAssetSet", "createdBy", "move", "Clerk user who generated the ad asset set."),
  row("CrmContactCollision", "resolvedByUserId", "move", "Clerk user who resolved the contact collision."),
  row("CrmNote", "createdByClerkId", "move", "Clerk user who wrote the CRM note."),
  row("CrmTask", "createdByClerkId", "move", "Clerk user who created the CRM task."),
  row("CrmActivity", "actorClerkId", "move", "Clerk user recorded as the activity actor."),
  row("PushSubscription", "clerkUserId", "move", "Clerk user that owns the browser push subscription. Many devices per user are allowed."),
  row("LinkedInMarketingConnection", "connectedByClerkId", "move", "Clerk user who connected the LinkedIn ads account."),
  // gitleaks:allow -- "createdByClerkId" is a column name that happens to match the linkedin-client-secret shape.
  row("LinkedInAdCampaign", "createdByClerkId", "move", "Clerk user who created the LinkedIn campaign."), // gitleaks:allow
  row("MetaMarketingConnection", "connectedByClerkId", "move", "Clerk user who connected the Meta ads account."),
  row("MetaAdCampaign", "createdByClerkId", "move", "Clerk user who created the Meta campaign."),
  row("GoogleAdsConnection", "connectedByClerkId", "move", "Clerk user who connected the Google Ads account."),
  row("GoogleAdsCampaign", "createdByClerkId", "move", "Clerk user who created the Google Ads campaign."),
  row("MessageReport", "resolvedByClerkId", "move", "Clerk user who resolved the attendee-message report."),
  row("AdminClaim", "claimedByClerkId", "credential", "Singleton platform-admin claim. Moving it would grant the kept account the claim. Planner blocks."),
  row("EventMember", "userId", "credential", "Clerk user id of an event OWNER, ADMIN, or REVIEWER (nullable until sign-in). Moving it transfers organizer access. Planner blocks; an owner re-grants by hand."),
  row("EmbedConfig", "createdBy", "move", "Clerk user who created the embed config (settings/actions/embed.ts writes userId). The embed token itself is not a Clerk id."),
  row("CeProgramRole", "clerkUserId", "credential", "Clerk user holding a CE program role (admin, reviewer, monitor, privacy owner). Moving it transfers that role. Planner blocks."),
  row("SessionAttendanceEvidence", "recordedByClerkId", "immutable", "Staff Clerk id on an append-only evidence row. The schema says evidence is never edited in place."),
  row("AttendanceException", "resolvedByClerkId", "move", "Clerk user who resolved the attendance exception."),
  row("SupportCase", "assigneeClerkId", "move", "Clerk user assigned to the support case. Reassign the assignment."),
  row("SupportCaseNote", "authorClerkId", "move", "Clerk user who wrote the case note."),
  row("SupportCaseNote", "mentionedClerkIds", "move", "Clerk user ids @mentioned in the note. Replace the retired id inside the array.", "array"),
  row("SupportSavedView", "ownerClerkId", "move", "Clerk user who owns the saved support view."),
  jsonRow("SupportSavedView", "filtersJson", "assignee", "move", "Saved queue filter. assignee is a Clerk user id, or the sentinel all/unassigned (queue toolbar writes filtersJson.assignee). Not the SQL filter in case-list-query.ts."),
  row("SupportCaseViewer", "clerkId", "unique-collapse", "@@unique([caseId, clerkId]). Presence on the same case collapses; the row is only a heartbeat."),
  row("Project", "createdByClerkId", "move", "Clerk user who created the project."),
  row("ProjectTask", "assigneeClerkId", "move", "Clerk user assigned to the task. Reassign the assignment."),
  row("ProjectTask", "createdByClerkId", "move", "Clerk user who created the task."),
  row("ProjectTaskNote", "authorClerkId", "move", "Clerk user who wrote the task note."),
  row("ProjectTaskNote", "mentionedClerkIds", "move", "Clerk user ids @mentioned in the task note. Replace the retired id inside the array.", "array"),
  row("ProjectTaskAttachment", "uploadedByClerkId", "move", "Clerk user who uploaded the attachment."),
  row("ProjectTemplate", "createdByClerkId", "move", "Clerk user who created the project template."),
  row("EventPlan", "ofRecordByClerkId", "move", "Clerk user who marked the plan of record."),
  row("EventPlan", "createdByClerkId", "move", "Clerk user who created the event plan."),
  row("EventPlanFigure", "acknowledgedByClerkId", "move", "Clerk user who acknowledged the figure."),
  row("EventPlanDocument", "generatedByClerkId", "move", "Clerk user who generated the plan document."),
  row("MediaRegistration", "reviewedBy", "move", "Acting organizer Clerk id (media-comped-approval.ts sets reviewedBy to actorId). Seed data has also stored an email; planner rewrites only Clerk ids."),
  row("MediaPartnerApplication", "reviewedBy", "move", "Acting organizer Clerk id (media-partners/actions.ts sets reviewedBy to actorId). Seed data has also stored an email; planner rewrites only Clerk ids."),
  row("BoothStaffToken", "issuedByUserId", "move", "Schema comment: Clerk user id of the organizer who issued the token. The token secret itself is not a Clerk id."),
  row("Lead", "capturedByUserId", "move", "#119: Clerk user of the sponsor rep who captured the lead. Audit context only; eventSponsorId owns the lead. Attribution follows the person."),
  {
    ...row("Lead", "assignedToUserId", "credential", "#119: Clerk user of the rep the lead is currently assigned to. An assignment counts only while that user has an active EventSponsorRep row (removedAt null) for the lead's eventSponsorId (activeWhile). An active assignment never moves, like the rep row: moving it would assign the lead to an account that is not a rep of the sponsor, so the planner blocks and an owner reassigns by hand. An assignment with no active rep row behind it grants nothing and stays on the merged-away account as history; the planner skips it, so a removed rep's leftover leads never block a merge."),
    activeWhile: {
      model: "EventSponsorRep",
      match: { clerkUserId: "assignedToUserId", eventSponsorId: "eventSponsorId" },
      inactiveWhen: "removedAt",
    },
  },
  {
    ...row("EventSponsorRep", "clerkUserId", "credential", "#119: Clerk user acting for an EventSponsor (with isSponsorAdmin, access to the sponsor's leads); @@unique([eventSponsorId, clerkUserId]). An active row (removedAt null) is sponsor-rep access: moving it transfers that access, so the planner blocks and an owner re-grants by hand. A removed row (removedAt set) grants nothing and stays on the merged-away account as history; it is never moved, so it never collides with the kept account's row for the same sponsor."),
    inactiveWhen: "removedAt",
  },
  row("EventSponsorRep", "addedByUserId", "move", "#119: Clerk user who added the rep."),
  row("BadgeScanDisclosure", "scannerClerkUserId", "move", "#119: Clerk user who scanned the badge, on a per-scan disclosure record; a scalar, so it survives removal of the user, rep or sponsor. For a sponsor scan it names the same person as Lead.capturedByUserId, so it follows the person on merge like that column, and an attendee's list of people they scanned follows them to the kept account."),
  row("McpOAuthAuthorizationCode", "clerkUserId", "credential", "Clerk user the authorization code was issued to. The code mints an API key without rechecking mcpAdmin. Never transfer; planner blocks."),
  row("PartnerOnboardingInvite", "clerkInvitationId", "not-a-clerk-id", "Clerk Backend invitation id, not a user id."),
  row("PartnerOnboardingInvite", "clerkSignInTokenId", "not-a-clerk-id", "Clerk sign-in token id, not a user id."),
  row("PartnerOnboardingInvite", "clerkUserId", "credential", "Clerk user who redeemed the partner invite. authorizePartnerLogoUpload treats a REDEEMED invite with this id as an upload grant, and the onboarding index opens the wizard from it. Moving it transfers that access. Planner blocks."),
  row("PartnerOnboardingInvite", "issuedByUserId", "move", "Clerk user of the organizer who issued the partner invite."),
  row("RateLimitBucket", "id", "not-a-clerk-id", "Ephemeral rate-limit key, not a user row. The newsletter karma limiter embeds a Clerk id in the subject (`clerkUserId:sourceIp`), and that subject is stored in this id. It must not be transferred."),
  row("DisposableDatabaseStamp", "stampedBy", "not-a-clerk-id", "Operating-system user name of whoever ran `npm run db:stamp-disposable` (#45), not a Clerk user id. Audit text only."),
];

function noIdentity(reason: string): JsonFieldClassification {
  return { classification: "no-identity", reason };
}

function identityBearing(reason: string): JsonFieldClassification {
  return { classification: "identity-bearing", reason };
}

export const JSON_FIELD_CLASSIFICATION: Readonly<
  Record<string, JsonFieldClassification>
> = {
  "Room.avEquipment": noIdentity("Room AV equipment list. No user id."),
  "Event.features": noIdentity("Feature-flag map of flag to boolean."),
  "Registration.firstTouchClickIds": noIdentity("Ad click ids (gclid, fbclid, and similar), not Clerk user ids."),
  "Registration.lastTouchClickIds": noIdentity("Ad click ids (gclid, fbclid, and similar), not Clerk user ids."),
  "RegistrationAnswer.value": noIdentity("Answer payload for a registration question."),
  "SponsorTier.benefits": noIdentity("Legacy free-form sponsor benefit blob."),
  "BoothSpace.geometry": noIdentity("Floor-plan rectangle {x,y,w,h}."),
  "EventSponsor.customBenefits": noIdentity("Sponsor benefit overrides."),
  "PromoterReport.reportData": noIdentity("Promoter report snapshot."),
  "AuditLog.diff": noIdentity("Append-only change snapshot. A value may echo an id, but there is no stable Clerk-id path and the row is never rewritten. The actor is AuditLog.actorId."),
  "DomainEvent.payload": noIdentity("Activity document (summary, subject id, task id). The actor is DomainEvent.actorId, not a payload path."),
  "Broadcast.audience": noIdentity("Audience selector of registration ids, ticket types, and segment ids. individualIds are Registration ids, not Clerk user ids."),
  "VenueBooth.geometry": noIdentity("Floor-plan rectangle {x,y,w,h}."),
  "EventIntegration.config": noIdentity("Non-secret per-event integration settings. Not a Clerk user id."),
  "EventPageConfig.sections": noIdentity("Public page section order and visibility."),
  "EventPageConfig.travelContent": noIdentity("Hotel and transit content for the public travel section."),
  "KarmaActivity.providerConfig": noIdentity("Provider config such as a Beehiiv publication id."),
  "KarmaLedgerEntry.metadata": identityBearing("refer_click stores the visitor Clerk id at metadata.visitorClerkId."),
  "Badge.criteria": noIdentity("Auto-award rule such as {minKarma} or {role}. No Clerk user id."),
  "BugReport.pageContext": noIdentity("Viewport, user agent, route, and console snippet."),
  "AttendeeConsent.scope": noIdentity("Sponsor ids and tiers the consent covered, not Clerk user ids."),
  "SavedSegment.definition": noIdentity("Allowlisted Registration filter tree. clerkUserId is not a filterable field."),
  "DirectoryProfile.fieldVisibility": noIdentity("Per-field visibility booleans (name, photo, company, and similar)."),
  "AdAssetSet.packageJson": noIdentity("Ad creative package snapshot."),
  "CampaignLandingPage.sections": noIdentity("Landing-page section content."),
  "CrmContactEnrichment.raw": noIdentity("Provider-specific enrichment payload."),
  "CrmActivity.payload": noIdentity("Activity detail. The acting user is CrmActivity.actorClerkId, not a path in payload."),
  "LinkedInAdCampaign.creativeIdsJson": noIdentity("LinkedIn creative ids, not Clerk user ids."),
  "LinkedInAdCampaign.packageSnapshot": noIdentity("Exported LinkedIn ad package snapshot."),
  "MetaAdCampaign.creativeIdsJson": noIdentity("Meta creative ids, not Clerk user ids."),
  "MetaAdCampaign.packageSnapshot": noIdentity("Exported Meta ad package snapshot."),
  "GoogleAdsCampaign.packageSnapshot": noIdentity("Exported Google Ads package snapshot."),
  "CeProgram.preflightJson": noIdentity("Preflight check results {check, pass, detail}. Display only."),
  "CeParticipantProfile.licenseIdsJson": noIdentity("Professional license ids keyed by credit body, not Clerk user ids."),
  "AttendanceException.detail": noIdentity("Detector output for the exception. The resolver is resolvedByClerkId. No contracted Clerk-id path."),
  "SupportCaseMessage.attachmentsJson": noIdentity("Email attachment descriptors (filename, content type, url)."),
  "SupportSavedView.filtersJson": identityBearing("Serialized queue filters. assignee holds a Clerk user id or the sentinel all/unassigned."),
  "SupportSavedView.sortJson": noIdentity("Sort field and direction. The assignee filter lives on filtersJson, not here."),
  "UnroutedInboundEmail.rawPayload": noIdentity("Raw inbound email payload."),
  "CrmDeliverableTemplate.itemsJson": noIdentity("Deliverable template items {name, kind, dueOffsetDays}."),
  "ProjectTemplate.itemsJson": noIdentity("Playbook template task items."),
  "ProjectTemplate.sectionsJson": noIdentity("Playbook narrative sections. No Clerk user id."),
  "ProjectTemplate.figuresJson": noIdentity("Playbook figure binding specs. No Clerk user id."),
  "EventPlanSection.tablesJson": noIdentity("Table headers and rows."),
  "EventPlanFigure.bindingJson": noIdentity("Figure binding spec parsed by event-plan-figure-core."),
  "EventJustificationConfig.valueBullets": noIdentity("Justification bullets shown to the organizer."),
  "IdempotencyClaim.result": noIdentity("Replay snapshot of an operation result. Not a live identity reference; rewriting it would change the replayed response."),
  "HomepageSection.config": noIdentity("Block content for the public homepage renderer. No Clerk user id."),
  "VolunteerProgram.interests": noIdentity("Configured volunteer interest options {id, label, enabled}. Option ids are not Clerk user ids."),
  "VolunteerProgram.benefits": noIdentity("Configured volunteer benefit options {id, label, conditions, enabled}. Benefit keys are not Clerk user ids."),
};

export type ParsedPrismaField = {
  name: string;
  typeName: string;
  list: boolean;
  optional: boolean;
  fieldUnique: boolean;
};

export type ParsedPrismaModel = {
  name: string;
  fields: ParsedPrismaField[];
  /** Bare field names from @@unique and @@id on this model. */
  uniqueSets: string[][];
};

export type ParsedPrismaSchema = {
  models: ParsedPrismaModel[];
  /** Lines the text parser refused. Empty when the schema uses supported syntax. */
  problems: string[];
};

const FIELD_RE = /^([A-Za-z_]\w*)\s+([A-Za-z_]\w*)(\[\])?(\?)?/;
const MODEL_OPEN_RE = /^model\s+([A-Za-z_]\w*)\s*\{$/;
const ENUM_OPEN_RE = /^enum\s+[A-Za-z_]\w*\s*\{$/;
const CONFIG_OPEN_RE = /^(?:generator|datasource)\s+[A-Za-z_]\w*\s*\{$/;

function snippet(line: string): string {
  const compact = line.replace(/\s+/g, " ").trim();
  return compact.length > 160 ? `${compact.slice(0, 157)}...` : compact;
}

/**
 * Remove line comments and block comments, including ones that span lines.
 * Quoted strings are left intact. Newlines inside a block comment are kept
 * so later lines stay on their own line.
 */
function stripPrismaComments(schemaText: string): {
  text: string;
  problems: string[];
} {
  const problems: string[] = [];
  let out = "";
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < schemaText.length; i += 1) {
    const c = schemaText[i];
    const next = schemaText[i + 1];
    if (quote) {
      out += c;
      if (c === "\\") {
        if (next !== undefined) {
          out += next;
          i += 1;
        }
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      out += c;
      continue;
    }
    if (c === "/" && next === "/") {
      i += 1;
      while (i + 1 < schemaText.length && schemaText[i + 1] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      let closed = false;
      while (i < schemaText.length) {
        if (schemaText[i] === "*" && schemaText[i + 1] === "/") {
          i += 1;
          closed = true;
          break;
        }
        if (schemaText[i] === "\n") out += "\n";
        i += 1;
      }
      if (!closed) problems.push("unclosed block comment");
      continue;
    }
    out += c;
  }

  if (quote) problems.push("unclosed string");
  return { text: out, problems };
}

function extractBalanced(
  source: string,
  openIndex: number,
  open: string,
  close: string,
): { inner: string; end: number } | null {
  if (source[openIndex] !== open) return null;
  let depth = 0;
  let quote: "'" | '"' | null = null;
  for (let i = openIndex; i < source.length; i += 1) {
    const c = source[i];
    if (quote) {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === open) depth += 1;
    else if (c === close) {
      depth -= 1;
      if (depth === 0) {
        return { inner: source.slice(openIndex + 1, i), end: i + 1 };
      }
    }
  }
  return null;
}

function splitTopLevel(source: string, separator: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (quote) {
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      continue;
    }
    if (c === "(") paren += 1;
    else if (c === ")") paren -= 1;
    else if (c === "[") bracket += 1;
    else if (c === "]") bracket -= 1;
    else if (c === separator && paren === 0 && bracket === 0) {
      parts.push(source.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(source.slice(start));
  return parts;
}

/** `name` or `name(sort: Desc)` / `name(length: 10)` → `name`. */
function bareFieldName(token: string): string | null {
  const trimmed = token.trim();
  const match = trimmed.match(/^([A-Za-z_]\w*)(.*)$/);
  if (!match) return null;
  const rest = match[2].trim();
  if (rest === "") return match[1];
  if (!rest.startsWith("(")) return null;
  const wrapped = extractBalanced(rest, 0, "(", ")");
  if (!wrapped || rest.slice(wrapped.end).trim() !== "") return null;
  return match[1];
}

/**
 * Index of the `[` opening the field list in a `@@unique` / `@@id`
 * argument list. Top-level only: `fields:` inside a quoted `map` or
 * `name` is not a field list. Null when the list is missing or ambiguous.
 */
function fieldListAt(argsInner: string): number | null {
  let offset = 0;
  let found: number | null = null;
  const parts = splitTopLevel(argsInner, ",");
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    const trimmed = part.trim();
    const lead = part.length - part.trimStart().length;
    let here: number | null = null;
    if (trimmed.startsWith("[")) {
      here = offset + lead;
    } else {
      const named = /^fields\s*:/.exec(trimmed);
      if (named) {
        const after = lead + named[0].length;
        const tail = part.slice(after);
        const tailLead = tail.length - tail.trimStart().length;
        const bracket = after + tailLead;
        if (part[bracket] !== "[") return null;
        here = offset + bracket;
      }
    }
    if (here !== null) {
      if (found !== null) return null;
      found = here;
    }
    offset += part.length;
    if (index < parts.length - 1) offset += 1;
  }
  return found;
}

/**
 * Field names from `@@unique` / `@@id`, positional `[...]` or
 * `fields: [...]`, with per-field arguments stripped.
 * Returns null when the attribute is not a form this parser accepts.
 */
function parseKeyFieldNames(line: string): string[] | null {
  const header = line.match(/^@@(?:unique|id)\b/);
  if (!header) return null;
  const open = line.indexOf("(", header[0].length);
  if (open < 0 || line.slice(header[0].length, open).trim() !== "") return null;
  const args = extractBalanced(line, open, "(", ")");
  if (!args || line.slice(args.end).trim() !== "") return null;

  const listAt = fieldListAt(args.inner);
  if (listAt === null) return null;
  const list = extractBalanced(args.inner, listAt, "[", "]");
  if (!list) return null;

  const names: string[] = [];
  for (const part of splitTopLevel(list.inner, ",")) {
    if (part.trim() === "") continue;
    const name = bareFieldName(part);
    if (!name) return null;
    names.push(name);
  }
  return names.length > 0 ? names : null;
}

type OpenBlock =
  | { kind: "model"; model: ParsedPrismaModel }
  | { kind: "enum" }
  | { kind: "config" };

/**
 * Text parser for prisma/schema.prisma. Prisma.dmmf is not available from
 * the prisma-client generator this repo uses. Block comments are stripped
 * first. A non-empty line that is not a supported declaration, field, `@@`
 * attribute, or closing brace is reported in `problems` rather than skipped.
 */
export function parsePrismaSchema(schemaText: string): ParsedPrismaSchema {
  const stripped = stripPrismaComments(schemaText);
  const problems = [...stripped.problems];
  const models: ParsedPrismaModel[] = [];
  let block: OpenBlock | null = null;

  for (const rawLine of stripped.text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (!block) {
      const opened = line.match(MODEL_OPEN_RE);
      if (opened) {
        block = {
          kind: "model",
          model: { name: opened[1], fields: [], uniqueSets: [] },
        };
        continue;
      }
      if (ENUM_OPEN_RE.test(line)) {
        block = { kind: "enum" };
        continue;
      }
      if (CONFIG_OPEN_RE.test(line)) {
        block = { kind: "config" };
        continue;
      }
      problems.push(`unrecognized schema line: ${snippet(line)}`);
      continue;
    }

    if (line === "}") {
      if (block.kind === "model") models.push(block.model);
      block = null;
      continue;
    }

    if (block.kind === "enum") {
      if (/^[A-Za-z_]\w*(?:\s+@|$)/.test(line) || line.startsWith("@@")) continue;
      problems.push(`unrecognized schema line: ${snippet(line)}`);
      continue;
    }

    if (block.kind === "config") {
      if (/^[A-Za-z_]\w*\s*=/.test(line)) continue;
      problems.push(`unrecognized schema line: ${snippet(line)}`);
      continue;
    }

    const model = block.model;
    if (line.startsWith("@@")) {
      const keyAttr = line.match(/^@@(unique|id)\b/);
      if (keyAttr) {
        const names = parseKeyFieldNames(line);
        if (!names) {
          problems.push(
            `unparsed @@${keyAttr[1]} on ${model.name}: ${snippet(line)}`,
          );
        } else {
          model.uniqueSets.push(names);
        }
      }
      continue;
    }

    const field = line.match(FIELD_RE);
    const rest = field ? line.slice(field[0].length).trim() : "";
    if (!field || (rest !== "" && !rest.startsWith("@"))) {
      problems.push(
        `unrecognized schema line in ${model.name}: ${snippet(line)}`,
      );
      continue;
    }
    model.fields.push({
      name: field[1],
      typeName: field[2],
      list: Boolean(field[3]),
      optional: Boolean(field[4]),
      fieldUnique: /(?<!@)@(?:unique|id)\b/.test(rest),
    });
  }

  if (block?.kind === "model") {
    problems.push(`unclosed model ${block.model.name}`);
  } else if (block) {
    problems.push(`unclosed ${block.kind} block`);
  }

  return { models, problems };
}

function fieldKey(model: string, field: string): string {
  return `${model}.${field}`;
}

function typeLabel(field: ParsedPrismaField): string {
  return `${field.typeName}${field.list ? "[]" : ""}${field.optional ? "?" : ""}`;
}

/**
 * Problems in the registry relative to `schemaText`. Pure: the real registry
 * and JSON classification are closed over, so a test proves non-vacuity by
 * editing the schema string rather than the collected set.
 */
export function checkRegistryCompleteness(
  schemaText: string,
  registry: readonly AccountReferenceEntry[] = ACCOUNT_REFERENCE_REGISTRY,
): string[] {
  const parsed = parsePrismaSchema(schemaText);
  const problems = [...parsed.problems];
  if (parsed.models.length <= MIN_PARSED_MODELS) {
    problems.push(
      `schema parse found ${parsed.models.length} models; expected more than ${MIN_PARSED_MODELS}`,
    );
  }

  const fields = new Map<
    string,
    ParsedPrismaField & { model: string; uniqueSets: string[][] }
  >();
  for (const model of parsed.models) {
    for (const field of model.fields) {
      fields.set(fieldKey(model.name, field.name), {
        ...field,
        model: model.name,
        uniqueSets: model.uniqueSets,
      });
    }
  }

  const coveredScalars = new Set<string>();
  const jsonPathCounts = new Map<string, number>();

  for (const entry of registry) {
    const key = fieldKey(entry.model, entry.field);
    if (!entry.reason.trim()) {
      problems.push(`${key} has an empty reason`);
    }
    if (
      !(ACCOUNT_REFERENCE_POLICIES as readonly string[]).includes(entry.policy)
    ) {
      problems.push(`${key} has unknown policy ${entry.policy}`);
    }

    const field = fields.get(key);
    if (!field) {
      problems.push(`stale registry entry ${key}: field does not exist`);
      continue;
    }

    if (entry.kind === "scalar" || entry.kind === "array") {
      const wantList = entry.kind === "array";
      if (field.typeName !== "String" || field.list !== wantList) {
        problems.push(
          `${key} kind ${entry.kind} is incompatible with ${typeLabel(field)}`,
        );
      }
      coveredScalars.add(key);
      const inSingleColumnKey =
        field.fieldUnique ||
        field.uniqueSets.some(
          (set) => set.length === 1 && set[0] === field.name,
        );
      const inCompositeKey = field.uniqueSets.some(
        (set) => set.length > 1 && set.includes(field.name),
      );
      // A credential row never moves: an active grant makes the planner
      // block, and an inactive one (its inactiveWhen field set) stays on the
      // merged-away account as history. So it can't collide in a composite
      // key such as (eventSponsorId, clerkUserId), where it is the stricter
      // answer for an access grant (#357 r4685328460, r4686757097). A key on
      // the Clerk id alone is one row per account, like UserProfile, so
      // credential there would block every merge (#357 r4686759170). In a
      // composite key the inactive marker is data, not prose, so the planner
      // can read it (#357 r4687944428).
      const allowed =
        entry.policy === "unique-collapse" ||
        entry.policy === "not-a-clerk-id" ||
        (entry.policy === "credential" && !inSingleColumnKey);
      if ((inSingleColumnKey || inCompositeKey) && !allowed) {
        // Offer credential only where it would pass (#357 r4687943906).
        const expected = inSingleColumnKey
          ? "unique-collapse"
          : "unique-collapse, or credential with inactiveWhen for an access grant";
        problems.push(
          `${key} is part of a unique key but policy is ${entry.policy}; expected ${expected}`,
        );
      }
      if (entry.inactiveWhen !== undefined) {
        const marker = fields.get(fieldKey(entry.model, entry.inactiveWhen));
        if (entry.policy !== "credential") {
          problems.push(`${key} sets inactiveWhen but policy is ${entry.policy}; only credential rows use it`);
        } else if (!marker) {
          problems.push(`${key} inactiveWhen ${entry.inactiveWhen} is not a field of ${entry.model}`);
        } else if (!marker.optional || marker.list) {
          problems.push(`${key} inactiveWhen ${entry.inactiveWhen} must be a nullable scalar field`);
        }
      } else if (
        entry.policy === "credential" &&
        inCompositeKey &&
        !inSingleColumnKey &&
        entry.activeWhile === undefined
      ) {
        problems.push(
          `${key} is a credential in a composite unique key but has no inactiveWhen; name the nullable field that marks an inactive row`,
        );
      }
      if (entry.activeWhile !== undefined) {
        const grant = entry.activeWhile;
        const grantModel = parsed.models.find((m) => m.name === grant.model);
        if (entry.policy !== "credential") {
          problems.push(`${key} sets activeWhile but policy is ${entry.policy}; only credential rows use it`);
        } else if (!grantModel) {
          problems.push(`${key} activeWhile model ${grant.model} does not exist`);
        } else {
          const pairs = Object.entries(grant.match);
          if (pairs.length === 0) {
            problems.push(`${key} activeWhile.match is empty`);
          }
          for (const [grantField, ownField] of pairs) {
            if (!fields.has(fieldKey(grant.model, grantField))) {
              problems.push(`${key} activeWhile.match ${grantField} is not a field of ${grant.model}`);
            }
            if (!fields.has(fieldKey(entry.model, ownField))) {
              problems.push(`${key} activeWhile.match ${grantField} -> ${ownField}: ${ownField} is not a field of ${entry.model}`);
            }
          }
          if (!pairs.some(([, ownField]) => ownField === entry.field)) {
            problems.push(`${key} activeWhile.match does not use ${entry.field}`);
          }
          const marker = fields.get(fieldKey(grant.model, grant.inactiveWhen));
          if (!marker) {
            problems.push(`${key} activeWhile.inactiveWhen ${grant.inactiveWhen} is not a field of ${grant.model}`);
          } else if (!marker.optional || marker.list) {
            problems.push(`${key} activeWhile.inactiveWhen ${grant.inactiveWhen} must be a nullable scalar field`);
          }
        }
      }
      continue;
    }

    if (entry.kind === "json-path") {
      if (field.typeName !== "Json") {
        problems.push(
          `${key} kind json-path is incompatible with ${typeLabel(field)}`,
        );
      }
      if (!entry.jsonPath?.trim()) {
        problems.push(`${key} json-path entry is missing jsonPath`);
      }
      jsonPathCounts.set(key, (jsonPathCounts.get(key) ?? 0) + 1);
      continue;
    }

    problems.push(`${key} has unknown kind`);
  }

  for (const model of parsed.models) {
    for (const field of model.fields) {
      const key = fieldKey(model.name, field.name);
      if (
        field.typeName === "String" &&
        isDiscoveredIdentityFieldName(field.name) &&
        !coveredScalars.has(key)
      ) {
        problems.push(`unregistered identity column ${key}`);
      }
      if (field.typeName !== "Json") continue;

      const classification = JSON_FIELD_CLASSIFICATION[key];
      if (!classification) {
        problems.push(`unclassified Json field ${key}`);
        continue;
      }
      if (!classification.reason.trim()) {
        problems.push(`${key} Json classification has an empty reason`);
      }
      const paths = jsonPathCounts.get(key) ?? 0;
      if (classification.classification === "identity-bearing") {
        if (paths < 1) {
          problems.push(
            `identity-bearing Json field ${key} has no json-path registry entry`,
          );
        }
      } else if (classification.classification === "no-identity") {
        if (paths > 0) {
          problems.push(
            `${key} is classified no-identity but has a json-path registry entry`,
          );
        }
      } else {
        problems.push(`${key} has unknown Json classification`);
      }
    }
  }

  for (const key of Object.keys(JSON_FIELD_CLASSIFICATION)) {
    const field = fields.get(key);
    if (!field || field.typeName !== "Json") {
      problems.push(`stale Json classification ${key}: not a Json field`);
    }
  }

  return problems;
}
