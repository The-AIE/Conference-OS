/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1446 — per-attendee EventBrite import writes are atomic.
 *
 * In-memory Prisma stand-in: writes on the interactive-transaction client
 * (`tx`) land in a working copy that commits only if the callback returns.
 * Writes on the outer client commit immediately and survive a later throw —
 * the same split real Prisma uses. Removing `$transaction` from
 * `createPrismaWriter` makes the rollback test go red (non-vacuity).
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyImport,
  createPrismaWriter,
  normalizeAttendee,
  planImport,
  type EventbriteAttendee,
} from "../../src/lib/eventbrite";

import { randomBytes } from 'node:crypto';
import { openRegistrationAnswerValue } from '@/lib/registration-answer-encryption';
afterEach(() => vi.unstubAllEnvs());

type RegistrationRow = {
  id: string;
  eventbriteAttendeeId: string | null;
  email: string;
  ticketTypeId: string;
  clerkUserId: string;
};

type AnswerRow = {
  id: string;
  registrationId: string;
  questionId: string;
  value: unknown;
};

type Store = {
  registrations: RegistrationRow[];
  answers: AnswerRow[];
  ticketSoldById: Map<string, number>;
};

type FailOn = "answer" | "ticket" | null;

function cloneStore(store: Store): Store {
  return {
    registrations: store.registrations.map((row) => ({ ...row })),
    answers: store.answers.map((row) => ({ ...row })),
    ticketSoldById: new Map(store.ticketSoldById),
  };
}

function commitStore(from: Store, to: Store): void {
  to.registrations.splice(0, to.registrations.length, ...from.registrations);
  to.answers.splice(0, to.answers.length, ...from.answers);
  to.ticketSoldById.clear();
  for (const [id, sold] of from.ticketSoldById) {
    to.ticketSoldById.set(id, sold);
  }
}

function createHarness(options?: { failOn?: FailOn; ticketTypeId?: string }) {
  let failOn: FailOn = options?.failOn ?? null;
  const ticketTypeId = options?.ticketTypeId ?? "tt-ga";
  let seq = 0;
  const committed: Store = {
    registrations: [],
    answers: [],
    ticketSoldById: new Map([[ticketTypeId, 0]]),
  };

  function models(store: Store) {
    return {
      registration: {
        async create(args: {
          data: {
            eventbriteAttendeeId?: string | null;
            email: string;
            ticketTypeId: string;
            clerkUserId: string;
          };
          select?: { id?: boolean };
        }) {
          seq += 1;
          const row: RegistrationRow = {
            id: `reg-${seq}`,
            eventbriteAttendeeId: args.data.eventbriteAttendeeId ?? null,
            email: args.data.email,
            ticketTypeId: args.data.ticketTypeId,
            clerkUserId: args.data.clerkUserId,
          };
          store.registrations.push(row);
          return { id: row.id };
        },
      },
      registrationAnswer: {
        async upsert(args: {
          where: {
            registrationId_questionId: {
              registrationId: string;
              questionId: string;
            };
          };
          create: {
            registrationId: string;
            questionId: string;
            value: unknown;
          };
          update: { value: unknown };
        }) {
          if (failOn === "answer") {
            throw new Error("simulated answer upsert failure");
          }
          const key = args.where.registrationId_questionId;
          const existing = store.answers.find(
            (row) =>
              row.registrationId === key.registrationId &&
              row.questionId === key.questionId,
          );
          if (existing) {
            existing.value = args.update.value;
            return existing;
          }
          seq += 1;
          const row: AnswerRow = {
            id: `ans-${seq}`,
            registrationId: args.create.registrationId,
            questionId: args.create.questionId,
            value: args.create.value,
          };
          store.answers.push(row);
          return row;
        },
      },
      ticketType: {
        async update(args: {
          where: { id: string };
          data: { sold: { increment: number } };
        }) {
          if (failOn === "ticket") {
            throw new Error("simulated ticket update failure");
          }
          const current = store.ticketSoldById.get(args.where.id) ?? 0;
          store.ticketSoldById.set(
            args.where.id,
            current + args.data.sold.increment,
          );
          return {
            id: args.where.id,
            sold: store.ticketSoldById.get(args.where.id),
          };
        },
      },
    };
  }

  const prisma = {
    ...models(committed),
    async $transaction<T>(fn: (tx: ReturnType<typeof models>) => Promise<T>) {
      const working = cloneStore(committed);
      const result = await fn(models(working));
      commitStore(working, committed);
      return result;
    },
  };

  return {
    prisma: prisma as unknown as PrismaClient,
    store: committed,
    setFailOn(next: FailOn) {
      failOn = next;
    },
  };
}

