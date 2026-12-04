/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type * as BotProtection from "@/lib/bot-protection";
import type * as DemoModeGuard from "@/lib/demo-mode-guard";
import type * as TestModeServer from "@/lib/test-mode-server";
import type * as MarketingAttributionServer from "@/lib/marketing-attribution-server";
import type * as RegistrationClaim from "@/lib/registration-claim";
import type * as RegistrationVerifyServer from "@/lib/registration-verify-server";
import type * as SponsorConsentServer from "@/lib/sponsor-consent-server";
import type * as CommunityOptIn from "@/lib/community-opt-in";
import type * as CrmContactSpine from "@/lib/crm/contact-spine";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  quote: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: mocks.transaction,
    event: { findUnique: vi.fn().mockResolvedValue({ externalTicketUrl: null, name: "Test event" }) },
    ticketType: { findFirst: mocks.quote },
    ticketOrder: { findUnique: vi.fn().mockResolvedValue(null) },
    groupOrder: { findUnique: vi.fn().mockResolvedValue(null) },
    registration: { findUnique: vi.fn().mockResolvedValue(null) },
  },
}));
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/bot-protection", async (importOriginal) => ({
  ...await importOriginal<typeof BotProtection>(),
  assertNotBot: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock("@/lib/demo-mode-guard", async (importOriginal) => ({
  ...await importOriginal<typeof DemoModeGuard>(),
  assertNotDemoEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/test-mode-server", async (importOriginal) => ({
  ...await importOriginal<typeof TestModeServer>(),
  getCurrentUserOrTestIdentity: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/marketing-attribution-server", async (importOriginal) => ({
  ...await importOriginal<typeof MarketingAttributionServer>(),
  registrationAttributionData: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/registration-claim", async (importOriginal) => ({
  ...await importOriginal<typeof RegistrationClaim>(),
  claimImportedRegistrationsForCurrentUser: vi.fn(),
}));
vi.mock("@/lib/registration-verify-server", async (importOriginal) => ({
  ...await importOriginal<typeof RegistrationVerifyServer>(),
  issueAndSendContactVerification: vi.fn(),
}));
vi.mock("@/lib/sponsor-consent-server", async (importOriginal) => ({
  ...await importOriginal<typeof SponsorConsentServer>(),
  captureSponsorConsentAfterRegistration: vi.fn(),
  loadEventSponsorTierScope: vi.fn().mockResolvedValue("all"),
  resolveConsentSourceIp: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/community-opt-in", async (importOriginal) => ({
  ...await importOriginal<typeof CommunityOptIn>(),
  captureCommunityOptInAfterRegistration: vi.fn(),
}));
vi.mock("@/lib/crm/contact-spine", async (importOriginal) => ({
  ...await importOriginal<typeof CrmContactSpine>(),
  linkPublicRegistrationToCrmSafe: vi.fn(),
  linkGroupOrderRegistrationsToCrmSafe: vi.fn(),
}));

import { createRegistration, requestInvoiceRegistration } from "@/app/(public)/events/[eventSlug]/register/actions";
import { createGroupOrder } from "@/app/(public)/events/[eventSlug]/register/group/actions";

const starts = new Date("2026-11-30T12:00:00.000Z");
const ends = new Date("2026-11-30T13:00:00.000Z");
const input = {
  eventId: "event-523",
  ticketTypeId: "ticket-523",
  firstName: "Test",
  lastName: "Buyer",
  email: "buyer@example.com",
  termsAccepted: true,
  termsDocumentUpdatedAt: "template",
};
const billing = {
  requestKey: "sale-window-request-523",
  billingCompany: "Example company",
  billingContactName: "Test Buyer",
  billingEmail: "billing@example.com",
  billingAddress: "Example address",
};
const groupInput = {
  ...input,
  ...billing,
  eventSlug: "test-event",
  purchaserFirstName: input.firstName,
  purchaserLastName: input.lastName,
  purchaserEmail: input.email,
  quantity: 2,
  claimExpiryDays: 14,
};

type Row = Record<string, unknown>;
type Writes = Record<string, Row[]>;
let committed: Writes;
let ticket: Row;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubEnv("STRIPE_SECRET_KEY", "configured-for-unit-test");
  committed = {};
  ticket = {
    id: input.ticketTypeId,
    name: "Early bird",
    quantity: 20,
    tierGroup: null,
    saleStartsAt: starts,
    saleEndsAt: ends,
    event: { id: input.eventId, ticketSaleOpen: true, totalCapacity: null },
  };
  mocks.quote.mockResolvedValue({ price: 5000, name: "Early bird" });
  // Run the real inventory wrapper and core against a transaction double. Publish writes only on
  // callback success so rejected invoice/group orders must also leave no committed order or seat.
  mocks.transaction.mockImplementation(async (operation: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
    const pending: Writes = {};
    const insert = (model: string) => async ({ data }: { data: Row }) => {
      const rows = pending[model] ??= [];
      const row = { id: `${model}-${rows.length + 1}`, ...data };
      rows.push(row);
      return row;
    };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      ticketType: { findFirst: vi.fn().mockImplementation(async () => ticket) },
      registration: {
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        count: vi.fn().mockImplementation(async () => pending.registration?.length ?? 0),
        create: insert("registration"),
      },
      registrationQuestion: { findMany: vi.fn().mockResolvedValue([]) },
      organization: { findFirst: vi.fn().mockResolvedValue(null) },
      termsAcceptance: {
        create: insert("termsAcceptance"),
        createMany: async ({ data }: { data: Row[] }) => {
          pending.termsAcceptance = data;
          return { count: data.length };
        },
      },
      ticketOrder: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: async (args: { data: Row }) => ({
          ...await insert("ticketOrder")(args),
          invoice: { accessToken: "invoice-fixture" },
        }),
      },
      groupOrder: {
        create: insert("groupOrder"),
        update: vi.fn(),
      },
      groupSeat: { create: insert("groupSeat") },
    };
    const result = await operation(tx as unknown as Prisma.TransactionClient);
    committed = pending;
    return result;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const paths = [
  { name: "single", seats: 1, orders: 0, groups: 0, run: () => createRegistration(input) },
  { name: "invoice", seats: 1, orders: 1, groups: 0, run: () => requestInvoiceRegistration({ ...input, ...billing }) },
  { name: "group card", seats: 2, orders: 0, groups: 1, run: () => createGroupOrder({ ...groupInput, paymentMethod: "STRIPE" }) },
  { name: "group invoice", seats: 2, orders: 1, groups: 1, run: () => createGroupOrder({ ...groupInput, paymentMethod: "INVOICE" }) },
];

