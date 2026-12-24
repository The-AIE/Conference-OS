/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Issue and redeem partner onboarding through Clerk credentials without generating, storing, or
 * logging invitation or sign-in tokens. Persist only the wizard and partner-binding state.
 */

import "server-only";

import type { Prisma } from "@prisma/client";
import type { IdentityActor } from "@/lib/identity/types";
import { withSerializableRetry } from "@/lib/prisma-retry";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import { checkRateLimit } from "@/lib/rate-limit";
import { recordActivity } from "@/lib/activity-write-server";
import { ACTIVITY_EVENT_NAMES } from "@/lib/activity-write";
import { sendEmail } from "@/lib/resend";
import { resolvePublicAppOrigin } from "@/lib/public-app-url";
import { normalizeContactEmail } from "@/lib/org-partner-contacts-core";
import { createClerkInvitations, type PartnerClerkInvitations } from "@/lib/identity/clerk-invitations";
import {
  buildPartnerOnboardingSignInEmailHtml,
  buildPartnerOnboardingSignInEmailText,
} from "@/lib/partner-onboarding-email";
import {
  PARTNER_ONBOARDING_TTL_MS,
  decideIssue,
  decideRedeem,
  emailIsOnSponsorRecord,
  expiresAtFrom,
  fail,
  invitationPublicMetadata,
  isPartnerOnboardingWizardEnabled,
  partnerOnboardingMessage,
  postRedeemRedirectPath,
  redeemPathForInvite,
  redactOnboardingSecrets,
  type PartnerOnboardingClerkKind,
  type PartnerOnboardingErrorCode,
  type PartnerOnboardingInviteStatus,
  type PartnerOnboardingStep,
} from "@/lib/partner-onboarding-core";

const log = createLogger("partner-onboarding");

export type IssuePartnerOnboardingInput = {
  sponsorId: string;
  eventSponsorId: string;
  email: string;
  issuedByUserId: string;
};

export type IssuePartnerOnboardingResult =
  | {
      ok: true;
      inviteId: string;
      email: string;
      expiresAt: Date;
      clerkKind: PartnerOnboardingClerkKind;
    }
  | { ok: false; code: PartnerOnboardingErrorCode; message: string };

export type RedeemPartnerOnboardingInput = {
  inviteId: string;
  sessionUserId: string;
  sessionEmail: string | null | undefined;
  ticketPresented: boolean;
  /** Session role, informational only (#860): it never grants or blocks redemption. */
  role: string | null | undefined;
};

export type RedeemPartnerOnboardingResult =
  | { ok: true; redirectTo: string; resumed: boolean }
  | { ok: false; code: PartnerOnboardingErrorCode; message: string };

type InviteRow = {
  id: string;
  sponsorId: string;
  eventSponsorId: string | null;
  email: string;
  clerkKind: PartnerOnboardingClerkKind;
  clerkInvitationId: string | null;
  clerkSignInTokenId: string | null;
  clerkUserId: string | null;
  status: PartnerOnboardingInviteStatus;
  wizardStep: string;
  expiresAt: Date;
  redeemedAt: Date | null;
  revokedAt: Date | null;
  completedAt: Date | null;
  issuedByUserId: string;
  createdAt: Date;
};

