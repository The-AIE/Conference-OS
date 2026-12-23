/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres, withPostgresClient } from "../helpers/postgres-harness";
import { privateProof, readBarrier } from "../helpers/transaction-proof";
import { encodeCommunityPartnerNotes } from "@/lib/community-partners-core";

const state = vi.hoisted(() => ({ context: undefined as AsyncLocalStorage<PrismaClient> | undefined }));
state.context = new AsyncLocalStorage<PrismaClient>();
vi.mock("@/lib/db", () => ({ get prisma() { return state.context!.getStore()!; } }));
vi.mock("@/lib/auth", () => ({ requireAdmin: async () => "admin-proof" }));
vi.mock("@/lib/resend", () => ({ sendEmail: vi.fn() }));
vi.mock("@/lib/demo-mode-guard", () => ({ assertNotDemoEventBySlug: vi.fn() }));
vi.mock("@/lib/integrations/slack-notifications", () => ({
  notifySlackRegistrationConfirmed: vi.fn(),
}));
vi.mock("@/lib/integrations/discord-notifications", () => ({
  notifyDiscordRegistrationConfirmed: vi.fn(),
  notifyDiscordCfpSubmission: vi.fn(),
  notifyDiscordAnnouncement: vi.fn(),
  retryFailedDiscordRegistrationConfirmation: vi.fn(),
}));

import { allocateCompTickets } from "@/lib/services/sponsorship";
import { getCompTicketUsage } from "@/lib/services/sponsorship-read";
import { listCommunityPartners } from "@/lib/community-partners";
import { updateScholarshipStatus } from "@/app/(public)/events/[eventSlug]/scholarships/actions";

async function seedPartner(db: PrismaClient, quota: number) {
  const event = await db.event.create({
    data: {
      slug: randomUUID(),
      name: "Partner budget proof",
      startDate: new Date(),
      endDate: new Date(),
      ticketTypes: { create: { name: "General", price: 0, quantity: 20 } },
    },
    include: { ticketTypes: true },
  });
  const tier = await db.sponsorTier.create({
    data: {
      eventId: event.id,
      name: "Community Partner",
      price: 0,
      ticketsIncluded: 0,
      benefits: [],
      logoSize: "small",
    },
  });
  const company = await db.sponsor.create({
    data: {
      companyName: "River Guild",
      contactName: "Pat",
      contactEmail: "pat@example.com",
    },
  });
  const org = await db.affiliateOrganization.create({
    data: {
      eventId: event.id,
      name: "River Guild",
      quota,
      notes: encodeCommunityPartnerNotes({}),
    },
  });
  const sponsor = await db.eventSponsor.create({
    data: {
      eventId: event.id,
      tierId: tier.id,
      sponsorId: company.id,
      paid: true,
      notes: encodeCommunityPartnerNotes({}),
    },
  });
  const notes = encodeCommunityPartnerNotes({
    affiliateOrgId: org.id,
    eventSponsorId: sponsor.id,
  });
  await db.affiliateOrganization.update({ where: { id: org.id }, data: { notes } });
  await db.eventSponsor.update({ where: { id: sponsor.id }, data: { notes } });
  return { event, org, sponsor, ticketTypeId: event.ticketTypes[0].id };
}

