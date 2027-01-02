/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";

// Real authorization path: the retry entry point calls requireEventMemberAction, which reads
// EventMember rows from the throwaway database. Only the signed-in identity is synthetic.
type Actor = { id: string; role: string; email: string | null };
const state = vi.hoisted(() => ({ client: null as unknown }));
const session = new AsyncLocalStorage<Actor | null>();
// A separate fresh profile seam so a cached initial grant does not stand in for
// a direct provider lookup. undefined uses the same actor; null means no authenticated profile.
const freshSession = new AsyncLocalStorage<Actor | null>();
vi.mock("@/lib/identity/provider", () => ({
  getIdentityProvider: () => ({
    isConfigured: () => true,
    resolveFreshActor: async () => {
      const fresh = freshSession.getStore();
      const actor = fresh === undefined ? session.getStore() : fresh;
      return actor ? { status: "ok", subject: actor.id, actor } : { status: "unauthenticated" };
    },
  }),
}));

vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("@/lib/auth", () => ({
  isIdentityProviderConfigured: () => true,
  resolveCurrentIdentity: async () => {
    const actor = session.getStore();
    return actor ? { status: "ok", subject: actor.id, actor } : { status: "unauthenticated" };
  },
  getCurrentUser: async () => null,
  redirectFailClosed: () => { throw new Error("unexpected redirect"); },
  redirectToDemoPreviewInterstitial: () => { throw new Error("unexpected redirect"); },
}));

import { claimOrganizerRetry, claimQueuedOrganizer } from "@/lib/community-partner-invites/claim";
import { deliveryFence } from "@/lib/community-partner-invites/plan";

describeWithPostgres("partner organizer claims (#891)", getDb => {
  it("races two retries, leaves a sibling pending and fences the winner after erasure", async () => {
    const db = getDb().client as PrismaClient;
    state.client = db;
    vi.stubEnv("PARTNER_ONBOARDING_WIZARD_ENABLED", "true");
    const eventIds = [randomUUID(), randomUUID()];
    const sharedTierIds: string[] = [];
    const sponsorId = randomUUID();
    const email = randomUUID() + "@example.test";
    const owner = { id: randomUUID(), role: "attendee", email: randomUUID() + "@example.test" };
    const other = { ...owner, id: randomUUID(), email: randomUUID() + "@example.test" };
    try {
      await db.sponsor.create({ data: {
        id: sponsorId, companyName: "Synthetic", contactName: "Contact", contactEmail: email,
      } });
      async function seed(id: string, actor: Actor, sharedTier = false) {
        await db.event.create({ data: {
          id, slug: id, name: "Synthetic", startDate: new Date(), endDate: new Date(), demoMode: false,
        } });
        await db.eventMember.create({ data: { eventId: id, userId: actor.id, email: actor.email!, role: "OWNER" } });
        const tier = await db.sponsorTier.create({ data: {
          eventId: sharedTier ? null : id, name: "Community Partner", logoSize: "small", benefits: [], price: 0,
        } });
        if (sharedTier) sharedTierIds.push(tier.id);
        return db.eventSponsor.create({ data: { eventId: id, sponsorId, tierId: tier.id } });
      }
      const a = await seed(eventIds[0]!, owner, true);
      const b = await seed(eventIds[1]!, other);
      const invite = (eventSponsorId: string, issuedByUserId: string) =>
        db.partnerOnboardingInvite.create({ data: {
          sponsorId, eventSponsorId, email, issuedByUserId, clerkKind: "INVITATION",
          createdAt: new Date(Date.now() - 3600000), expiresAt: new Date(Date.now() + 3600000),
        } });
      const prior = await invite(a.id, owner.id);
      const sibling = await invite(b.id, other.id);
      const app = await db.communityPartnerApplication.create({ data: {
        eventId: a.eventId, retryKey: randomUUID(), groupName: "Synthetic", status: "APPROVED",
        reviewedBy: owner.id, reviewedAt: new Date(), eventSponsorId: a.id,
      } });
      const org = await db.communityPartnerOrganizer.create({ data: {
        applicationId: app.id, name: "Synthetic", email, deliveryState: "FAILED", inviteId: prior.id,
      } });
      const scope = { eventId: a.eventId, applicationId: app.id, organizerId: org.id };
      const retry = () => session.run(owner, () => claimOrganizerRetry(scope));
      expect(await session.run(other, () => claimOrganizerRetry(scope))).toBeNull();
      expect(await session.run(other, () => claimOrganizerRetry({ ...scope, eventId: b.eventId }))).toBeNull();
      expect(await claimQueuedOrganizer(scope)).toBeNull();

      const limited = await invite(b.id, other.id);
      expect(await retry()).toBeNull();
      await db.partnerOnboardingInvite.delete({ where: { id: limited.id } });
      // A stale initial manager session must not authorize a new claim when the
      // direct profile is gone. The ordinary valid two-retry race below must
      // still exercise the real EventMember/DB path rather than always denying.
      const beforeDenied = await db.communityPartnerOrganizer.findUniqueOrThrow({ where: { id: org.id } });
      expect(await freshSession.run(null, retry)).toBeNull();
      expect(await db.communityPartnerOrganizer.findUniqueOrThrow({ where: { id: org.id } })).toEqual(beforeDenied);
      const results = await Promise.all([retry(), retry()]);
      expect(results.filter(Boolean)).toHaveLength(1);
      const winner = results.find(Boolean);
      if (!winner) throw new Error("Missing delivery claim");
      expect(winner.deliveryState).toBe("SENDING");
      expect(winner.deliveryClaimedAt).toBeInstanceOf(Date);
      expect(await retry()).toBeNull();
      // Simulate #881's erasure postimage. A stale worker cannot mark this sent.
      await db.communityPartnerOrganizer.update({ where: { id: org.id }, data: {
        email: randomUUID() + "@example.invalid", name: "Redacted",
        deliveryState: null, deliveryClaimedAt: null, inviteId: null,
      } });
      expect(await db.communityPartnerOrganizer.updateMany({
        where: deliveryFence(winner), data: { deliveryState: "SENT", deliveryClaimedAt: null },
      })).toEqual({ count: 0 });
      expect(await db.partnerOnboardingInvite.findUnique({ where: { id: sibling.id } })).toEqual(sibling);
      expect(await db.partnerOnboardingInvite.count({ where: { sponsorId } })).toBe(2);
    } finally {
      vi.unstubAllEnvs();
      await db.communityPartnerApplication.deleteMany({ where: { eventId: { in: eventIds } } });
      await db.partnerOnboardingInvite.deleteMany({ where: { sponsorId } });
      await db.eventSponsor.deleteMany({ where: { sponsorId } });
      await db.sponsorTier.deleteMany({ where: { id: { in: sharedTierIds } } });
      await db.sponsor.deleteMany({ where: { id: sponsorId } });
      await db.event.deleteMany({ where: { id: { in: eventIds } } });
      state.client = null;
    }
  });
});