export type PartnerOnboardingPorts = {
  now: () => Date;
  isEnabled: () => boolean;
  origin: () => string;
  clerk: PartnerClerkInvitations;
  checkIssueRateLimit: (email: string, now: Date) => Promise<boolean>;
  findSponsor: (id: string) => Promise<{
    id: string;
    companyName: string;
    contactEmail: string;
    clerkUserId: string | null;
    contacts: { email: string }[];
  } | null>;
  findEventSponsor: (id: string) => Promise<{
    id: string;
    sponsorId: string;
    eventId: string;
    eventName: string;
    eventSlug: string;
  } | null>;
  listRecentInvites: (email: string, since: Date) => Promise<InviteRow[]>;
  revokePendingInvites: (email: string, sponsorId: string) => Promise<InviteRow[]>;
  createInvite: (data: {
    sponsorId: string;
    eventSponsorId: string;
    email: string;
    clerkKind: PartnerOnboardingClerkKind;
    expiresAt: Date;
    issuedByUserId: string;
  }) => Promise<InviteRow>;
  attachClerkIds: (
    id: string,
    ids: { clerkInvitationId?: string; clerkSignInTokenId?: string }
  ) => Promise<void>;
  markStatus: (
    id: string,
    status: PartnerOnboardingInviteStatus,
    extra?: {
      redeemedAt?: Date;
      revokedAt?: Date;
      completedAt?: Date;
      clerkUserId?: string;
      wizardStep?: string;
    }
  ) => Promise<void>;
  findInvite: (id: string) => Promise<(InviteRow & { eventId: string | null }) | null>;
  redeemInvite: (invite: InviteRow, clerkUserId: string) => Promise<boolean | "resumed">;
  sendExistingUserEmail: (input: {
    inviteId: string;
    to: string;
    companyName: string;
    eventName: string | null;
    signInUrl: string;
  }) => Promise<void>;
  recordIssued: (input: {
    eventId: string;
    inviteId: string;
    sponsorId: string;
    email: string;
  }) => Promise<void>;
  recordRedeemed: (input: {
    eventId: string;
    inviteId: string;
    sponsorId: string;
    email: string;
  }) => Promise<void>;
};

function asInviteStatus(value: string): PartnerOnboardingInviteStatus {
  if (
    value === "PENDING" ||
    value === "REDEEMED" ||
    value === "EXPIRED" ||
    value === "REVOKED"
  ) {
    return value;
  }
  return "REVOKED";
}

function resumedInviteResult(inviteId: string) {
  return { ok: true, redirectTo: postRedeemRedirectPath(inviteId), resumed: true } as const;
}

function asClerkKind(value: string): PartnerOnboardingClerkKind {
  return value === "SIGN_IN_TOKEN" ? "SIGN_IN_TOKEN" : "INVITATION";
}

