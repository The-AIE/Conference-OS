/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Approve a community partner application into exactly one partner (#888).
 *
 * One serializable transaction does all of it or none of it: authorize the
 * reviewer again under a lock, claim the pending application, create a new
 * partner or attach an explicitly chosen existing one, make every organizer a
 * contact, bind the shared pass budget, give the partner a page record, link
 * an optional member code, queue each organizer for delivery, and write the
 * audit entry. A failure at any step rolls the decision back to PENDING.
 *
 * Nothing here sends mail, creates an account or issues an invitation. Those
 * happen after commit from the queued delivery state (#891).
 *
 * An existing partner is attached only when the organizer names its
 * sponsorship. A matching name is never enough, and a new partner whose name
 * is already in use is refused rather than merged.
 *
 * Never log applicant names, addresses or group details from this module.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import {
  DENIED, reviewerFor, reviewSelect, stillAuthorized,
  type ApplicationForReview, type ApplicationStatus, type ReviewFailure,
} from "@/lib/community-partner-application-review";
import { ApprovalBudgetError, ensureApprovalPassBudget } from "@/lib/community-partner-approval-budget";
import { planApprovalSponsorContacts } from "@/lib/community-partner-approval-contact-plan";
import { readCommunityPartnerLink } from "@/lib/community-partner-link";
import { createCommunityPartnerInTransaction } from "@/lib/community-partners";
import { isCommunityPartnerTier, parseCommunityPartnerInput } from "@/lib/community-partners-core";
import { addOrgPartnerContact, ensurePrimaryFromEmbedded } from "@/lib/org-partner-contacts";
import { normalizeContactEmail } from "@/lib/org-partner-contacts-core";
import {
  initializePartnerDiscountCodeInTransaction, PartnerDiscountLinkError,
} from "@/lib/partner-discount-code-server";
import { ensurePartnerPageInTransaction } from "@/lib/partner-page";
import { withSerializableRetry } from "@/lib/prisma-retry";

/** A new partner with this pass limit, or the existing sponsorship the organizer picked. */
export type ApprovalMatch =
  | { kind: "new"; quota: number }
  | { kind: "existing"; eventSponsorId: string };

export type ApproveFailure =
  | ReviewFailure | "demo" | "already_decided" | "invalid"
  /** A partner or affiliate organization in this event already has the group's name. */
  | "name_taken"
  /** The chosen sponsorship is not a linked community partner of this event. */
  | "match_not_found"
  /** Adding these organizers would widen an existing account's access. Nothing was added. */
  | "contact_conflict"
  | "budget_conflict" | "page_conflict" | "code_unavailable";

export type ApproveResult =
  | { ok: true; application: ApplicationForReview; eventSponsorId: string; createdPartner: boolean }
  /** `status` is set only for `already_decided`: the decision that stands. */
  | { ok: false; reason: ApproveFailure; status?: ApplicationStatus };

type Tx = Prisma.TransactionClient;
type Organizer = { name: string; email: string };

/** Thrown inside the transaction so the claim and every later write roll back together. */
class ApprovalAbort extends Error {
  constructor(readonly reason: ApproveFailure) {
    super(reason);
  }
}

function abort(reason: ApproveFailure): never {
  throw new ApprovalAbort(reason);
}

function distinctOrganizers(organizers: readonly Organizer[]): Organizer[] {
  const seen = new Set<string>();
  return organizers.filter(organizer => {
    const email = normalizeContactEmail(organizer.email);
    if (!email || seen.has(email)) return false;
    seen.add(email);
    return true;
  });
}

/** Add each organizer the parent does not already list. Never replaces or demotes a contact. */
async function addMissingContacts(
  tx: Tx, parent: { kind: "sponsor" | "partner"; id: string }, organizers: readonly Organizer[],
) {
  const where = parent.kind === "sponsor" ? { sponsorId: parent.id } : { affiliateOrganizationId: parent.id };
  const listed = new Set(
    (await tx.orgPartnerContact.findMany({ where, select: { email: true } }))
      .map(contact => normalizeContactEmail(contact.email)),
  );
  for (const organizer of organizers) {
    const email = normalizeContactEmail(organizer.email);
    if (listed.has(email)) continue;
    listed.add(email);
    await addOrgPartnerContact(parent, { name: organizer.name, email, role: "OTHER", isPrimary: false }, tx);
  }
}

async function createPartner(
  tx: Tx, eventId: string, quota: number,
  application: { groupName: string; website: string | null }, organizers: readonly Organizer[],
) {
  const [first, ...rest] = organizers;
  const parsed = parseCommunityPartnerInput({
    name: application.groupName, quota, website: application.website,
    contactName: first.name, contactEmail: first.email, logoUrl: null, notes: null,
  });
  if (!parsed.ok) return abort("invalid");
  // The creation primitive refuses a name already in use, but reports it only as a message.
  const taken = await tx.affiliateOrganization.findFirst({
    where: { eventId, name: parsed.value.name }, select: { id: true },
  });
  if (taken) return abort("name_taken");
  const created = await createCommunityPartnerInTransaction(tx, eventId, parsed.value);
  await addMissingContacts(tx, { kind: "partner", id: created.id }, rest);
  await addMissingContacts(tx, { kind: "sponsor", id: created.sponsorId }, rest);
  return { eventSponsorId: created.eventSponsorId, affiliateOrganizationId: created.id };
}

async function attachExistingPartner(
  tx: Tx, eventId: string, eventSponsorId: string, organizers: readonly Organizer[], now: Date,
) {
  const sponsorship = await tx.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: {
      id: true, sponsorId: true,
      tier: { select: { name: true, price: true, kind: true, eventId: true } },
      sponsor: { select: {
        clerkUserId: true, contactName: true, contactEmail: true,
        contacts: { select: { email: true, isPrimary: true } },
      } },
    },
  });
  // The sponsorship is already scoped to this event. Its tier may be this event's own or a
  // shared one with no event, as the page and discount code paths accept; never another event's.
  const tierEvent = sponsorship?.tier.eventId ?? null;
  if (!sponsorship || (tierEvent !== null && tierEvent !== eventId) || !isCommunityPartnerTier(sponsorship.tier)) {
    return abort("match_not_found");
  }
  const link = await readCommunityPartnerLink(tx, eventId, sponsorship.id);
  if ((link.status !== "typed" && link.status !== "notes") || !link.affiliateOrganizationId) {
    return abort("match_not_found");
  }
  const invites = await tx.partnerOnboardingInvite.findMany({
    where: { sponsorId: sponsorship.sponsorId },
    select: { email: true, status: true, expiresAt: true, revokedAt: true },
  });
  const plan = planApprovalSponsorContacts(sponsorship.sponsor, organizers, invites, now);
  if (!plan.ok) return abort(plan.reason === "invalid" ? "invalid" : "contact_conflict");
  const sponsor = { kind: "sponsor" as const, id: sponsorship.sponsorId };
  if (plan.preserveEmbedded) {
    await ensurePrimaryFromEmbedded(
      sponsor, { name: sponsorship.sponsor.contactName, email: sponsorship.sponsor.contactEmail }, tx,
    );
  }
  await addMissingContacts(tx, sponsor, plan.additions);

  const partner = { kind: "partner" as const, id: link.affiliateOrganizationId };
  const organization = await tx.affiliateOrganization.findFirst({
    where: { id: partner.id, eventId }, select: { contactName: true, contactEmail: true },
  });
  if (!organization) return abort("match_not_found");
  // A partner with no contact rows still holds its primary in the embedded columns, and the
  // first row added would take that place. Keep the stored primary as primary first. When it
  // cannot be kept as a valid contact, refuse: approval never replaces a stored primary.
  const listed = await tx.orgPartnerContact.findMany({
    where: { affiliateOrganizationId: partner.id }, select: { email: true },
  });
  const known = new Set(listed.map(contact => normalizeContactEmail(contact.email)));
  const adds = organizers.some(organizer => !known.has(normalizeContactEmail(organizer.email)));
  if (adds && listed.length === 0 && (organization.contactName || organization.contactEmail)) {
    const kept = await ensurePrimaryFromEmbedded(
      partner, { name: organization.contactName ?? "", email: organization.contactEmail ?? "" }, tx,
    );
    if (!kept) return abort("contact_conflict");
  }
  await addMissingContacts(tx, partner, organizers);
  return { eventSponsorId: sponsorship.id, affiliateOrganizationId: partner.id };
}

