/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { afterEach, expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";

// The retry entry point runs the real authorization path against EventMember rows in the
// throwaway database. Only the signed-in identity and the provider ports are synthetic.
type Actor = { id: string; role: string; email: string | null };
const state = vi.hoisted(() => ({
  client: null as unknown,
  resolved: async (): Promise<unknown> => ({ status: "unauthenticated" }),
}));
const session = new AsyncLocalStorage<Actor | null>();
state.resolved = async () => {
  const actor = session.getStore();
  return actor ? { status: "ok", subject: actor.id, actor } : { status: "unauthenticated" };
};
vi.mock("@/lib/identity/provider", () => ({
  getIdentityProvider: () => ({ isConfigured: () => true, resolveFreshActor: () => state.resolved() }),
}));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("@/lib/auth", () => ({
  isIdentityProviderConfigured: () => true,
  resolveCurrentIdentity: () => state.resolved(),
  getCurrentUser: async () => null,
  redirectFailClosed: () => { throw new Error("unexpected redirect"); },
  redirectToDemoPreviewInterstitial: () => { throw new Error("unexpected redirect"); },
}));

import {
  deliverApprovedOrganizers, dispatchClaimedOrganizer, listApplicationsAwaitingDelivery, listDeliveryProgress,
  requeueInterruptedClaims, retryOrganizerInvite, INTERRUPTED_CLAIM_MS, type InviteDispatchPorts,
} from "@/lib/community-partner-invites/dispatch";
import { claimQueuedOrganizer } from "@/lib/community-partner-invites/claim";

const refusal = () => Object.assign(new Error("refused"), { status: 422 });

describeWithPostgres("partner organizer invitation delivery (#891)", getDb => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    state.client = null;
  });

  /** A provider double that records every effect it was asked for. */
  function provider(options: {
    refuse?: string[]; silent?: string[]; serverError?: string[]; accounts?: string[]; mailFails?: boolean;
    bucket?: boolean;
    during?: (email: string) => Promise<void>;
  } = {}) {
    const calls = { invitations: [] as string[], tokens: [] as string[], mails: [] as string[], revoked: [] as string[] };
    const ports: InviteDispatchPorts = {
      origin: () => "https://example.test",
      checkIssueRateLimit: async () => options.bucket ?? true,
      recordIssued: async () => undefined,
      async sendExistingUserEmail(input) {
        if (options.mailFails) throw new Error("mail unavailable");
        calls.mails.push(input.to);
      },
      clerk: {
        findUserByEmail: async email => options.accounts?.includes(email) ? { id: "user_" + email, email } : null,
        async createInvitation(input) {
          if (options.refuse?.includes(input.email)) throw refusal();
          if (options.silent?.includes(input.email)) throw new Error("no answer");
          if (options.serverError?.includes(input.email)) throw Object.assign(new Error("server error"), { status: 503 });
          await options.during?.(input.email);
          calls.invitations.push(input.email);
          return { id: "inv_" + randomUUID() };
        },
        async createSignInToken(input) {
          calls.tokens.push(input.userId);
          return { id: "tok_" + randomUUID(), token: "ticket" };
        },
        revokeInvitation: async id => { calls.revoked.push(id); },
        revokeSignInToken: async id => { calls.revoked.push(id); },
        ensureSponsorRole: async () => undefined,
      },
    };
    return { ports, calls };
  }

  async function fixture() {
    const db = getDb().client as PrismaClient;
    state.client = db;
    vi.stubEnv("PARTNER_ONBOARDING_WIZARD_ENABLED", "true");
    const sponsorId = randomUUID();
    const eventIds: string[] = [];
    const owner: Actor = { id: randomUUID(), role: "attendee", email: randomUUID() + "@example.test" };
    const address = () => randomUUID() + "@example.test";
    await db.sponsor.create({ data: {
      id: sponsorId, companyName: "Synthetic Guild", contactName: "Contact", contactEmail: address(),
    } });
    cleanups.push(async () => {
      await db.communityPartnerApplication.deleteMany({ where: { eventId: { in: eventIds } } });
      await db.partnerOnboardingInvite.deleteMany({ where: { sponsorId } });
      await db.eventSponsor.deleteMany({ where: { sponsorId } });
      await db.sponsor.deleteMany({ where: { id: sponsorId } });
      await db.event.deleteMany({ where: { id: { in: eventIds } } });
    });
    async function event() {
      const id = randomUUID();
      eventIds.push(id);
      await db.event.create({ data: {
        id, slug: id, name: "Synthetic", startDate: new Date(), endDate: new Date(), demoMode: false,
      } });
      await db.eventMember.create({ data: { eventId: id, userId: owner.id, email: owner.email!, role: "OWNER" } });
      const tier = await db.sponsorTier.create({ data: {
        eventId: id, name: "Community Partner", logoSize: "small", benefits: [], price: 0,
      } });
      return db.eventSponsor.create({ data: { eventId: id, sponsorId, tierId: tier.id } });
    }
    /** An approved application whose organizers are contacts of the partner and wait in the queue. */
    async function approved(link: { id: string; eventId: string }, emails: string[]) {
      const application = await db.communityPartnerApplication.create({ data: {
        eventId: link.eventId, retryKey: randomUUID(), groupName: "Synthetic", status: "APPROVED",
        reviewedBy: owner.id, reviewedAt: new Date(), eventSponsorId: link.id,
      } });
      const organizers = [];
      for (const email of emails) {
        await db.orgPartnerContact.upsert({
          where: { id: sponsorId + email }, update: {},
          create: { id: sponsorId + email, sponsorId, name: "Organizer", email, role: "OTHER", isPrimary: false },
        });
        organizers.push(await db.communityPartnerOrganizer.create({ data: {
          applicationId: application.id, name: "Organizer", email, deliveryState: "QUEUED",
        } }));
      }
      return { application, organizers };
    }
    const row = (id: string) => db.communityPartnerOrganizer.findUniqueOrThrow({ where: { id }, include: { invite: true } });
    /** Move every invitation of a mailbox outside the minimum interval between issuances. */
    const age = (email: string, eventSponsorId: string) => db.partnerOnboardingInvite.updateMany({
      where: { email, eventSponsorId }, data: { createdAt: new Date(Date.now() - 20 * 60 * 1000) },
    });
    return { db, sponsorId, owner, address, event, approved, row, age };
  }

  it("sends each organizer separately and one refusal does not stop the other", async () => {
    const f = await fixture();
    const link = await f.event();
    const [good, bad] = [f.address(), f.address()];
    const { application, organizers } = await f.approved(link, [bad, good]);
    const { ports, calls } = provider({ refuse: [bad] });

    expect(await deliverApprovedOrganizers(link.eventId, application.id, ports))
      .toMatchObject({ sent: 1, failed: 1, unknown: 0, lost: 0 });
    expect(calls.invitations).toEqual([good]);
    const [failed, sent] = await Promise.all(organizers.map(o => f.row(o.id)));
    expect(sent).toMatchObject({ deliveryState: "SENT", deliveryClaimedAt: null });
    expect(sent.invite).toMatchObject({ status: "PENDING", email: good, eventSponsorId: link.id, issuedByUserId: f.owner.id });
    expect(sent.invite!.clerkInvitationId).toMatch(/^inv_/);
    // The refused recipient keeps a bound invitation with no provider copy, so a retry may replace it.
    expect(failed).toMatchObject({ deliveryState: "FAILED", deliveryClaimedAt: null });
    expect(failed.invite).toMatchObject({ status: "PENDING", clerkInvitationId: null, clerkSignInTokenId: null });

    // The manager sees one entry per recipient: no address, no invitation id, and a retry only for the failure.
    expect(await listDeliveryProgress(link.eventId, application.id)).toEqual([
      { organizerId: organizers[0]!.id, status: "failed", canRetry: true },
      { organizerId: organizers[1]!.id, status: "sent", canRetry: false },
    ]);
    expect(await listDeliveryProgress(randomUUID(), application.id)).toEqual([]);

    // A second worker pass finds nothing queued and sends nothing.
    expect(await deliverApprovedOrganizers(link.eventId, application.id, ports)).toMatchObject({ sent: 0, failed: 0 });
    expect(calls.invitations).toEqual([good]);
  }, 120_000);

  it("retries only a failed recipient, within the limits, and two retries issue once", async () => {
    const f = await fixture();
    const link = await f.event();
    const other = await f.event();
    const [good, bad] = [f.address(), f.address()];
    const { application, organizers } = await f.approved(link, [good, bad]);
    // The same partner and mailbox hold a pending invitation in another event.
    const foreign = await f.db.partnerOnboardingInvite.create({ data: {
      sponsorId: f.sponsorId, eventSponsorId: other.id, email: bad, issuedByUserId: f.owner.id, clerkKind: "INVITATION",
      createdAt: new Date(Date.now() - 3 * 3600000), expiresAt: new Date(Date.now() + 3600000),
    } });
    const first = provider({ refuse: [bad] });
    await deliverApprovedOrganizers(link.eventId, application.id, first.ports);
    const scope = (organizerId: string) => ({ eventId: link.eventId, applicationId: application.id, organizerId });
    const { ports, calls } = provider();
    const retry = (organizerId: string) => session.run(f.owner, () => retryOrganizerInvite(scope(organizerId), f.owner.id, ports));

    // Sent recipients are never resent.
    expect(await retry(organizers[0]!.id)).toBe("refused");
    // The failed attempt was seconds ago: the minimum interval between issuances still applies.
    expect(await retry(organizers[1]!.id)).toBe("refused");
    // A signed-out caller and a manager of another event are refused before anything is read.
    expect(await retryOrganizerInvite(scope(organizers[1]!.id), f.owner.id, ports)).toBe("refused");
    expect(await session.run(f.owner, () => retryOrganizerInvite(
      { ...scope(organizers[1]!.id), eventId: other.eventId }, f.owner.id, ports,
    ))).toBe("refused");
    expect(calls.invitations).toEqual([]);

    await f.age(bad, link.id);
    const failedInvite = (await f.row(organizers[1]!.id)).invite!;
    const results = await Promise.all([retry(organizers[1]!.id), retry(organizers[1]!.id)]);
    expect(results.filter(result => result === "sent")).toHaveLength(1);
    expect(results.filter(result => result === "refused")).toHaveLength(1);
    expect(calls.invitations).toEqual([bad]);
    const after = await f.row(organizers[1]!.id);
    expect(after).toMatchObject({ deliveryState: "SENT", deliveryClaimedAt: null });
    expect(after.invite!.id).not.toBe(failedInvite.id);
    expect(await f.db.partnerOnboardingInvite.findUniqueOrThrow({ where: { id: failedInvite.id } }))
      .toMatchObject({ status: "REVOKED" });
    // The other event's invitation is exactly as it was.
    expect(await f.db.partnerOnboardingInvite.findUniqueOrThrow({ where: { id: foreign.id } })).toEqual(foreign);
    expect(await retry(organizers[1]!.id)).toBe("refused");
  }, 120_000);

  it("resumes a claim interrupted before binding and leaves an unanswered provider call alone", async () => {
    const f = await fixture();
    const link = await f.event();
    const [interrupted, unanswered] = [f.address(), f.address()];
    const { application, organizers } = await f.approved(link, [interrupted, unanswered]);
    // A worker claimed the first recipient and died before it bound an invitation.
    await f.db.communityPartnerOrganizer.update({ where: { id: organizers[0]!.id }, data: {
      deliveryState: "SENDING", deliveryClaimedAt: new Date(Date.now() - INTERRUPTED_CLAIM_MS - 60_000),
    } });
    const { ports, calls } = provider({ silent: [unanswered] });
    expect(await deliverApprovedOrganizers(link.eventId, application.id, ports))
      .toMatchObject({ sent: 1, unknown: 1 });
    expect(calls.invitations).toEqual([interrupted]);
    expect(await f.row(organizers[0]!.id)).toMatchObject({ deliveryState: "SENT" });

    // No answer from the provider: the claim and its bound invitation stay for a person to check.
    const held = await f.row(organizers[1]!.id);
    expect(held.deliveryState).toBe("SENDING");
    expect(held.invite).toMatchObject({ status: "PENDING", clerkInvitationId: null });
    await f.db.communityPartnerOrganizer.update({ where: { id: held.id }, data: {
      deliveryClaimedAt: new Date(Date.now() - INTERRUPTED_CLAIM_MS - 60_000),
    } });
    expect(await requeueInterruptedClaims(link.eventId)).toBe(0);
    const again = provider();
    expect(await deliverApprovedOrganizers(link.eventId, application.id, again.ports)).toMatchObject({ sent: 0 });
    expect(await session.run(f.owner, () => retryOrganizerInvite(
      { eventId: link.eventId, applicationId: application.id, organizerId: held.id }, f.owner.id, again.ports,
    ))).toBe("refused");
    expect(again.calls.invitations).toEqual([]);
    expect((await f.row(held.id)).deliveryState).toBe("SENDING");
    expect((await listDeliveryProgress(link.eventId, application.id)).find(entry => entry.organizerId === held.id))
      .toEqual({ organizerId: held.id, status: "attention", canRetry: false });
  }, 120_000);

  it("keeps the claim on a provider server error, which may follow an invitation that was created", async () => {
    const f = await fixture();
    const link = await f.event();
    const email = f.address();
    const { application, organizers } = await f.approved(link, [email]);
    const { ports } = provider({ serverError: [email] });
    expect(await deliverApprovedOrganizers(link.eventId, application.id, ports)).toMatchObject({ unknown: 1, failed: 0 });
    expect(await f.row(organizers[0]!.id)).toMatchObject({ deliveryState: "SENDING" });
    expect(await listDeliveryProgress(link.eventId, application.id))
      .toEqual([{ organizerId: organizers[0]!.id, status: "sending", canRetry: false }]);
  }, 120_000);

  it("does not treat an invitation that was never issued as covering a second application", async () => {
    const f = await fixture();
    const link = await f.event();
    const shared = f.address();
    const one = await f.approved(link, [shared]);
    const refused = provider({ refuse: [shared] });
    expect(await deliverApprovedOrganizers(link.eventId, one.application.id, refused.ports)).toMatchObject({ failed: 1 });
    // The first application holds a pending invitation with no provider copy. Nobody was invited.
    const two = await f.approved(link, [shared]);
    await f.age(shared, link.id);
    const { ports, calls } = provider();
    expect(await deliverApprovedOrganizers(link.eventId, two.application.id, ports)).toMatchObject({ sent: 1, covered: 0 });
    expect(calls.invitations).toEqual([shared]);
    expect(await listDeliveryProgress(link.eventId, two.application.id))
      .toEqual([{ organizerId: two.organizers[0]!.id, status: "sent", canRetry: false }]);
    // Now a real invitation stands, so retrying the first recipient issues nothing more.
    await f.age(shared, link.id);
    expect(await session.run(f.owner, () => retryOrganizerInvite(
      { eventId: link.eventId, applicationId: one.application.id, organizerId: one.organizers[0]!.id }, f.owner.id, ports,
    ))).toBe("covered");
    expect(calls.invitations).toEqual([shared]);
  }, 120_000);

  it("recovers a retry interrupted before binding, an old unbound claim, and finds both from the sweep", async () => {
    const f = await fixture();
    const link = await f.event();
    const [retried, old] = [f.address(), f.address()];
    const first = await f.approved(link, [retried]);
    await deliverApprovedOrganizers(link.eventId, first.application.id, provider({ refuse: [retried] }).ports);
    await f.age(retried, link.id);
    const long = new Date(Date.now() - INTERRUPTED_CLAIM_MS - 60_000);
    // A third recipient got no answer from the provider. Its claim holds a bound invitation.
    const third = await f.approved(link, [f.address()]);
    await deliverApprovedOrganizers(link.eventId, third.application.id, provider({ silent: [third.organizers[0]!.email] }).ports);
    await f.db.communityPartnerOrganizer.update({ where: { id: third.organizers[0]!.id }, data: { deliveryClaimedAt: long } });

    // A manager's retry claimed the failed recipient and the worker died before it bound a new invitation.
    await f.db.communityPartnerOrganizer.update({ where: { id: first.organizers[0]!.id }, data: {
      deliveryState: "SENDING", deliveryClaimedAt: long,
    } });
    // A first delivery was claimed three days ago and never bound.
    const second = await f.approved(link, [old]);
    await f.db.communityPartnerOrganizer.update({ where: { id: second.organizers[0]!.id }, data: {
      deliveryState: "SENDING", deliveryClaimedAt: new Date(Date.now() - 3 * 24 * 3600000),
    } });
    // The sweep's first step recovers what can be recovered, across events, and only that.
    expect((await listApplicationsAwaitingDelivery(5000)).map(item => item.id)).not.toContain(second.application.id);
    expect(await requeueInterruptedClaims()).toBeGreaterThanOrEqual(2);
    const waiting = (await listApplicationsAwaitingDelivery(5000)).map(item => item.id);
    expect(waiting).toContain(second.application.id);
    // A claim waiting for a person holds no place in the sweep's batch and is not recovered.
    expect(waiting).not.toContain(third.application.id);
    expect(await f.row(third.organizers[0]!.id)).toMatchObject({ deliveryState: "SENDING" });

    const { ports, calls } = provider();
    expect(await deliverApprovedOrganizers(link.eventId, second.application.id, ports)).toMatchObject({ sent: 1 });
    expect(calls.invitations).toEqual([old]);
    // The interrupted retry is failed again with the invitation it started with, and can be retried.
    const back = await f.row(first.organizers[0]!.id);
    expect(back).toMatchObject({ deliveryState: "FAILED", deliveryClaimedAt: null });
    expect(await listDeliveryProgress(link.eventId, first.application.id))
      .toEqual([{ organizerId: back.id, status: "failed", canRetry: true }]);
    expect(await session.run(f.owner, () => retryOrganizerInvite(
      { eventId: link.eventId, applicationId: first.application.id, organizerId: back.id }, f.owner.id, ports,
    ))).toBe("sent");
    expect(calls.invitations).toEqual([old, retried]);
  }, 120_000);

  it("does not recover a claim whose worker bound an invitation after recovery selected it", async () => {
    const f = await fixture();
    const link = await f.event();
    const email = f.address();
    const { organizers } = await f.approved(link, [email]);
    const claimedAt = new Date(Date.now() - INTERRUPTED_CLAIM_MS - 60_000);
    await f.db.communityPartnerOrganizer.update({ where: { id: organizers[0]!.id }, data: {
      deliveryState: "SENDING", deliveryClaimedAt: claimedAt,
    } });
    // A slow worker binds its invitation in the gap between recovery's selection and its read.
    const real = f.db.$queryRaw.bind(f.db) as (...args: unknown[]) => Promise<unknown>;
    const spy = vi.spyOn(f.db, "$queryRaw").mockImplementationOnce((async (...args: unknown[]) => {
      const selected = await real(...args);
      const invite = await f.db.partnerOnboardingInvite.create({ data: {
        sponsorId: f.sponsorId, eventSponsorId: link.id, email, issuedByUserId: f.owner.id, clerkKind: "INVITATION",
        expiresAt: new Date(Date.now() + 3600000),
      } });
      await f.db.communityPartnerOrganizer.update({ where: { id: organizers[0]!.id }, data: { inviteId: invite.id } });
      return selected;
    }) as never);
    expect(await requeueInterruptedClaims(link.eventId)).toBe(0);
    spy.mockRestore();
    const row = await f.row(organizers[0]!.id);
    expect(row).toMatchObject({ deliveryState: "SENDING", deliveryClaimedAt: claimedAt });
    expect(row.inviteId).not.toBeNull();
  }, 120_000);

  it("issues one invitation when two applications name the same person for one partner", async () => {
    const f = await fixture();
    const link = await f.event();
    const shared = f.address();
    const one = await f.approved(link, [shared]);
    const two = await f.approved(link, [shared]);
    const { ports, calls } = provider();
    const tallies = await Promise.all([
      deliverApprovedOrganizers(link.eventId, one.application.id, ports),
      deliverApprovedOrganizers(link.eventId, two.application.id, ports),
    ]);
    expect(tallies.reduce((sum, tally) => sum + tally.sent, 0)).toBe(1);
    expect(tallies.reduce((sum, tally) => sum + tally.covered + tally.throttled + tally.skipped, 0)).toBe(1);
    expect(calls.invitations).toEqual([shared]);
    const invites = await f.db.partnerOnboardingInvite.findMany({ where: { email: shared } });
    expect(invites).toHaveLength(1);
    expect(invites[0]).toMatchObject({ status: "PENDING", revokedAt: null });
    // Whichever row lost the race waits out the minimum interval, then is settled on a later
    // pass as covered by the invitation that exists. No second invitation is issued.
    await f.age(shared, link.id);
    await deliverApprovedOrganizers(link.eventId, one.application.id, ports);
    await deliverApprovedOrganizers(link.eventId, two.application.id, ports);
    expect(calls.invitations).toEqual([shared]);
    expect(await f.db.partnerOnboardingInvite.count({ where: { email: shared } })).toBe(1);
    const rows = await Promise.all([one, two].map(item => f.row(item.organizers[0]!.id)));
    expect(rows.map(item => item.deliveryState)).toEqual(["SENT", "SENT"]);
    expect(rows.filter(item => item.inviteId).length).toBe(1);
    const statuses = [
      ...await listDeliveryProgress(link.eventId, one.application.id),
      ...await listDeliveryProgress(link.eventId, two.application.id),
    ].map(entry => [entry.status, entry.canRetry]);
    expect(statuses.sort()).toEqual([["covered", false], ["sent", false]]);
  }, 120_000);

  it("does not count a sign-in link that was stored but not delivered as covering a second application", async () => {
    const f = await fixture();
    const link = await f.event();
    const shared = f.address();
    const one = await f.approved(link, [shared]);
    const oneScope = { eventId: link.eventId, applicationId: one.application.id, organizerId: one.organizers[0]!.id };
    // A worker claimed the first recipient, stored a sign-in token on its invitation and stopped
    // before the email went out.
    const claimed = await claimQueuedOrganizer(oneScope);
    expect(claimed).not.toBeNull();
    const stored = await f.db.partnerOnboardingInvite.create({ data: {
      sponsorId: f.sponsorId, eventSponsorId: link.id, email: shared, clerkKind: "SIGN_IN_TOKEN",
      clerkSignInTokenId: "tok_" + randomUUID(), expiresAt: new Date(Date.now() + 60 * 60 * 1000), issuedByUserId: f.owner.id,
      createdAt: new Date(Date.now() - 20 * 60 * 1000),
    } });
    await f.db.communityPartnerOrganizer.update({ where: { id: oneScope.organizerId }, data: { inviteId: stored.id } });

    const two = await f.approved(link, [shared]);
    const { ports, calls } = provider({ accounts: [shared] });
    // While the first delivery is unresolved, the second recipient waits. Nothing is issued and
    // it is not marked sent.
    expect(await deliverApprovedOrganizers(link.eventId, two.application.id, ports))
      .toMatchObject({ covered: 0, sent: 0, throttled: 1 });
    expect(await f.row(two.organizers[0]!.id)).toMatchObject({ deliveryState: "QUEUED", inviteId: null });
    expect(calls.tokens).toEqual([]);
    expect(calls.mails).toEqual([]);

    // The first delivery is then confirmed failed with its token still stored. That token was
    // never delivered, so the second recipient gets a link of its own.
    await f.db.communityPartnerOrganizer.update({
      where: { id: oneScope.organizerId }, data: { deliveryState: "FAILED", deliveryClaimedAt: null },
    });
    expect(await deliverApprovedOrganizers(link.eventId, two.application.id, ports)).toMatchObject({ sent: 1, covered: 0 });
    expect(calls.mails).toEqual([shared]);
    // The undelivered link is withdrawn, in the database and at the provider, so one invitation stands.
    expect(await f.db.partnerOnboardingInvite.findUniqueOrThrow({ where: { id: stored.id } }))
      .toMatchObject({ status: "REVOKED" });
    expect(calls.revoked).toEqual([stored.clerkSignInTokenId]);
    expect(await f.db.partnerOnboardingInvite.count({
      where: { email: shared, eventSponsorId: link.id, status: "PENDING", revokedAt: null, expiresAt: { gt: new Date() } },
    })).toBe(1);
    expect(await listDeliveryProgress(link.eventId, one.application.id))
      .toEqual([{ organizerId: oneScope.organizerId, status: "revoked", canRetry: false }]);

    // A delivered sign-in link still covers a third application: its recipient row is sent.
    const three = await f.approved(link, [shared]);
    await f.age(shared, link.id);
    expect(await deliverApprovedOrganizers(link.eventId, three.application.id, ports)).toMatchObject({ covered: 1, sent: 0 });
    expect(calls.mails).toEqual([shared]);
  }, 120_000);

  it("counts a sign-in link issued outside the queue as standing", async () => {
    const f = await fixture();
    const link = await f.event();
    const email = f.address();
    // Issued by the partner onboarding flow, so no recipient row owns it.
    await f.db.partnerOnboardingInvite.create({ data: {
      sponsorId: f.sponsorId, eventSponsorId: link.id, email, clerkKind: "SIGN_IN_TOKEN",
      clerkSignInTokenId: "tok_" + randomUUID(), expiresAt: new Date(Date.now() + 60 * 60 * 1000), issuedByUserId: f.owner.id,
      createdAt: new Date(Date.now() - 20 * 60 * 1000),
    } });
    const { application } = await f.approved(link, [email]);
    const { ports, calls } = provider({ accounts: [email] });
    expect(await deliverApprovedOrganizers(link.eventId, application.id, ports)).toMatchObject({ covered: 1, sent: 0 });
    expect(calls.tokens).toEqual([]);
  }, 120_000);

  it("pages through waiting applications so blocked ones do not hide later ones", async () => {
    const f = await fixture();
    const link = await f.event();
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const { application } = await f.approved(link, [f.address()]);
      await f.db.communityPartnerApplication.update({
        where: { id: application.id }, data: { reviewedAt: new Date(Date.UTC(2026, 0, 1, 0, index < 2 ? 0 : 1)) },
      });
      ids.push(application.id);
    }
    // The first two share a decision time, so the id breaks the tie.
    const expected = [...ids.slice(0, 2).sort(), ids[2]!];
    const mine = (rows: { id: string }[]) => rows.filter(row => ids.includes(row.id)).map(row => row.id);
    const seen: string[] = [];
    let after: { id: string; reviewedAt: Date | null } | undefined;
    for (let page = 0; page < 500; page += 1) {
      const rows = await listApplicationsAwaitingDelivery(1, after);
      if (rows.length === 0) break;
      seen.push(...mine(rows));
      after = rows[0];
    }
    // Every application is reached once, in decision order, although none of them left the queue.
    expect(seen).toEqual(expected);
  }, 120_000);

  it("issues nothing when the shared limit refuses, and leaves the recipient queued", async () => {
    const f = await fixture();
    const link = await f.event();
    const { application, organizers } = await f.approved(link, [f.address()]);
    const { ports, calls } = provider({ bucket: false });
    expect(await deliverApprovedOrganizers(link.eventId, application.id, ports)).toMatchObject({ throttled: 1, sent: 0 });
    expect(calls.invitations).toEqual([]);
    expect(await f.row(organizers[0]!.id)).toMatchObject({ deliveryState: "QUEUED", deliveryClaimedAt: null, inviteId: null });
    // Still queued, so the sweep finds the application again.
    expect((await listApplicationsAwaitingDelivery(500)).map(item => item.id)).toContain(application.id);
    expect(await listDeliveryProgress(link.eventId, application.id))
      .toEqual([{ organizerId: organizers[0]!.id, status: "waiting", canRetry: false }]);
    expect(await f.db.partnerOnboardingInvite.count({ where: { sponsorId: f.sponsorId } })).toBe(0);
  }, 120_000);

  it("withdraws a sign-in link whose email was not delivered so a retry can issue a new one", async () => {
    const f = await fixture();
    const link = await f.event();
    const email = f.address();
    const { application, organizers } = await f.approved(link, [email]);
    const broken = provider({ accounts: [email], mailFails: true });
    expect(await deliverApprovedOrganizers(link.eventId, application.id, broken.ports)).toMatchObject({ failed: 1 });
    expect(broken.calls.tokens).toHaveLength(1);
    expect(broken.calls.revoked).toHaveLength(1);
    const failed = await f.row(organizers[0]!.id);
    expect(failed).toMatchObject({ deliveryState: "FAILED" });
    expect(failed.invite).toMatchObject({ clerkKind: "SIGN_IN_TOKEN", clerkSignInTokenId: null });

    await f.age(email, link.id);
    const working = provider({ accounts: [email] });
    expect(await session.run(f.owner, () => retryOrganizerInvite(
      { eventId: link.eventId, applicationId: application.id, organizerId: failed.id }, f.owner.id, working.ports,
    ))).toBe("sent");
    expect(working.calls.mails).toEqual([email]);
    // An existing account gets a sign-in link. No second account is invited.
    expect(working.calls.invitations).toEqual([]);
    expect((await f.row(failed.id)).invite!.clerkSignInTokenId).toMatch(/^tok_/);
  }, 120_000);

  it("writes nothing over a recipient erased during the provider call and withdraws the invitation", async () => {
    const f = await fixture();
    const link = await f.event();
    const email = f.address();
    const { application, organizers } = await f.approved(link, [email]);
    const scope = { eventId: link.eventId, applicationId: application.id, organizerId: organizers[0]!.id };
    const { ports, calls } = provider({ during: async () => {
      await f.db.communityPartnerOrganizer.update({ where: { id: scope.organizerId }, data: {
        email: randomUUID() + "@example.invalid", name: "Redacted",
        deliveryState: null, deliveryClaimedAt: null, inviteId: null,
      } });
    } });
    const claimed = await claimQueuedOrganizer(scope);
    if (!claimed) throw new Error("Missing delivery claim");
    expect(await dispatchClaimedOrganizer(claimed, scope, "resume", f.owner.id, ports)).toBe("lost");
    expect(calls.revoked).toHaveLength(1);
    expect(await f.row(scope.organizerId)).toMatchObject({ deliveryState: null, inviteId: null, name: "Redacted" });
    expect(await f.db.partnerOnboardingInvite.findMany({ where: { email } }))
      .toEqual([expect.objectContaining({ status: "REVOKED" })]);
  }, 120_000);
});
