/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Unit tests for EventBrite bulk import (#1142): normalize, dedupe,
 * dry-run/live posture, and production host guard. No network, no DB.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  PRODUCTION_HOST_MARKER,
  applyImport,
  assertLiveImportAllowed,
  buildExistingRegistrationIndex,
  decideDedupe,
  formatImportSummary,
  isForbiddenProductionHost,
  normalizeAttendee,
  normalizeAttendees,
  planImport,
  recordCreatedInIndex,
  resolveDryRunMode,
  resolveImportForce,
  resolveTicketTypeId,
  summarizeActions,
  type EventbriteAttendee,
} from "../../src/lib/eventbrite";

type FixtureShape = {
  attendees: EventbriteAttendee[];
  orders?: { id: string; costs?: { gross?: { value: number } } }[];
};

const PROD_URL = `postgresql://user:pass@${PRODUCTION_HOST_MARKER}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const DEV_URL =
  "postgresql://user:pass@ep-dev-branch-xxxxx.us-east-1.aws.neon.tech/neondb?sslmode=require";

const FIXTURE_PATH = resolve(
  process.cwd(),
  "prisma/seed-data/eventbrite-attendees.fixture.json",
);

function loadFixture(): FixtureShape {
  return JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as FixtureShape;
}

const TICKET_TYPES = [
  {
    id: "tt-ga",
    name: "General Admission",
    eventbriteTicketClassId: "tc-ga",
  },
  {
    id: "tt-comp",
    name: "Comp",
    eventbriteTicketClassId: "tc-comp",
  },
];

describe("eventbrite normalize", () => {
  it("normalizes email, profile, barcode, paid amount, and answers", () => {
    const fixture = loadFixture();
    const ada = fixture.attendees.find((a) => a.id === "att-1001")!;
    const order = fixture.orders?.find((o) => o.id === "ord-1001") ?? null;
    const row = normalizeAttendee(ada, order as never);
    expect(row).not.toBeNull();
    expect(row!.email).toBe("ada@example.com");
    expect(row!.firstName).toBe("Ada");
    expect(row!.lastName).toBe("Lovelace");
    expect(row!.eventbriteAttendeeId).toBe("att-1001");
    expect(row!.eventbriteOrderId).toBe("ord-1001");
    expect(row!.eventbriteBarcode).toBe("EB-BARCODE-1001");
    expect(row!.eventbriteTicketClassId).toBe("tc-ga");
    expect(row!.paidAmountCents).toBe(19900);
    expect(row!.checkedIn).toBe(true);
    expect(row!.checkInAt).toBeInstanceOf(Date);
    expect(row!.answers).toHaveLength(2);
    expect(row!.answers[0].questionLabel).toBe("T-shirt size");
    expect(row!.answers[0].value).toBe("M");
  });

  it("returns null when email is missing", () => {
    const fixture = loadFixture();
    const noEmail = fixture.attendees.find((a) => a.id === "att-1004")!;
    expect(normalizeAttendee(noEmail)).toBeNull();
  });

  it("counts missing-email skips in batch normalize", () => {
    const fixture = loadFixture();
    const { normalized, skippedMissingEmail } = normalizeAttendees(
      fixture.attendees,
    );
    expect(skippedMissingEmail).toBe(1);
    expect(normalized.every((n) => n.email)).toBe(true);
  });

  it("resolves ticket type by eventbriteTicketClassId then name", () => {
    const byId = resolveTicketTypeId(
      {
        eventbriteAttendeeId: "x",
        eventbriteOrderId: null,
        eventbriteBarcode: null,
        eventbriteTicketClassId: "tc-ga",
        ticketClassName: "Other Name",
        email: "a@example.com",
        firstName: "A",
        lastName: "B",
        organization: null,
        jobTitle: null,
        phone: null,
        checkedIn: false,
        checkInAt: null,
        cancelled: false,
        refunded: false,
        paidAmountCents: null,
        answers: [],
      },
      TICKET_TYPES,
    );
    expect(byId).toBe("tt-ga");

    const byName = resolveTicketTypeId(
      {
        eventbriteAttendeeId: "y",
        eventbriteOrderId: null,
        eventbriteBarcode: null,
        eventbriteTicketClassId: "tc-unknown",
        ticketClassName: "general admission",
        email: "b@example.com",
        firstName: "B",
        lastName: "C",
        organization: null,
        jobTitle: null,
        phone: null,
        checkedIn: false,
        checkInAt: null,
        cancelled: false,
        refunded: false,
        paidAmountCents: null,
        answers: [],
      },
      TICKET_TYPES,
    );
    expect(byName).toBe("tt-ga");
  });
});

describe("eventbrite dedupe", () => {
  it("skips by eventbriteAttendeeId first", () => {
    const index = buildExistingRegistrationIndex([
      {
        id: "reg-1",
        email: "other@example.com",
        eventbriteAttendeeId: "att-1001",
      },
    ]);
    const decision = decideDedupe(
      {
        eventbriteAttendeeId: "att-1001",
        eventbriteOrderId: null,
        eventbriteBarcode: null,
        eventbriteTicketClassId: null,
        ticketClassName: null,
        email: "ada@example.com",
        firstName: "Ada",
        lastName: "Lovelace",
        organization: null,
        jobTitle: null,
        phone: null,
        checkedIn: false,
        checkInAt: null,
        cancelled: false,
        refunded: false,
        paidAmountCents: null,
        answers: [],
      },
      index,
    );
    expect(decision.skip).toBe(true);
    expect(decision.reason).toBe("eventbriteAttendeeId");
    expect(decision.existingRegistrationId).toBe("reg-1");
  });

  it("skips by email+event when EB id is new", () => {
    const index = buildExistingRegistrationIndex([
      {
        id: "reg-2",
        email: "Ada@Example.com",
        eventbriteAttendeeId: null,
      },
    ]);
    const decision = decideDedupe(
      {
        eventbriteAttendeeId: "att-new",
        eventbriteOrderId: null,
        eventbriteBarcode: null,
        eventbriteTicketClassId: null,
        ticketClassName: null,
        email: "ada@example.com",
        firstName: "Ada",
        lastName: "Lovelace",
        organization: null,
        jobTitle: null,
        phone: null,
        checkedIn: false,
        checkInAt: null,
        cancelled: false,
        refunded: false,
        paidAmountCents: null,
        answers: [],
      },
      index,
    );
    expect(decision.skip).toBe(true);
    expect(decision.reason).toBe("email+event");
  });

  it("allows create when neither key matches", () => {
    const index = buildExistingRegistrationIndex([]);
    const decision = decideDedupe(
      {
        eventbriteAttendeeId: "att-new",
        eventbriteOrderId: null,
        eventbriteBarcode: null,
        eventbriteTicketClassId: null,
        ticketClassName: null,
        email: "new@example.com",
        firstName: "New",
        lastName: "Person",
        organization: null,
        jobTitle: null,
        phone: null,
        checkedIn: false,
        checkInAt: null,
        cancelled: false,
        refunded: false,
        paidAmountCents: null,
        answers: [],
      },
      index,
    );
    expect(decision.skip).toBe(false);
    expect(decision.reason).toBeNull();
  });

  it("is idempotent across a re-plan after recording creates", () => {
    const fixture = loadFixture();
    const index = buildExistingRegistrationIndex([]);
    const { normalized } = normalizeAttendees(fixture.attendees);
    const first = normalized[0];
    expect(decideDedupe(first, index).skip).toBe(false);
    recordCreatedInIndex(index, first, "reg-created");
    expect(decideDedupe(first, index).skip).toBe(true);
    expect(decideDedupe(first, index).reason).toBe("eventbriteAttendeeId");
  });
});

describe("eventbrite planImport + dry-run apply", () => {
  it("plans create/skip/error correctly against the fixture", () => {
    const fixture = loadFixture();
    const planned = planImport({
      attendees: fixture.attendees,
      existingRegistrations: [],
      ticketTypes: TICKET_TYPES,
      skipCancelled: true,
    });

    const kinds = planned.actions.map((a) => a.kind);
    // att-1001 create, att-1002 create, att-1003 skip cancelled,
    // att-1004 missing email (not in actions), att-1005 error unmapped
    expect(planned.skippedMissingEmail).toBe(1);
    expect(kinds.filter((k) => k === "create")).toHaveLength(2);
    expect(kinds.filter((k) => k === "skip")).toHaveLength(1);
    expect(kinds.filter((k) => k === "error")).toHaveLength(1);

    const summary = summarizeActions(planned.actions, true);
    expect(summary.created).toBe(2);
    expect(summary.skipped).toBe(1);
    expect(summary.errors).toBe(1);
    expect(summary.dryRun).toBe(true);
  });

  it("re-running plan against prior creates yields only skips (idempotent)", () => {
    const fixture = loadFixture();
    const first = planImport({
      attendees: fixture.attendees,
      existingRegistrations: [],
      ticketTypes: TICKET_TYPES,
    });
    const createdIds = first.actions
      .filter((a) => a.kind === "create")
      .map((a) => a.attendee);

    const existing = createdIds.map((a, i) => ({
      id: `reg-${i}`,
      email: a.email,
      eventbriteAttendeeId: a.eventbriteAttendeeId,
    }));

    const second = planImport({
      attendees: fixture.attendees,
      existingRegistrations: existing,
      ticketTypes: TICKET_TYPES,
    });
    expect(second.actions.every((a) => a.kind !== "create")).toBe(true);
    expect(
      second.actions.filter((a) => a.reason?.startsWith("duplicate:")).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("dry-run apply never calls the writer", async () => {
    const fixture = loadFixture();
    const planned = planImport({
      attendees: fixture.attendees,
      existingRegistrations: [],
      ticketTypes: TICKET_TYPES,
    });
    const writer = {
      createRegistration: vi.fn(async () => ({ id: "should-not-run" })),
    };
    const summary = await applyImport({
      eventId: "evt-1",
      actions: planned.actions,
      questions: [],
      dryRun: true,
      writer,
    });
    expect(writer.createRegistration).not.toHaveBeenCalled();
    expect(summary.dryRun).toBe(true);
    expect(summary.created).toBe(2);
    expect(formatImportSummary(summary)).toMatch(/DRY-RUN/);
  });

  it("live apply calls writer once per create with resolved clerkUserId", async () => {
    const fixture = loadFixture();
    const planned = planImport({
      attendees: fixture.attendees,
      existingRegistrations: [],
      ticketTypes: TICKET_TYPES,
    });
    const writer = {
      createRegistration: vi.fn(async () => ({ id: "reg-new" })),
    };
    const resolveClerkUser = vi.fn(async (attendee: { email: string }) => ({
      clerkUserId: `user_for_${attendee.email}`,
      outcome: "created" as const,
    }));
    const summary = await applyImport({
      eventId: "evt-1",
      actions: planned.actions,
      questions: [{ id: "q1", label: "T-shirt size" }],
      dryRun: false,
      writer,
      resolveClerkUser,
    });
    expect(writer.createRegistration).toHaveBeenCalledTimes(2);
    expect(resolveClerkUser).toHaveBeenCalledTimes(2);
    expect(summary.dryRun).toBe(false);
    expect(summary.created).toBe(2);
    const calls = writer.createRegistration.mock.calls as unknown as Array<
      [{ clerkUserId: string }]
    >;
    expect(calls.length).toBe(2);
    for (const [args] of calls) {
      expect(args.clerkUserId).toMatch(/^user_for_/);
    }
  });

  it("dry-run apply never calls resolveClerkUser (live path) but may planClerkUser", async () => {
    const fixture = loadFixture();
    const planned = planImport({
      attendees: fixture.attendees,
      existingRegistrations: [],
      ticketTypes: TICKET_TYPES,
    });
    const writer = {
      createRegistration: vi.fn(async () => ({ id: "nope" })),
    };
    const resolveClerkUser = vi.fn(async () => ({
      clerkUserId: "user_should_not_run",
      outcome: "created" as const,
    }));
    const planClerkUser = vi.fn(async () => ({
      clerkUserId: null,
      outcome: "would-create" as const,
    }));
    const summary = await applyImport({
      eventId: "evt-1",
      actions: planned.actions,
      questions: [],
      dryRun: true,
      writer,
      resolveClerkUser,
      planClerkUser,
    });
    expect(writer.createRegistration).not.toHaveBeenCalled();
    expect(resolveClerkUser).not.toHaveBeenCalled();
    expect(planClerkUser).toHaveBeenCalledTimes(2);
    expect(summary.created).toBe(2);
    expect(formatImportSummary(summary)).toMatch(/clerk=would-create/);
  });

  it("live apply without resolveClerkUser errors each create", async () => {
    const fixture = loadFixture();
    const planned = planImport({
      attendees: fixture.attendees,
      existingRegistrations: [],
      ticketTypes: TICKET_TYPES,
    });
    const createCount = planned.actions.filter((a) => a.kind === "create").length;
    const planErrorCount = planned.actions.filter((a) => a.kind === "error").length;
    const writer = {
      createRegistration: vi.fn(async () => ({ id: "nope" })),
    };
    const summary = await applyImport({
      eventId: "evt-1",
      actions: planned.actions,
      questions: [],
      dryRun: false,
      writer,
    });
    expect(writer.createRegistration).not.toHaveBeenCalled();
    // Each planned create becomes an apply error; plan-time errors still count.
    expect(summary.errors).toBe(createCount + planErrorCount);
    expect(summary.created).toBe(0);
  });
});

describe("eventbrite dry-run / live CLI posture", () => {
  it("defaults to dry-run when neither flag is set", () => {
    expect(resolveDryRunMode([])).toEqual({
      dryRun: true,
      explicit: "default-dry-run",
    });
  });

  it("honors --dry-run and --live", () => {
    expect(resolveDryRunMode(["--dry-run"]).dryRun).toBe(true);
    expect(resolveDryRunMode(["--live"]).dryRun).toBe(false);
  });

  it("rejects both --live and --dry-run", () => {
    expect(() => resolveDryRunMode(["--live", "--dry-run"])).toThrow(
      /only one of/,
    );
  });
});

describe("eventbrite production host guard", () => {
  it("uses the same production host marker as seed-demo", () => {
    expect(PRODUCTION_HOST_MARKER).toBe("ep-noisy-wildflower-amb4t05z");
  });

  it("refuses prod host without force", () => {
    expect(isForbiddenProductionHost(PROD_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(PROD_URL, "0")).toBe(true);
  });

  it("allows prod only when force=1", () => {
    expect(isForbiddenProductionHost(PROD_URL, "1")).toBe(false);
  });

  it("allows non-prod hosts", () => {
    expect(isForbiddenProductionHost(DEV_URL, undefined)).toBe(false);
  });

  it("resolveImportForce prefers IMPORT_FORCE over SEED_FORCE", () => {
    expect(resolveImportForce({ IMPORT_FORCE: "1", SEED_FORCE: "0" })).toBe(
      "1",
    );
    expect(resolveImportForce({ SEED_FORCE: "1" })).toBe("1");
  });

  it("assertLiveImportAllowed is a no-op for dry-run on prod", () => {
    const exitFn = vi.fn();
    assertLiveImportAllowed({
      dryRun: true,
      databaseUrl: PROD_URL,
      force: undefined,
      exitFn,
    });
    expect(exitFn).not.toHaveBeenCalled();
  });

  it("assertLiveImportAllowed exits(1) for live on prod without force", () => {
    const exitFn = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    assertLiveImportAllowed({
      dryRun: false,
      databaseUrl: PROD_URL,
      force: undefined,
      exitFn,
    });
    expect(exitFn).toHaveBeenCalledWith(1);
    err.mockRestore();
  });

  it("assertLiveImportAllowed allows live on non-prod", () => {
    const exitFn = vi.fn();
    assertLiveImportAllowed({
      dryRun: false,
      databaseUrl: DEV_URL,
      force: undefined,
      exitFn,
    });
    expect(exitFn).not.toHaveBeenCalled();
  });

  it("assertLiveImportAllowed allows live on prod when force=1", () => {
    const exitFn = vi.fn();
    assertLiveImportAllowed({
      dryRun: false,
      databaseUrl: PROD_URL,
      force: "1",
      exitFn,
    });
    expect(exitFn).not.toHaveBeenCalled();
  });
});