describe.each(paths)("$name standalone sale window (#523)", ({ run, seats, orders, groups }) => {
  it.each([
    ["before", new Date(starts.getTime() - 1)],
    ["after", new Date(ends.getTime() + 1)],
  ] as const)("rejects a direct ticket ID %s the window without committing inventory or orders", async (_, now) => {
    vi.setSystemTime(now);
    expect(await run()).toEqual({ error: "Ticket sales are not open for this ticket type" });
    expect(committed).toEqual({});
  });

  it.each([
    ["at start", starts],
    ["during", new Date("2026-11-30T12:30:00.000Z")],
    ["at end", ends],
  ] as const)("commits the expected seats and orders %s", async (_, now) => {
    vi.setSystemTime(now);
    const result = await run();
    expect(result.error).toBeUndefined();
    expect(result.data).toBeDefined();
    expect(committed.registration).toHaveLength(seats);
    expect(committed.termsAcceptance).toHaveLength(seats);
    expect(committed.ticketOrder ?? []).toHaveLength(orders);
    expect(committed.groupOrder ?? []).toHaveLength(groups);
    expect(committed.groupSeat ?? []).toHaveLength(groups ? seats : 0);
    for (const row of committed.registration) {
      expect(row).toMatchObject({ eventId: input.eventId, ticketTypeId: input.ticketTypeId, status: "PENDING" });
      expect(row.inventoryExpiresAt).toBeInstanceOf(Date);
    }
  });

  it("rejects when the window closes after the action starts but before its transaction", async () => {
    vi.setSystemTime(ends);
    const runTransaction = mocks.transaction.getMockImplementation();
    expect(runTransaction).toBeDefined();
    mocks.transaction.mockImplementationOnce(async (...args) => {
      vi.setSystemTime(new Date(ends.getTime() + 1));
      return runTransaction!(...args);
    });

    expect(await run()).toEqual({
      error: "Ticket sales are not open for this ticket type",
    });
    expect(committed).toEqual({});
  });

  it("rechecks the window when a serialization retry starts after closing", async () => {
    vi.setSystemTime(ends);
    const runTransaction = mocks.transaction.getMockImplementation();
    expect(runTransaction).toBeDefined();
    let attempt = 0;
    mocks.transaction.mockImplementation(async (...args) => {
      attempt += 1;
      const result = await runTransaction!(...args);
      if (attempt === 1) {
        committed = {};
        vi.setSystemTime(new Date(ends.getTime() + 1));
        throw { code: "P2034" };
      }
      return result;
    });

    const result = run();
    await vi.advanceTimersByTimeAsync(20);
    expect(await result).toEqual({
      error: "Ticket sales are not open for this ticket type",
    });
    expect(mocks.transaction).toHaveBeenCalledTimes(2);
    expect(committed).toEqual({});
  });
});


describe("unpaid order inventory deadline (#524)", () => {
  it.each(paths.filter(({ name }) => name !== "single"))("bounds $name holds to one hour while keeping invoice terms separate", async ({ run, orders }) => {
    vi.setSystemTime(starts);
    expect((await run()).error).toBeUndefined();
    for (const row of committed.registration) {
      expect(row.inventoryExpiresAt).toEqual(new Date(starts.getTime() + 60 * 60 * 1000));
    }
    if (orders) {
      expect(committed.ticketOrder[0].dueAt).toEqual(new Date(starts.getTime() + 30 * 24 * 60 * 60 * 1000));
    }
  });
});


describe("unpaid order reservation attempts (#524)", () => {
  it.each(paths.filter(({ name }) => name !== "single"))("refreshes $name inventory time on a serialization retry", async ({ run }) => {
    vi.setSystemTime(starts);
    const runTransaction = mocks.transaction.getMockImplementation()!;
    let attempts = 0;
    mocks.transaction.mockImplementation(async (...args) => {
      const result = await runTransaction(...args);
      if (++attempts === 1) {
        committed = {};
        vi.setSystemTime(new Date(starts.getTime() + 10 * 60 * 1000));
        throw { code: "P2034" };
      }
      return result;
    });
    const result = run();
    await vi.advanceTimersByTimeAsync(20);
    expect((await result).error).toBeUndefined();
    expect(attempts).toBe(2);
    const attemptTime = Date.now();
    for (const row of committed.registration) {
      expect((row.inventoryExpiresAt as Date).getTime()).toBe(attemptTime + 60 * 60 * 1000);
    }
  });
});