const RAW: EventbriteAttendee = {
  id: "att-atomic-1",
  ticket_class_id: "tc-ga",
  ticket_class_name: "General Admission",
  profile: {
    email: "ada@example.com",
    first_name: "Ada",
    last_name: "Lovelace",
    company: "Analytical Engines",
    job_title: "Mathematician",
  },
  answers: [{ question: "T-shirt size", answer: "M" }],
  barcodes: [{ barcode: "EB-ATOMIC-1" }],
  cancelled: false,
  refunded: false,
  checked_in: false,
};

const RAW_B: EventbriteAttendee = {
  ...RAW,
  id: "att-atomic-2",
  profile: {
    ...RAW.profile,
    email: "grace@example.com",
    first_name: "Grace",
    last_name: "Hopper",
  },
  barcodes: [{ barcode: "EB-ATOMIC-2" }],
};

const TICKET_TYPES = [
  {
    id: "tt-ga",
    name: "General Admission",
    eventbriteTicketClassId: "tc-ga",
  },
];

const QUESTIONS = [{ id: "q-shirt", label: "T-shirt size" }];

function questionIdsByLabel() {
  return new Map([["t-shirt size", "q-shirt"]]);
}

function writeInput(raw: EventbriteAttendee = RAW) {
  const attendee = normalizeAttendee(raw);
  if (!attendee) throw new Error("expected normalized attendee");
  return {
    eventId: "evt-1",
    ticketTypeId: "tt-ga",
    attendee,
    clerkUserId: `user_${attendee.email}`,
    questionIdsByLabel: questionIdsByLabel(),
  };
}

describe("eventbrite per-attendee write atomicity (#1446)", () => {
  it("failure during answer upsert leaves no Registration row for that attendee", async () => {
    const { prisma, store } = createHarness({ failOn: "answer" });
    const writer = createPrismaWriter(prisma);

    await expect(writer.createRegistration(writeInput())).rejects.toThrow(
      /simulated answer upsert failure/,
    );

    expect(store.registrations).toEqual([]);
    expect(store.answers).toEqual([]);
    expect(store.ticketSoldById.get("tt-ga")).toBe(0);
  });

  it("failure during ticket update leaves no Registration row for that attendee", async () => {
    const { prisma, store } = createHarness({ failOn: "ticket" });
    const writer = createPrismaWriter(prisma);

    await expect(writer.createRegistration(writeInput())).rejects.toThrow(
      /simulated ticket update failure/,
    );

    expect(store.registrations).toEqual([]);
    expect(store.answers).toEqual([]);
    expect(store.ticketSoldById.get("tt-ga")).toBe(0);
  });

  it("retry after a mid-attendee failure fully imports the attendee", async () => {
    const harness = createHarness({ failOn: "answer" });
    const writer = createPrismaWriter(harness.prisma);
    const input = writeInput();

    await expect(writer.createRegistration(input)).rejects.toThrow(
      /simulated answer upsert failure/,
    );
    expect(harness.store.registrations).toHaveLength(0);

    harness.setFailOn(null);

    const created = await writer.createRegistration(input);
    expect(created.id).toMatch(/^reg-/);
    expect(harness.store.registrations).toHaveLength(1);
    expect(harness.store.registrations[0].eventbriteAttendeeId).toBe(
      "att-atomic-1",
    );
    expect(harness.store.registrations[0].email).toBe("ada@example.com");
    expect(harness.store.answers).toHaveLength(1);
    expect(harness.store.answers[0].questionId).toBe("q-shirt");
    expect(harness.store.answers[0].value).toBe("M");
    expect(harness.store.ticketSoldById.get("tt-ga")).toBe(1);
  });

  it("re-running over a complete attendee is a no-op (no duplicate, no double-count)", async () => {
    const { prisma, store } = createHarness();
    const inner = createPrismaWriter(prisma);
    let writerCalls = 0;
    const writer = {
      async createRegistration(
        input: Parameters<typeof inner.createRegistration>[0],
      ) {
        writerCalls += 1;
        return inner.createRegistration(input);
      },
    };

    const firstPlan = planImport({
      attendees: [RAW],
      existingRegistrations: [],
      ticketTypes: TICKET_TYPES,
    });
    expect(firstPlan.actions.map((a) => a.kind)).toEqual(["create"]);

    const first = await applyImport({
      eventId: "evt-1",
      actions: firstPlan.actions,
      questions: QUESTIONS,
      dryRun: false,
      writer,
      resolveClerkUser: async (attendee) => ({
        clerkUserId: `user_${attendee.email}`,
        outcome: "created",
      }),
    });
    expect(first.created).toBe(1);
    expect(first.errors).toBe(0);
    expect(writerCalls).toBe(1);
    expect(store.registrations).toHaveLength(1);
    expect(store.answers).toHaveLength(1);
    expect(store.ticketSoldById.get("tt-ga")).toBe(1);

    const replay = planImport({
      attendees: [RAW],
      existingRegistrations: store.registrations.map((row) => ({
        id: row.id,
        email: row.email,
        eventbriteAttendeeId: row.eventbriteAttendeeId,
      })),
      ticketTypes: TICKET_TYPES,
    });
    expect(replay.actions.every((a) => a.kind === "skip")).toBe(true);

    const second = await applyImport({
      eventId: "evt-1",
      actions: replay.actions,
      questions: QUESTIONS,
      dryRun: false,
      writer,
      resolveClerkUser: async (attendee) => ({
        clerkUserId: `user_${attendee.email}`,
        outcome: "created",
      }),
    });
    expect(second.created).toBe(0);
    expect(second.skipped).toBe(1);
    expect(second.errors).toBe(0);
    expect(writerCalls).toBe(1);
    expect(store.registrations).toHaveLength(1);
    expect(store.answers).toHaveLength(1);
    expect(store.ticketSoldById.get("tt-ga")).toBe(1);
  });

  it("a later attendee's failure does not roll back an earlier attendee (per-attendee tx, not one giant tx)", async () => {
    const harness = createHarness();
    const inner = createPrismaWriter(harness.prisma);
    let remainingCreates = 1;
    const writer = {
      async createRegistration(
        input: Parameters<typeof inner.createRegistration>[0],
      ) {
        if (remainingCreates <= 0) {
          harness.setFailOn("ticket");
        }
        remainingCreates -= 1;
        return inner.createRegistration(input);
      },
    };

    const planned = planImport({
      attendees: [RAW, RAW_B],
      existingRegistrations: [],
      ticketTypes: TICKET_TYPES,
    });
    expect(planned.actions.filter((a) => a.kind === "create")).toHaveLength(2);

    const summary = await applyImport({
      eventId: "evt-1",
      actions: planned.actions,
      questions: QUESTIONS,
      dryRun: false,
      writer,
      resolveClerkUser: async (attendee) => ({
        clerkUserId: `user_${attendee.email}`,
        outcome: "created",
      }),
    });

    expect(summary.created).toBe(1);
    expect(summary.errors).toBe(1);
    expect(harness.store.registrations).toHaveLength(1);
    expect(harness.store.registrations[0].eventbriteAttendeeId).toBe(
      "att-atomic-1",
    );
    expect(harness.store.answers).toHaveLength(1);
    expect(harness.store.ticketSoldById.get("tt-ga")).toBe(1);
  });

  it("import CLI delegates per-attendee writes to createPrismaWriter (no stray non-tx writes)", () => {
    const src = readFileSync(
      resolve(process.cwd(), "scripts/import-eventbrite-attendees.ts"),
      "utf8",
    );
    expect(src).toContain("createPrismaWriter(prisma)");
    expect(src).not.toMatch(/prisma\.registration\.create/);
    expect(src).not.toMatch(/prisma\.registrationAnswer/);
    expect(src).not.toMatch(/prisma\.ticketType\.update/);
  });
});