/**
 * Approve one pending application in the authorized event.
 *
 * A repeat, a lost race with another approval or a decline, a demo event,
 * another event's ID, an unauthorized caller and a member whose grant was
 * withdrawn all leave every row exactly as it was.
 */
export async function approveApplication(input: {
  eventId: string;
  applicationId: string;
  match: ApprovalMatch;
  /** A member discount code of this event to link, or null for none. */
  discountCodeId?: string | null;
  now?: Date;
}): Promise<ApproveResult> {
  const access = await reviewerFor(input.eventId);
  if (!access) return { ok: false, reason: "forbidden" };
  const reviewedBy = access.clerkUserId;
  const { eventId, applicationId, match } = input;
  if (typeof applicationId !== "string" || !applicationId) return { ok: false, reason: "not_found" };
  if (match?.kind === "new") {
    if (!Number.isInteger(match.quota) || match.quota < 0 || match.quota > 100_000) {
      return { ok: false, reason: "invalid" };
    }
  } else if (match?.kind !== "existing" || typeof match.eventSponsorId !== "string" || !match.eventSponsorId) {
    return { ok: false, reason: "invalid" };
  }
  const discountCodeId = input.discountCodeId ?? null;
  if (discountCodeId !== null && (typeof discountCodeId !== "string" || !discountCodeId)) {
    return { ok: false, reason: "invalid" };
  }
  // A code is linked only to a partner this approval creates. An existing partner keeps its own.
  if (discountCodeId !== null && match.kind === "existing") return { ok: false, reason: "invalid" };
  const now = input.now ?? new Date();

  try {
    const outcome = await withSerializableRetry(async tx => {
      if (!(await stillAuthorized(tx, eventId, access))) return DENIED;
      // The claim is one conditional statement. Of two racing decisions exactly one changes the row.
      const claimed = await tx.communityPartnerApplication.updateMany({
        where: { id: applicationId, eventId, status: "PENDING", NOT: { event: { demoMode: true } } },
        data: { status: "APPROVED", reviewedBy, reviewedAt: now },
      });
      if (claimed.count !== 1) {
        const current = await tx.communityPartnerApplication.findFirst({
          where: { id: applicationId, eventId },
          select: { status: true, event: { select: { demoMode: true } } },
        });
        return { claimed: false as const, current };
      }
      const application = await tx.communityPartnerApplication.findFirst({
        where: { id: applicationId, eventId },
        select: { groupName: true, website: true, organizers: {
          select: { name: true, email: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        } },
      });
      const organizers = distinctOrganizers(application?.organizers ?? []);
      if (!application || organizers.length === 0) return abort("invalid");

      const partner = match.kind === "new"
        ? await createPartner(tx, eventId, match.quota, application, organizers)
        : await attachExistingPartner(tx, eventId, match.eventSponsorId, organizers, now);

      const bound = await tx.communityPartnerApplication.updateMany({
        where: { id: applicationId, eventId, status: "APPROVED", reviewedBy, eventSponsorId: null },
        data: { eventSponsorId: partner.eventSponsorId },
      });
      if (bound.count !== 1) return abort("invalid");

      // Reads both budget views and fails unless they agree. It writes no quota and no seat.
      // Only its own refusal becomes a result. A serialization conflict must reach the retry.
      await ensureApprovalPassBudget(tx, { eventId, applicationId, reviewedBy, ...partner })
        .catch(error => {
          if (error instanceof ApprovalBudgetError) return abort("budget_conflict");
          throw error;
        });

      const page = await ensurePartnerPageInTransaction(tx, reviewedBy, eventId, partner.eventSponsorId);
      if (!page.ok) return abort("page_conflict");

      await initializePartnerDiscountCodeInTransaction(tx, eventId, partner.eventSponsorId, discountCodeId)
        .catch(error => {
          if (error instanceof PartnerDiscountLinkError) return abort("code_unavailable");
          throw error;
        });

      // Delivery state is committed with the decision, before any mail or account work (#891).
      await tx.communityPartnerOrganizer.updateMany({
        where: { applicationId, deliveryState: null }, data: { deliveryState: "QUEUED" },
      });
      await tx.auditLog.create({ data: {
        actorType: "HUMAN", actorId: reviewedBy, entityType: "CommunityPartnerApplication",
        entityId: applicationId, action: "COMMUNITY_PARTNER_APPLICATION_APPROVED",
        diff: {
          eventSponsorId: partner.eventSponsorId, match: match.kind,
          pageCreated: page.created, codeLinked: discountCodeId !== null, organizers: organizers.length,
        },
      } });
      const approved = await tx.communityPartnerApplication.findFirst({
        where: { id: applicationId, eventId }, select: reviewSelect,
      });
      if (!approved) return abort("not_found");
      return {
        claimed: true as const, application: approved,
        eventSponsorId: partner.eventSponsorId, createdPartner: match.kind === "new",
      };
    }, { classifier: "driver", attempts: 5, maxWait: 5_000, timeout: 15_000 });

    if (outcome === DENIED) return { ok: false, reason: "forbidden" };
    if (outcome.claimed) {
      const { application, eventSponsorId, createdPartner } = outcome;
      return { ok: true, application, eventSponsorId, createdPartner };
    }
    const { current } = outcome;
    if (!current) return { ok: false, reason: "not_found" };
    if (current.status !== "PENDING") return { ok: false, reason: "already_decided", status: current.status };
    // Still pending and unchanged: the demo guard refused the write.
    return { ok: false, reason: current.event.demoMode === true ? "demo" : "not_found" };
  } catch (error) {
    if (error instanceof ApprovalAbort) return { ok: false, reason: error.reason };
    throw error;
  }
}