export async function issuePartnerOnboardingInviteWith(
  ports: PartnerOnboardingPorts,
  input: IssuePartnerOnboardingInput
): Promise<IssuePartnerOnboardingResult> {
  const now = ports.now();
  const email = normalizeContactEmail(input.email) ?? "";

  const sponsor = await ports.findSponsor(input.sponsorId);
  const eventSponsor = await ports.findEventSponsor(input.eventSponsorId);
  const belongs =
    Boolean(sponsor && eventSponsor && eventSponsor.sponsorId === sponsor.id);

  const since = new Date(now.getTime() - PARTNER_ONBOARDING_TTL_MS);
  const recent = email ? await ports.listRecentInvites(email, since) : [];
  const lastIssuedAt = recent[0]?.createdAt ?? null;

  const decision = decideIssue({
    enabled: ports.isEnabled(),
    sponsorExists: Boolean(sponsor),
    eventSponsorBelongsToSponsor: belongs,
    email: input.email,
    emailOnRecord: sponsor
      ? emailIsOnSponsorRecord(input.email, sponsor, sponsor.contacts)
      : false,
    recentIssueCount24h: recent.length,
    lastIssuedAt,
    now,
  });
  if (!decision.ok) return decision;
  if (!sponsor || !eventSponsor) {
    return fail("sponsor_not_found");
  }

  const allowed = await ports.checkIssueRateLimit(email, now);
  if (!allowed) return fail("throttled");

  const prior = await ports.revokePendingInvites(email, sponsor.id);
  for (const row of prior) {
    if (row.clerkInvitationId) {
      await ports.clerk.revokeInvitation(row.clerkInvitationId);
    }
    if (row.clerkSignInTokenId) {
      await ports.clerk.revokeSignInToken(row.clerkSignInTokenId);
    }
  }

  const existingUser = await ports.clerk.findUserByEmail(email);
  const clerkKind: PartnerOnboardingClerkKind = existingUser
    ? "SIGN_IN_TOKEN"
    : "INVITATION";

  const invite = await ports.createInvite({
    sponsorId: sponsor.id,
    eventSponsorId: eventSponsor.id,
    email,
    clerkKind,
    expiresAt: expiresAtFrom(now),
    issuedByUserId: input.issuedByUserId,
  });

  try {
    if (existingUser) {
      const token = await ports.clerk.createSignInToken({
        userId: existingUser.id,
        expiresInSeconds: Math.floor(PARTNER_ONBOARDING_TTL_MS / 1000),
      });
      await ports.attachClerkIds(invite.id, { clerkSignInTokenId: token.id });
      const redeemUrl = new URL(
        redeemPathForInvite(invite.id, "SIGN_IN_TOKEN"),
        ports.origin()
      );
      redeemUrl.searchParams.set("__clerk_ticket", token.token);
      await ports.sendExistingUserEmail({
        inviteId: invite.id,
        to: email,
        companyName: sponsor.companyName,
        eventName: eventSponsor.eventName,
        signInUrl: redeemUrl.toString(),
      });
    } else {
      const redirectUrl = new URL(
        redeemPathForInvite(invite.id, "INVITATION"),
        ports.origin()
      ).toString();
      const invitation = await ports.clerk.createInvitation({
        email,
        expiresInDays: 1,
        redirectUrl,
        publicMetadata: invitationPublicMetadata({
          inviteId: invite.id,
          sponsorId: sponsor.id,
        }),
      });
      await ports.attachClerkIds(invite.id, { clerkInvitationId: invitation.id });
    }
  } catch {
    await ports.markStatus(invite.id, "REVOKED", { revokedAt: now });
    log.error("Partner onboarding Clerk issuance failed");
    return fail("clerk_unavailable");
  }

  await ports.recordIssued({
    eventId: eventSponsor.eventId,
    inviteId: invite.id,
    sponsorId: sponsor.id,
    email,
  });

  return {
    ok: true,
    inviteId: invite.id,
    email,
    expiresAt: invite.expiresAt,
    clerkKind,
  };
}

export async function redeemPartnerOnboardingInviteWith(
  ports: PartnerOnboardingPorts,
  input: RedeemPartnerOnboardingInput
): Promise<RedeemPartnerOnboardingResult> {
  const now = ports.now();
  const invite = await ports.findInvite(input.inviteId);

  // #860: the session role neither grants nor blocks redemption. The grant is the verified email,
  // the bound account and the persisted invite; the Clerk writer keeps any existing role.
  const decision = decideRedeem({
    invite: invite
      ? {
          status: invite.status,
          email: invite.email,
          sponsorId: invite.sponsorId,
          expiresAt: invite.expiresAt,
        }
      : null,
    sessionEmail: input.sessionEmail,
    sessionPresent: Boolean(input.sessionUserId),
    now,
    ticketPresented: input.ticketPresented,
  });
  if (!decision.ok) {
    if (decision.code === "invite_expired" && invite && invite.status === "PENDING") {
      await ports.markStatus(invite.id, "EXPIRED");
    }
    return decision;
  }
  if (!invite) return fail("invite_not_found");

  const sponsor = await ports.findSponsor(invite.sponsorId);
  if (!sponsor || !emailIsOnSponsorRecord(invite.email, sponsor, sponsor.contacts) ||
      invite.revokedAt || invite.completedAt || invite.wizardStep === "complete" ||
      invite.expiresAt <= now ||
      (invite.status === "REDEEMED" && invite.clerkUserId !== input.sessionUserId)) {
    return fail("invite_revoked");
  }
  // The event sponsorship must still belong to this company before any provider write.
  const eventSponsor = invite.eventSponsorId
    ? await ports.findEventSponsor(invite.eventSponsorId)
    : null;
  if (!eventSponsor || eventSponsor.sponsorId !== invite.sponsorId) {
    return fail("invite_revoked");
  }

  if (invite.status === "REDEEMED") return resumedInviteResult(invite.id);

  await ports.clerk.ensureSponsorRole(input.sessionUserId, {
    inviteId: invite.id,
    sponsorId: invite.sponsorId,
  });
  const redeemed = await ports.redeemInvite(invite, input.sessionUserId);
  if (!redeemed) return fail("invite_revoked");
  if (redeemed === "resumed") return resumedInviteResult(invite.id);

  if (invite.clerkInvitationId) {
    await ports.clerk.revokeInvitation(invite.clerkInvitationId);
  }
  if (invite.clerkSignInTokenId) {
    await ports.clerk.revokeSignInToken(invite.clerkSignInTokenId);
  }

  await ports.recordRedeemed({
    eventId: eventSponsor.eventId,
    inviteId: invite.id,
    sponsorId: invite.sponsorId,
    email: invite.email,
  });

  return {
    ok: true,
    redirectTo: postRedeemRedirectPath(invite.id),
    resumed: false,
  };
}