it('seals imported sensitive answers on both upsert branches (#534)', async () => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  const { prisma, store } = createHarness();
  const input = writeInput({ ...RAW, answers: [{ question: 'Dietary needs', answer: 'vegan' }, { question: 'Dietary needs', answer: 'kosher' }] });
  input.questionIdsByLabel = new Map([['dietary needs', 'q-diet']]);
  await createPrismaWriter(prisma).createRegistration(input);
  expect(store.answers).toHaveLength(1);
  expect(store.answers[0].value).toEqual({ sealed: expect.stringMatching(/^enc:v1:row:/) });
  expect(openRegistrationAnswerValue(store.answers[0].value, store.answers[0])).toBe('kosher');
});
it.each(['Dietary needs', 'T-shirt size'])('rolls back reserved-prefix import for %s (#534)', async label => {
  const { prisma, store } = createHarness();
  const input = writeInput({ ...RAW, answers: [{ question: label, answer: 'enc:v1:' + 'A'.repeat(60) }] });
  input.questionIdsByLabel = new Map([[label.toLowerCase(), 'q-1']]);
  await expect(createPrismaWriter(prisma).createRegistration(input)).rejects.toThrow('Registration answers must not begin with enc:v1:.');
  expect(store.answers).toEqual([]);
  expect(store.registrations).toEqual([]);
});

it('loads the Eventbrite CLI with the server-only encryption helper (#534)', () => {
  const run = spawnSync('npm', ['run', 'import:eventbrite', '--', '--help'], { encoding: 'utf8', timeout: 15000 });
  expect(run.status).toBe(0);
  expect(run.stderr).toContain('npm run import:eventbrite -- --event');
});
