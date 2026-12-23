/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import {
  createSetsidPostgresRunner,
  describeWithPostgres,
} from "../helpers/postgres-harness";
const state = vi.hoisted(() => ({
  db: undefined as PrismaClient | undefined,
  access: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  get prisma() {
    return state.db!;
  },
}));
vi.mock("@/lib/event-member", () => ({
  requireEventMemberAction: state.access,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import { saveSponsorInvoice } from "@/lib/crm/sponsor-invoice";
import { saveSponsorInvoiceAction } from "../../src/app/(admin)/organizer/events/[slug]/sponsorship/invoice-actions";

describeWithPostgres(
  "manual sponsor invoice tracking (#564)",
  (getDb) => {
    it("replays nullable columns and proves exact set/edit/clear history with unchanged payment and stage", async () => {
      const db = (state.db = getDb().client);
      const event = await db.event.create({
        data: {
          slug: "invoice-proof",
          name: "Invoice proof",
          startDate: new Date(),
          endDate: new Date(),
        },
      });
      const other = await db.event.create({
        data: {
          slug: "other-proof",
          name: "Other proof",
          startDate: new Date(),
          endDate: new Date(),
        },
      });
      const tier = await db.sponsorTier.create({
        data: {
          eventId: event.id,
          name: "Gold",
          price: 0,
          benefits: [],
          logoSize: "small",
        },
      });
      const company = await db.sponsor.create({
        data: {
          companyName: "Synthetic",
          contactName: "Synthetic",
          contactEmail: "proof@example.test",
        },
      });
      for (const paid of [false, true]) {
        // Deliberate disagreement catches any attempt to infer payment or stage.
        const pipelineStage = paid ? "PROPOSAL" : "PAID";
        const deal = await db.eventSponsor.create({
          data: {
            eventId: event.id,
            sponsorId: company.id,
            tierId: tier.id,
            paid,
            pipelineStage,
          },
        });
        expect(deal.invoiceSentDate).toBeNull();
        expect(deal.invoiceReference).toBeNull();
        state.access.mockResolvedValue({ clerkUserId: "synthetic-organizer" });
        const before = new Date();
        const steps = [
          {
            invoiceSentDate: "2024-02-29",
            invoiceReference: "  😀".trimStart().repeat(120),
          },
          { invoiceSentDate: "2026-12-17", invoiceReference: "  A  e\u0301  " },
          { invoiceSentDate: null, invoiceReference: null },
        ];
        for (const input of steps) {
          expect(
            await saveSponsorInvoiceAction(
              event.id,
              event.slug,
              deal.id,
              input,
            ),
          ).toEqual({ success: true });
          const stored = await db.eventSponsor.findUniqueOrThrow({
            where: { id: deal.id },
          });
          expect(stored.paid).toBe(paid);
          expect(stored.pipelineStage).toBe(pipelineStage);
          expect(stored.pipelineStageId).toBeNull();
          expect(
            stored.invoiceSentDate?.toISOString().slice(0, 10) ?? null,
          ).toBe(input.invoiceSentDate);
          expect(stored.invoiceReference).toBe(
            input.invoiceReference?.trim() ?? null,
          );
        }
        const activities = await db.crmActivity.findMany({
          where: { eventId: event.id, subjectId: deal.id },
          orderBy: { createdAt: "asc" },
        });
        expect(
          activities.map(
            ({
              kind,
              summary,
              actorClerkId,
              subjectKind,
              subjectKindKey,
              payload,
            }) => ({
              kind,
              summary,
              actorClerkId,
              subjectKind,
              subjectKindKey,
              payload,
            }),
          ),
        ).toEqual(
          steps.map((input, index) => ({
            kind: "invoice_sent",
            summary: [
              "Sponsor invoice sent recorded",
              "Sponsor invoice sent updated",
              "Sponsor invoice sent cleared",
            ][index],
            actorClerkId: "synthetic-organizer",
            subjectKind: "EVENT_SPONSOR",
            subjectKindKey: "event_sponsor",
            payload: {
              previousInvoiceSentDate:
                steps[index - 1]?.invoiceSentDate ?? null,
              previousInvoiceReference:
                steps[index - 1]?.invoiceReference?.trim() ?? null,
              invoiceSentDate: input.invoiceSentDate,
              invoiceReference: input.invoiceReference?.trim() ?? null,
            },
          })),
        );
        for (const activity of activities) {
          expect(activity.createdAt.getTime()).toBeGreaterThanOrEqual(
            before.getTime(),
          );
          expect(activity.createdAt.getTime()).toBeLessThanOrEqual(Date.now());
        }
        const count = await db.crmActivity.count();
        state.access.mockResolvedValue(null);
        expect(
          (
            await saveSponsorInvoiceAction(
              event.id,
              event.slug,
              deal.id,
              steps[0],
            )
          ).success,
        ).toBe(false);
        state.access.mockResolvedValue({ clerkUserId: "synthetic-organizer" });
        expect(
          (
            await saveSponsorInvoiceAction(
              other.id,
              other.slug,
              deal.id,
              steps[0],
            )
          ).success,
        ).toBe(false);
        for (const invoiceSentDate of [
          "2026-02-29",
          "2026-04-31",
          "2026-12-17T00:00:00Z",
        ])
          expect(
            (
              await saveSponsorInvoiceAction(event.id, event.slug, deal.id, {
                invoiceSentDate,
              })
            ).success,
          ).toBe(false);
        expect(
          (
            await saveSponsorInvoiceAction(event.id, event.slug, deal.id, {
              invoiceSentDate: "2026-12-17",
              invoiceReference: "😀".repeat(121),
            })
          ).success,
        ).toBe(false);
        expect(
          await db.eventSponsor.findUniqueOrThrow({ where: { id: deal.id } }),
        ).toMatchObject({
          invoiceSentDate: null,
          invoiceReference: null,
          paid,
          pipelineStage,
        });
        expect(await db.crmActivity.count()).toBe(count);
        state.db = db.$extends({
          query: {
            crmActivity: {
              create: async () => {
                throw new Error("synthetic audit failure");
              },
            },
          },
        }) as unknown as PrismaClient;
        await expect(
          saveSponsorInvoice(
            event.id,
            deal.id,
            "synthetic-organizer",
            steps[0],
          ),
        ).rejects.toThrow("synthetic audit failure");
        state.db = db;
        expect(
          await db.eventSponsor.findUniqueOrThrow({ where: { id: deal.id } }),
        ).toMatchObject({
          invoiceSentDate: null,
          invoiceReference: null,
          paid,
          pipelineStage,
        });
        expect(await db.crmActivity.count()).toBe(count);
      }
      const columns = await db.$queryRaw<
        Array<{ column_name: string; data_type: string; is_nullable: string }>
      >`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'EventSponsor' AND column_name IN ('invoiceSentDate', 'invoiceReference') ORDER BY column_name`;
      expect(columns).toEqual([
        {
          column_name: "invoiceReference",
          data_type: "text",
          is_nullable: "YES",
        },
        {
          column_name: "invoiceSentDate",
          data_type: "date",
          is_nullable: "YES",
        },
      ]);
    });
  },
  { runChild: createSetsidPostgresRunner() },
);