function mapInvite(row: {
  id: string;
  sponsorId: string;
  eventSponsorId: string | null;
  email: string;
  clerkKind: string;
  clerkInvitationId: string | null;
  clerkSignInTokenId: string | null;
  clerkUserId: string | null;
  status: string;
  wizardStep: string;
  expiresAt: Date;
  redeemedAt: Date | null;
  revokedAt: Date | null;
  completedAt: Date | null;
  issuedByUserId: string;
  createdAt: Date;
}): InviteRow {
  return {
    ...row,
    clerkKind: asClerkKind(row.clerkKind),
    status: asInviteStatus(row.status),
  };
}

export function createPrismaPartnerOnboardingPorts(
  overrides: Partial<PartnerOnboardingPorts> = {}
): PartnerOnboardingPorts {
  const clerk = overrides.clerk ?? createClerkInvitations();
  const base: PartnerOnboardingPorts = {
    now: () => new Date(),
    isEnabled: () => isPartnerOnboardingWizardEnabled(),
    origin: () => resolvePublicAppOrigin(),
    clerk,
    async checkIssueRateLimit(email, now) {
      const result = await checkRateLimit({
        bucket: "partner-onboarding:issue",
        key: email,
        limit: 3,
        windowMs: PARTNER_ONBOARDING_TTL_MS,
        now: now.getTime(),
        failOpenOnBackendError: false,
      });
      return result.allowed;
    },
    async findSponsor(id) {
      return prisma.sponsor.findUnique({
        where: { id },
        select: {
          id: true,
          companyName: true,
          contactEmail: true,
          clerkUserId: true,
          contacts: { select: { email: true } },
        },
      });
    },
    async findEventSponsor(id) {
      const row = await prisma.eventSponsor.findUnique({
        where: { id },
        select: {
          id: true,
          sponsorId: true,
          eventId: true,
          event: { select: { name: true, slug: true } },
        },
      });
      if (!row) return null;
      return {
        id: row.id,
        sponsorId: row.sponsorId,
        eventId: row.eventId,
        eventName: row.event.name,
        eventSlug: row.event.slug,
      };
    },
    async listRecentInvites(email, since) {
      const rows = await prisma.partnerOnboardingInvite.findMany({
        where: { email, createdAt: { gte: since } },
        orderBy: { createdAt: "desc" },
      });
      return rows.map(mapInvite);
    },
    async revokePendingInvites(email, sponsorId) {
      const pending = await prisma.partnerOnboardingInvite.findMany({
        where: { email, sponsorId, status: "PENDING" },
      });
      if (pending.length === 0) return [];
      await prisma.partnerOnboardingInvite.updateMany({
        where: { email, sponsorId, status: "PENDING" },
        data: { status: "REVOKED", revokedAt: new Date() },
      });
      return pending.map(mapInvite);
    },
    async createInvite(data) {
      const row = await prisma.partnerOnboardingInvite.create({
        data: {
          sponsorId: data.sponsorId,
          eventSponsorId: data.eventSponsorId,
          email: data.email,
          clerkKind: data.clerkKind,
          expiresAt: data.expiresAt,
          issuedByUserId: data.issuedByUserId,
        },
      });
      return mapInvite(row);
    },
    async attachClerkIds(id, ids) {
      await prisma.partnerOnboardingInvite.update({
        where: { id },
        data: {
          ...(ids.clerkInvitationId
            ? { clerkInvitationId: ids.clerkInvitationId }
            : {}),
          ...(ids.clerkSignInTokenId
            ? { clerkSignInTokenId: ids.clerkSignInTokenId }
            : {}),
        },
      });
    },
    async markStatus(id, status, extra) {
      await prisma.partnerOnboardingInvite.update({
        where: { id },
        data: {
          status,
          redeemedAt: extra?.redeemedAt,
          revokedAt: extra?.revokedAt,
          completedAt: extra?.completedAt,
          clerkUserId: extra?.clerkUserId,
          wizardStep: extra?.wizardStep,
        },
      });
    },
    async findInvite(id) {
      const row = await prisma.partnerOnboardingInvite.findUnique({
        where: { id },
        include: { eventSponsor: { select: { eventId: true } } },
      });
      if (!row) return null;
      return {
        ...mapInvite(row),
        eventId: row.eventSponsor?.eventId ?? null,
      };
    },
    async redeemInvite(invite, clerkUserId) {
      return withSerializableRetry(async (tx) => {
        const current = await tx.partnerOnboardingInvite.findUnique({
          where: { id: invite.id },
          include: {
            sponsor: { include: { contacts: true } },
            eventSponsor: { select: { id: true, sponsorId: true } },
          },
        });
        const now = new Date();
        if (!current || current.revokedAt || current.completedAt ||
            current.wizardStep === "complete" || !(current.expiresAt > now) ||
            current.sponsorId !== invite.sponsorId || current.email !== invite.email ||
            !emailIsOnSponsorRecord(current.email, current.sponsor, current.sponsor.contacts) ||
            // Recheck the event sponsorship pair inside the transaction before granting access.
            !current.eventSponsor || current.eventSponsorId !== invite.eventSponsorId ||
            current.eventSponsor.id !== current.eventSponsorId ||
            current.eventSponsor.sponsorId !== current.sponsorId) return false;
        if (current.status === "REDEEMED") return current.clerkUserId === clerkUserId && current.sponsor.clerkUserId === clerkUserId ? "resumed" as const : false;
        if (current.status !== "PENDING") return false;
        const bound = await tx.sponsor.updateMany({
          where: { id: current.sponsorId, OR: [{ clerkUserId: null }, { clerkUserId }] }, data: { clerkUserId },
        });
        if (bound.count !== 1) throw new Error("Sponsor binding unavailable");
        await tx.partnerOnboardingInvite.update({ where: { id: current.id }, data: { status: "REDEEMED", redeemedAt: now, clerkUserId } });
        return true;
      });
    },
    async sendExistingUserEmail(input) {
      const delivery = await sendEmail({
        to: input.to,
        subject: `Finish onboarding for ${input.companyName}`,
        html: buildPartnerOnboardingSignInEmailHtml(input),
        text: buildPartnerOnboardingSignInEmailText(input),
        idempotencyKey: `partner-onboarding:${input.inviteId}`,
      });
      if (!delivery.success) throw new Error("Onboarding email unavailable");
    },
    async recordIssued(input) {
      await recordActivity({
        eventId: input.eventId,
        name: ACTIVITY_EVENT_NAMES.sponsorOnboardingIssued,
        summary: "Onboarding invite sent",
        subject: { kind: "sponsor", id: input.sponsorId },
        actorType: "HUMAN",
        fields: redactOnboardingSecrets({
          inviteId: input.inviteId,
        }),
      });
    },
    async recordRedeemed(input) {
      await recordActivity({
        eventId: input.eventId,
        name: ACTIVITY_EVENT_NAMES.sponsorOnboardingRedeemed,
        summary: "Onboarding invite redeemed",
        subject: { kind: "sponsor", id: input.sponsorId },
        actorType: "HUMAN",
        fields: redactOnboardingSecrets({
          inviteId: input.inviteId,
        }),
      });
    },
  };
  return { ...base, ...overrides };
}