describeWithPostgres("community partner ticket budget (#822)", (getDb) => {
  it("fills exact capacity, rejects over-allocation, and matches the dashboard read", privateProof(async () => {
    const harness = getDb();
    const db = harness.client;
    const fixture = await seedPartner(db, 1);

    await state.context!.run(db, () =>
      allocateCompTickets({
        eventId: fixture.event.id,
        eventSponsorId: fixture.sponsor.id,
        ticketTypeId: fixture.ticketTypeId,
        count: 1,
      }),
    );

    await expect(
      state.context!.run(db, () =>
        allocateCompTickets({
          eventId: fixture.event.id,
          eventSponsorId: fixture.sponsor.id,
          ticketTypeId: fixture.ticketTypeId,
          count: 1,
        }),
      ),
    ).rejects.toThrow("Allotment exceeded: 0 of 1 remaining; requested 1.");

    const dashboard = await state.context!.run(db, () => getCompTicketUsage(fixture.sponsor.id));
    const [partner] = await state.context!.run(db, () => listCommunityPartners(fixture.event.id));
    expect(dashboard.used).toBe(1);
    expect(dashboard.remaining).toBe(0);
    expect(partner.used).toBe(dashboard.used);
    expect(partner.remaining).toBe(dashboard.remaining);
    expect(await db.sponsorCompTicket.count({ where: { eventSponsorId: fixture.sponsor.id } })).toBe(1);
  }));

  it("releases a revoked pass so a scholarship approval can reuse the slot", privateProof(async () => {
    const harness = getDb();
    const db = harness.client;
    const fixture = await seedPartner(db, 1);
    const allocated = await state.context!.run(db, () =>
      allocateCompTickets({
        eventId: fixture.event.id,
        eventSponsorId: fixture.sponsor.id,
        ticketTypeId: fixture.ticketTypeId,
        count: 1,
      }),
    );
    await db.sponsorCompTicket.update({
      where: { id: allocated.seats[0].id },
      data: { status: "REVOKED" },
    });

    const application = await db.scholarshipApplication.create({
      data: {
        eventId: fixture.event.id,
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada@example.com",
        category: "STUDENT",
        careerSituation: "Career situation text that is long enough for the form.",
        whyAttending: "Why attending text that is long enough for the scholarship form.",
        affiliateOrganizationId: fixture.org.id,
        status: "PENDING",
      },
    });

    const result = await state.context!.run(db, () =>
      updateScholarshipStatus(application.id, "APPROVED", undefined, fixture.ticketTypeId),
    );
    expect(result.success).toBe(true);
    const dashboard = await state.context!.run(db, () => getCompTicketUsage(fixture.sponsor.id));
    expect(dashboard.used).toBe(1);
    expect(dashboard.remaining).toBe(0);
  }));

  it("lets only one concurrent writer consume the last shared slot", privateProof(async () => {
    const harness = getDb();
    const db = harness.client;
    const fixture = await seedPartner(db, 1);
    const application = await db.scholarshipApplication.create({
      data: {
        eventId: fixture.event.id,
        firstName: "Grace",
        lastName: "Hopper",
        email: "grace@example.com",
        category: "STUDENT",
        careerSituation: "Career situation text that is long enough for the form.",
        whyAttending: "Why attending text that is long enough for the scholarship form.",
        affiliateOrganizationId: fixture.org.id,
        status: "PENDING",
      },
    });

    const gate = readBarrier();
    let release!: () => void;
    const committed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const attempts = await Promise.allSettled([0, 1].map((worker) =>
      withPostgresClient(harness, async (client) => {
        let first = true;
        const observed = client.$extends({
          query: {
            scholarshipApplication: {
              findMany: async ({ args, query }) => {
                const rows = await query(args);
                if (first) {
                  first = false;
                  await gate();
                  if (worker === 1) await committed;
                }
                return rows;
              },
            },
          },
        }) as unknown as PrismaClient;
        try {
          if (worker === 0) {
            return await state.context!.run(observed, () =>
              allocateCompTickets({
                eventId: fixture.event.id,
                eventSponsorId: fixture.sponsor.id,
                ticketTypeId: fixture.ticketTypeId,
                count: 1,
              }),
            );
          }
          return await state.context!.run(observed, () =>
            updateScholarshipStatus(application.id, "APPROVED", undefined, fixture.ticketTypeId),
          );
        } finally {
          if (worker === 0) release();
        }
      }),
    ));

    const fulfilled = attempts.filter((result) => result.status === "fulfilled");
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    await withPostgresClient(harness, async (fresh) => {
      const seats = await fresh.sponsorCompTicket.count({
        where: { eventSponsorId: fixture.sponsor.id, status: { not: "REVOKED" } },
      });
      const approved = await fresh.scholarshipApplication.count({
        where: { affiliateOrganizationId: fixture.org.id, status: "APPROVED" },
      });
      expect(seats + approved).toBe(1);
      const dashboard = await state.context!.run(fresh, () => getCompTicketUsage(fixture.sponsor.id));
      expect(dashboard.used).toBe(1);
      expect(dashboard.remaining).toBe(0);
    });
  }));
}, { runChild: createSetsidPostgresRunner() });