export async function issuePartnerOnboardingInvite(
  input: IssuePartnerOnboardingInput
): Promise<IssuePartnerOnboardingResult> {
  return issuePartnerOnboardingInviteWith(createPrismaPartnerOnboardingPorts(), input);
}

export async function redeemPartnerOnboardingInvite(
  input: RedeemPartnerOnboardingInput
): Promise<RedeemPartnerOnboardingResult> {
  return redeemPartnerOnboardingInviteWith(createPrismaPartnerOnboardingPorts(), input);
}

export async function loadOnboardingWizard(inviteId: string, db: Prisma.TransactionClient = prisma) {
  return db.partnerOnboardingInvite.findUnique({
    where: { id: inviteId },
    include: {
      sponsor: {
        include: {
          contacts: {
            orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
          },
        },
      },
      eventSponsor: {
        include: {
          event: { select: { id: true, name: true, slug: true } },
          tier: { select: { name: true } },
        },
      },
    },
  });
}

/**
 * All wizard reads and writes use the persisted grant, never Clerk metadata. The site role is
 * deliberately not consulted (#860): a speaker, reviewer, promoter or check-in account bound to the
 * invite keeps that role and may still finish onboarding. This grants only this partner's wizard.
 */
export async function requireBoundInvite(inviteId: string, user: Pick<IdentityActor, "id" | "email">, db: Prisma.TransactionClient = prisma) {
  const invite = await loadOnboardingWizard(inviteId, db);
  if (!invite || invite.status !== "REDEEMED" || invite.clerkUserId !== user.id ||
      invite.revokedAt || invite.completedAt || invite.wizardStep === "complete" ||
      !(invite.expiresAt > new Date()) ||
      normalizeContactEmail(invite.email) !== normalizeContactEmail(user.email) ||
      !emailIsOnSponsorRecord(invite.email, invite.sponsor, invite.sponsor.contacts) ||
      invite.sponsor.id !== invite.sponsorId || !invite.eventSponsor ||
      invite.eventSponsor.id !== invite.eventSponsorId || invite.eventSponsor.sponsorId !== invite.sponsorId) {
    return { ok: false as const, error: "This onboarding session is unavailable." };
  }
  return { ok: true as const, invite, user };
}

export async function saveWizardStep(
  inviteId: string,
  step: PartnerOnboardingStep | "complete",
  db: Prisma.TransactionClient = prisma
) {
  await db.partnerOnboardingInvite.update({
    where: { id: inviteId },
    data:
      step === "complete"
        ? { wizardStep: "complete", completedAt: new Date() }
        : { wizardStep: step },
  });
}

/** Logo-only upload grant from a bound invite for this event, whatever the account's site role. */
export async function authorizePartnerLogoUpload(eventId: string, userId: string, email: string | null | undefined) {
  const invites = await prisma.partnerOnboardingInvite.findMany({
    where: { clerkUserId: userId, status: "REDEEMED", eventSponsor: { eventId } },
    select: { id: true },
  });
  for (const invite of invites) {
    const access = await requireBoundInvite(invite.id, { id: userId, email: email ?? undefined });
    if (access.ok && access.invite.eventSponsor?.eventId === eventId) {
      return { id: invite.id, sponsorId: access.invite.sponsorId };
    }
  }
  return null;
}

export function issuanceErrorMessage(code: PartnerOnboardingErrorCode): string {
  return partnerOnboardingMessage(code);
}
