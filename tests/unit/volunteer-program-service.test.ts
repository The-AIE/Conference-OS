/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

type JsonRecord = Record<string, unknown>;

type EventRow = {
  id: string;
  name: string;
  slug: string;
  startDate: Date;
  endDate: Date;
};

type ProgramRow = {
  id: string;
  eventId: string;
  enabled: boolean;
  signupOpen: boolean;
  deadline: Date | null;
  intro: string;
  eligibility: string;
  interests: unknown;
  benefits: unknown;
  waiverRequired: boolean;
  currentWaiverVersionId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type VersionRow = {
  id: string;
  eventId: string;
  version: number;
  text: string;
  textSha256: string;
  createdById: string;
  createdAt: Date;
  approvedAt: Date | null;
  approvedById: string | null;
};

type ProfileRow = {
  id: string;
  eventId: string;
  emailNormalized: string;
  email: string;
  name: string;
  phone: string | null;
  interests: string[];
  availability: string;
  skills: string;
  otherHelp: string;
  internalNotes: string;
  status: "INTERESTED" | "CONTACTED" | "APPROVED" | "DECLINED" | "WITHDRAWN";
  statusUpdatedAt: Date | null;
  statusUpdatedById: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type GrantRow = {
  id: string;
  profileId: string;
  benefitKey: string;
  labelSnapshot: string;
  conditionsSnapshot: string;
  status: "PENDING" | "FULFILLED";
  fulfilledAt: Date | null;
  fulfilledById: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type AcceptanceRow = {
  id: string;
  eventId: string;
  profileId: string;
  waiverVersionId: string;
  textSnapshot: string;
  textSha256: string;
  typedName: string;
  acceptedAt: Date;
};

const memory = vi.hoisted(() => {
  const state = {
    events: [] as EventRow[],
    programs: [] as ProgramRow[],
    versions: [] as VersionRow[],
    profiles: [] as ProfileRow[],
    grants: [] as GrantRow[],
    acceptances: [] as AcceptanceRow[],
  };
  const hooks = {
    emailLookupMisses: 0,
    grantLookupMisses: 0,
    profileCreateUntargeted: false,
    acceptanceCreateError: null as "unique" | "generic" | null,
    versionCreateConstraintName: false,
    forbidden: 0,
    nextError: {
      profileCreate: null as Error | null,
      profileUpdate: null as Error | null,
      grantCreate: null as Error | null,
      versionCreate: null as Error | null,
    },
  };

  function consumeNextError(
    slot: "profileCreate" | "profileUpdate" | "grantCreate" | "versionCreate",
  ): void {
    const error = hooks.nextError[slot];
    if (!error) return;
    hooks.nextError[slot] = null;
    throw error;
  }
  let seq = 0;
  let chain: Promise<void> = Promise.resolve();

  function nextId(): string {
    seq += 1;
    return `id_${seq}`;
  }

  function clone<T>(value: T): T {
    return structuredClone(value);
  }

  function uniqueError(target: string | string[]): Error {
    return Object.assign(new Error("Unique constraint failed"), {
      code: "P2002",
      meta: { target },
    });
  }

  function snapshot() {
    return {
      events: clone(state.events),
      programs: clone(state.programs),
      versions: clone(state.versions),
      profiles: clone(state.profiles),
      grants: clone(state.grants),
      acceptances: clone(state.acceptances),
    };
  }

  function restore(saved: ReturnType<typeof snapshot>): void {
    state.events = saved.events;
    state.programs = saved.programs;
    state.versions = saved.versions;
    state.profiles = saved.profiles;
    state.grants = saved.grants;
    state.acceptances = saved.acceptances;
  }

  function compare(a: unknown, b: unknown): number {
    if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
    if (typeof a === "number" && typeof b === "number") return a - b;
    return String(a).localeCompare(String(b));
  }

  function sortBy<T extends object>(rows: T[], orderBy: unknown): T[] {
    const keys = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
    return [...rows].sort((left, right) => {
      for (const key of keys) {
        const field = Object.keys(key as JsonRecord)[0]!;
        const direction = (key as JsonRecord)[field] === "desc" ? -1 : 1;
        const diff = compare(
          (left as JsonRecord)[field],
          (right as JsonRecord)[field],
        );
        if (diff !== 0) return diff * direction;
      }
      return 0;
    });
  }

  function matchesProfile(row: ProfileRow, where: JsonRecord): boolean {
    if (where.eventId && row.eventId !== where.eventId) return false;
    if (where.status && row.status !== where.status) return false;
    if (where.emailNormalized && row.emailNormalized !== where.emailNormalized) return false;
    const interests = where.interests as { has?: string } | undefined;
    if (interests?.has && !row.interests.includes(interests.has)) return false;
    const or = where.OR as JsonRecord[] | undefined;
    if (or) {
      const hit = or.some((clause) => {
        const name = clause.name as { contains?: string } | undefined;
        const email = clause.email as { contains?: string } | undefined;
        if (name?.contains && row.name.toLowerCase().includes(name.contains.toLowerCase())) {
          return true;
        }
        if (email?.contains && row.email.toLowerCase().includes(email.contains.toLowerCase())) {
          return true;
        }
        return false;
      });
      if (!hit) return false;
    }
    return true;
  }

  const tx = {
    event: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        clone(state.events.find((event) => event.id === where.id) ?? null),
    },
    volunteerProgram: {
      findUnique: async ({ where }: { where: { eventId: string } }) =>
        clone(state.programs.find((program) => program.eventId === where.eventId) ?? null),
      create: async ({ data }: { data: JsonRecord }) => {
        const now = new Date();
        const row: ProgramRow = {
          id: nextId(),
          eventId: String(data.eventId),
          enabled: Boolean(data.enabled),
          signupOpen: Boolean(data.signupOpen),
          deadline: (data.deadline as Date | null) ?? null,
          intro: String(data.intro ?? ""),
          eligibility: String(data.eligibility ?? ""),
          interests: clone(data.interests),
          benefits: clone(data.benefits),
          waiverRequired: Boolean(data.waiverRequired),
          currentWaiverVersionId: (data.currentWaiverVersionId as string | null) ?? null,
          createdAt: now,
          updatedAt: now,
        };
        state.programs.push(row);
        return clone(row);
      },
      update: async ({ where, data }: { where: { eventId: string }; data: JsonRecord }) => {
        const row = state.programs.find((program) => program.eventId === where.eventId);
        if (!row) throw new Error("program not found");
        Object.assign(row, clone(data), { updatedAt: new Date() });
        return clone(row);
      },
    },
    volunteerWaiverVersion: {
      findFirst: async ({ where, orderBy }: { where: JsonRecord; orderBy?: unknown }) => {
        let rows = state.versions.filter((version) => {
          if (where.eventId && version.eventId !== where.eventId) return false;
          if (where.id && version.id !== where.id) return false;
          return true;
        });
        rows = sortBy(rows, orderBy);
        return clone(rows[0] ?? null);
      },
      findMany: async ({ where, orderBy }: { where: { eventId: string }; orderBy?: unknown }) =>
        clone(
          sortBy(
            state.versions.filter((version) => version.eventId === where.eventId),
            orderBy,
          ),
        ),
      create: async ({ data }: { data: JsonRecord }) => {
        consumeNextError("versionCreate");
        if (hooks.versionCreateConstraintName) {
          hooks.versionCreateConstraintName = false;
          throw uniqueError("VolunteerWaiverVersion_eventId_version_key");
        }
        if (
          state.versions.some(
            (version) =>
              version.eventId === data.eventId && version.version === data.version,
          )
        ) {
          throw uniqueError(["eventId", "version"]);
        }
        const row: VersionRow = {
          id: nextId(),
          eventId: String(data.eventId),
          version: Number(data.version),
          text: String(data.text),
          textSha256: String(data.textSha256),
          createdById: String(data.createdById),
          createdAt: new Date(),
          approvedAt: (data.approvedAt as Date | null) ?? null,
          approvedById: (data.approvedById as string | null) ?? null,
        };
        state.versions.push(row);
        return clone(row);
      },
      updateMany: async ({ where, data }: { where: JsonRecord; data: JsonRecord }) => {
        const matches = state.versions.filter(
          (version) =>
            version.id === where.id &&
            version.eventId === where.eventId &&
            version.approvedAt === null,
        );
        for (const version of matches) {
          version.approvedAt = data.approvedAt as Date;
          version.approvedById = data.approvedById as string;
        }
        return { count: matches.length };
      },
    },
    volunteerProfile: {
      findFirst: async ({ where }: { where: JsonRecord }) => {
        if (where.emailNormalized && hooks.emailLookupMisses > 0) {
          hooks.emailLookupMisses -= 1;
          return null;
        }
        const row = state.profiles.find((profile) => matchesProfile(profile, where));
        return row ? { id: row.id } : null;
      },
      findUnique: async ({ where }: { where: { id_eventId: { id: string; eventId: string } } }) =>
        clone(
          state.profiles.find(
            (profile) =>
              profile.id === where.id_eventId.id &&
              profile.eventId === where.id_eventId.eventId,
          ) ?? null,
        ),
      create: async ({ data }: { data: JsonRecord }) => {
        consumeNextError("profileCreate");
        if (hooks.profileCreateUntargeted) {
          hooks.profileCreateUntargeted = false;
          throw Object.assign(new Error("Unique constraint failed"), {
            code: "P2002",
            meta: {},
          });
        }
        if (
          state.profiles.some(
            (profile) =>
              profile.eventId === data.eventId &&
              profile.emailNormalized === data.emailNormalized,
          )
        ) {
          throw uniqueError(["eventId", "emailNormalized"]);
        }
        const now = new Date();
        const row: ProfileRow = {
          id: nextId(),
          eventId: String(data.eventId),
          emailNormalized: String(data.emailNormalized),
          email: String(data.email),
          name: String(data.name),
          phone: (data.phone as string | null) ?? null,
          interests: clone((data.interests as string[]) ?? []),
          availability: String(data.availability ?? ""),
          skills: String(data.skills ?? ""),
          otherHelp: String(data.otherHelp ?? ""),
          internalNotes: String(data.internalNotes ?? ""),
          status: (data.status as ProfileRow["status"]) ?? "INTERESTED",
          statusUpdatedAt: (data.statusUpdatedAt as Date | null) ?? null,
          statusUpdatedById: (data.statusUpdatedById as string | null) ?? null,
          createdAt: now,
          updatedAt: now,
        };
        state.profiles.push(row);
        return clone(row);
      },
      update: async ({
        where,
        data,
      }: {
        where: { id_eventId: { id: string; eventId: string } };
        data: JsonRecord;
      }) => {
        const row = state.profiles.find(
          (profile) =>
            profile.id === where.id_eventId.id &&
            profile.eventId === where.id_eventId.eventId,
        );
        if (!row) throw new Error("profile not found");
        consumeNextError("profileUpdate");
        if (
          data.emailNormalized &&
          state.profiles.some(
            (profile) =>
              profile.id !== row.id &&
              profile.eventId === row.eventId &&
              profile.emailNormalized === data.emailNormalized,
          )
        ) {
          throw uniqueError("VolunteerProfile_eventId_emailNormalized_key");
        }
        Object.assign(row, clone(data), { updatedAt: new Date() });
        return clone(row);
      },
      findMany: async ({
        where,
        orderBy,
        skip,
        take,
      }: {
        where: JsonRecord;
        orderBy?: unknown;
        skip?: number;
        take?: number;
      }) => {
        const rows = sortBy(
          state.profiles.filter((profile) => matchesProfile(profile, where)),
          orderBy,
        );
        return clone(rows.slice(skip ?? 0, take === undefined ? undefined : (skip ?? 0) + take));
      },
      count: async ({ where }: { where: JsonRecord }) =>
        state.profiles.filter((profile) => matchesProfile(profile, where)).length,
    },
    volunteerWaiverAcceptance: {
      create: async ({ data }: { data: JsonRecord }) => {
        if (hooks.acceptanceCreateError === "unique") {
          hooks.acceptanceCreateError = null;
          throw uniqueError(["profileId", "waiverVersionId"]);
        }
        if (hooks.acceptanceCreateError === "generic") {
          hooks.acceptanceCreateError = null;
          throw new Error("induced acceptance failure");
        }
        const row: AcceptanceRow = {
          id: nextId(),
          eventId: String(data.eventId),
          profileId: String(data.profileId),
          waiverVersionId: String(data.waiverVersionId),
          textSnapshot: String(data.textSnapshot),
          textSha256: String(data.textSha256),
          typedName: String(data.typedName),
          acceptedAt: (data.acceptedAt as Date) ?? new Date(),
        };
        state.acceptances.push(row);
        return clone(row);
      },
      count: async ({ where }: { where: { profileId: string; eventId: string } }) =>
        state.acceptances.filter(
          (acceptance) =>
            acceptance.profileId === where.profileId && acceptance.eventId === where.eventId,
        ).length,
      findMany: async ({
        where,
        orderBy,
      }: {
        where: { profileId: string; eventId: string };
        orderBy?: unknown;
      }) =>
        clone(
          sortBy(
            state.acceptances.filter(
              (acceptance) =>
                acceptance.profileId === where.profileId &&
                acceptance.eventId === where.eventId,
            ),
            orderBy,
          ),
        ),
    },
    volunteerBenefitGrant: {
      findUnique: async ({
        where,
      }: {
        where: { profileId_benefitKey: { profileId: string; benefitKey: string } };
      }) => {
        if (hooks.grantLookupMisses > 0) {
          hooks.grantLookupMisses -= 1;
          return null;
        }
        return clone(
          state.grants.find(
            (grant) =>
              grant.profileId === where.profileId_benefitKey.profileId &&
              grant.benefitKey === where.profileId_benefitKey.benefitKey,
          ) ?? null,
        );
      },
      create: async ({ data }: { data: JsonRecord }) => {
        consumeNextError("grantCreate");
        if (
          state.grants.some(
            (grant) =>
              grant.profileId === data.profileId && grant.benefitKey === data.benefitKey,
          )
        ) {
          throw uniqueError(["profileId", "benefitKey"]);
        }
        const now = new Date();
        const row: GrantRow = {
          id: nextId(),
          profileId: String(data.profileId),
          benefitKey: String(data.benefitKey),
          labelSnapshot: String(data.labelSnapshot),
          conditionsSnapshot: String(data.conditionsSnapshot),
          status: (data.status as GrantRow["status"]) ?? "PENDING",
          fulfilledAt: (data.fulfilledAt as Date | null) ?? null,
          fulfilledById: (data.fulfilledById as string | null) ?? null,
          createdAt: now,
          updatedAt: now,
        };
        state.grants.push(row);
        return clone(row);
      },
      update: async ({ where, data }: { where: { id: string }; data: JsonRecord }) => {
        const row = state.grants.find((grant) => grant.id === where.id);
        if (!row) throw new Error("grant not found");
        Object.assign(row, clone(data), { updatedAt: new Date() });
        return clone(row);
      },
      findMany: async ({
        where,
        orderBy,
      }: {
        where: { profileId: string };
        orderBy?: unknown;
      }) =>
        clone(
          sortBy(
            state.grants.filter((grant) => grant.profileId === where.profileId),
            orderBy,
          ),
        ),
    },
    get registration() {
      hooks.forbidden += 1;
      throw new Error("registration writes are out of scope");
    },
    get ticketType() {
      hooks.forbidden += 1;
      throw new Error("ticket writes are out of scope");
    },
  };

  const prisma = {
    $transaction: (
      fn: (client: typeof tx) => Promise<unknown>,
      options?: { isolationLevel?: string },
    ) => {
      if (options?.isolationLevel !== "Serializable") {
        return Promise.reject(new Error("expected a serializable transaction"));
      }
      const run = chain.then(async () => {
        const saved = snapshot();
        try {
          return await fn(tx);
        } catch (error) {
          restore(saved);
          throw error;
        }
      });
      chain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };

  function reset(): void {
    state.events = [];
    state.programs = [];
    state.versions = [];
    state.profiles = [];
    state.grants = [];
    state.acceptances = [];
    hooks.emailLookupMisses = 0;
    hooks.grantLookupMisses = 0;
    hooks.profileCreateUntargeted = false;
    hooks.acceptanceCreateError = null;
    hooks.versionCreateConstraintName = false;
    hooks.forbidden = 0;
    hooks.nextError.profileCreate = null;
    hooks.nextError.profileUpdate = null;
    hooks.nextError.grantCreate = null;
    hooks.nextError.versionCreate = null;
    seq = 0;
    chain = Promise.resolve();
  }

  return { state, hooks, reset, prisma };
});

vi.mock("@/lib/db", () => ({ prisma: memory.prisma }));

import {
  approveVolunteerWaiverVersion,
  createVolunteerWaiverDraft,
  exportVolunteerRoster,
  getOrganizerVolunteerProfile,
  getOrganizerVolunteerProgram,
  getPublicVolunteerProgram,
  grantVolunteerBenefit,
  isBenefitGrantUniqueViolation,
  isVolunteerProfileEmailUniqueViolation,
  isWaiverVersionNumberUniqueViolation,
  listVolunteerRoster,
  saveVolunteerProgram,
  selectCurrentVolunteerWaiverVersion,
  setVolunteerBenefitStatus,
  setVolunteerProfileStatus,
  submitVolunteerApplication,
  updateOrganizerVolunteerProfile,
} from "@/lib/volunteer-program-service";

const ACTOR = { id: "organizer_1" };
const OTHER_ACTOR = { id: "organizer_2" };
const NOW = new Date("2027-03-01T15:00:00.000Z");
const DEADLINE = new Date("2027-04-01T00:00:00.000Z");
const ACCEPTED = { ok: true, value: { status: "accepted" } };

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function seedEvent(id = "evt_1", name = "Service Proof Conference"): void {
  memory.state.events.push({
    id,
    name,
    slug: `proof-${id}`,
    startDate: new Date("2027-09-01T13:00:00.000Z"),
    endDate: new Date("2027-09-02T21:00:00.000Z"),
  });
}

function openConfig(overrides: JsonRecord = {}): JsonRecord {
  return {
    enabled: true,
    signupOpen: true,
    deadline: null,
    intro: "Help at this event.",
    eligibility: "Organizers review each application.",
    interests: [
      { id: "check-in", label: "Check-in and registration", enabled: true },
      { id: "other", label: "Other", enabled: true },
      { id: "photography-video", label: "Photography and video", enabled: false },
    ],
    benefits: [
      {
        id: "shirt",
        label: "Volunteer shirt",
        conditions: "While supplies last.",
        enabled: true,
      },
      { id: "training", label: "Training", conditions: "Orientation.", enabled: false },
    ],
    waiverRequired: false,
    ...overrides,
  };
}

function application(overrides: JsonRecord = {}): JsonRecord {
  return {
    name: "Ada Lovelace",
    email: "ada@example.com",
    phone: "555-0100",
    interests: ["check-in"],
    availability: "Mornings",
    skills: "Desks",
    otherHelp: "",
    ...overrides,
  };
}

async function saveOpen(eventId = "evt_1", overrides: JsonRecord = {}) {
  const saved = await saveVolunteerProgram(eventId, openConfig(overrides), ACTOR, { now: NOW });
  expect(saved.ok).toBe(true);
  return saved;
}

beforeEach(() => {
  memory.reset();
  seedEvent();
});

describe("volunteer program getters do not insert", () => {
  it("returns a disabled public DTO and an unsaved organizer draft", async () => {
    const pub = await getPublicVolunteerProgram("evt_1", { now: NOW });
    const org = await getOrganizerVolunteerProgram("evt_1", ACTOR, { now: NOW });
    expect(pub.ok).toBe(true);
    expect(org.ok).toBe(true);
    if (!pub.ok || !org.ok) return;
    expect(pub.value.enabled).toBe(false);
    expect(pub.value.intro).toBe("");
    expect(pub.value.benefits).toEqual([]);
    expect(pub.value.waiver).toBeNull();
    expect(pub.value.acceptingApplications).toBe(false);
    expect(JSON.stringify(pub.value)).not.toMatch(/ada@|internalNotes|approvedBy|Volunteer shirt/);
    expect(org.value.persisted).toBe(false);
    expect(org.value.benefits.every((benefit) => benefit.enabled === false)).toBe(true);
    expect(org.value.interests.some((interest) => interest.id === "other")).toBe(true);
    expect(memory.state.programs).toHaveLength(0);
    expect(memory.state.versions).toHaveLength(0);
  });
});

describe("valid general application", () => {
  it("stores a normalized profile, one pending snapshot, and no acceptance", async () => {
    await saveOpen();
    const result = await submitVolunteerApplication(
      "evt_1",
      application({ email: "  Ada@Example.COM ", interests: ["check-in", "other"], otherHelp: "Anywhere" }),
      { now: NOW },
    );
    expect(result).toEqual(ACCEPTED);
    expect(Object.keys(result.ok ? result.value : {})).toEqual(["status"]);
    expect(memory.state.profiles).toHaveLength(1);
    const profile = memory.state.profiles[0]!;
    expect(profile.email).toBe("ada@example.com");
    expect(profile.emailNormalized).toBe("ada@example.com");
    expect(profile.name).toBe("Ada Lovelace");
    expect(profile.phone).toBe("555-0100");
    expect(profile.interests).toEqual(["check-in", "other"]);
    expect(profile.otherHelp).toBe("Anywhere");
    expect(profile.status).toBe("INTERESTED");
    expect(profile.internalNotes).toBe("");
    expect(memory.state.grants).toEqual([
      expect.objectContaining({
        profileId: profile.id,
        benefitKey: "shirt",
        labelSnapshot: "Volunteer shirt",
        conditionsSnapshot: "While supplies last.",
        status: "PENDING",
        fulfilledAt: null,
      }),
    ]);
    expect(memory.state.acceptances).toHaveLength(0);
    expect(memory.hooks.forbidden).toBe(0);
  });

  it("keeps a saved empty benefit list empty", async () => {
    await saveOpen("evt_1", { benefits: [] });
    const result = await submitVolunteerApplication("evt_1", application(), { now: NOW });
    expect(result).toEqual(ACCEPTED);
    expect(memory.state.grants).toHaveLength(0);
    const organizer = await getOrganizerVolunteerProgram("evt_1", ACTOR);
    expect(organizer.ok && organizer.value.benefits).toEqual([]);
  });
});

describe("invalid, retired, duplicate, and Other interests", () => {
  it("writes nothing for a bad interest choice", async () => {
    await saveOpen();
    const cases = [
      application({ interests: ["missing"] }),
      application({ interests: ["photography-video"] }),
      application({ interests: ["check-in", "check-in"] }),
      application({ interests: ["other"], otherHelp: "  " }),
      application({ name: "A" }),
      application({ internalNotes: "secret" }),
      application({ status: "APPROVED" }),
      application({ needId: "need_1" }),
    ];
    const codes = [
      "interest_invalid",
      "interest_retired",
      "interest_duplicate",
      "other_required",
      "invalid_request",
      "invalid_request",
      "invalid_request",
      "invalid_request",
    ];
    for (const [index, input] of cases.entries()) {
      const result = await submitVolunteerApplication("evt_1", input, { now: NOW });
      expect(result).toMatchObject({ ok: false, code: codes[index] });
    }
    expect(memory.state.profiles).toHaveLength(0);
    expect(memory.state.grants).toHaveLength(0);
  });
});

describe("disabled, closed, and exact deadline", () => {
  it("rejects a disabled or closed program before creating a profile", async () => {
    await saveOpen("evt_1", { enabled: false });
    expect(
      await submitVolunteerApplication("evt_1", application(), { now: NOW }),
    ).toMatchObject({ ok: false, code: "program_disabled" });
    await saveOpen("evt_1", { signupOpen: false });
    expect(
      await submitVolunteerApplication("evt_1", application(), { now: NOW }),
    ).toMatchObject({ ok: false, code: "signup_closed" });
    expect(memory.state.profiles).toHaveLength(0);
  });

  it("accepts the deadline instant and rejects one millisecond later", async () => {
    await saveOpen("evt_1", { deadline: DEADLINE.toISOString() });
    const open = await submitVolunteerApplication("evt_1", application(), { now: DEADLINE });
    expect(open).toEqual(ACCEPTED);
    const closed = await submitVolunteerApplication(
      "evt_1",
      application({ email: "grace@example.com", name: "Grace Hopper" }),
      { now: new Date(DEADLINE.getTime() + 1) },
    );
    expect(closed).toMatchObject({ ok: false, code: "deadline_passed" });
    expect(memory.state.profiles.map((profile) => profile.email)).toEqual(["ada@example.com"]);
  });
});

describe("duplicate applications", () => {
  it("returns the same success and does not overwrite or add grants", async () => {
    await saveOpen();
    const first = await submitVolunteerApplication("evt_1", application(), { now: NOW });
    memory.state.profiles[0]!.status = "WITHDRAWN";
    const beforeGrants = memory.state.grants.length;
    const second = await submitVolunteerApplication(
      "evt_1",
      application({
        email: " ADA@example.com ",
        name: "Overwrite",
        phone: "999",
        interests: ["other"],
        otherHelp: "New story",
      }),
      { now: NOW },
    );
    expect(first).toEqual(ACCEPTED);
    expect(second).toEqual(ACCEPTED);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(memory.state.profiles).toHaveLength(1);
    expect(memory.state.profiles[0]).toMatchObject({
      name: "Ada Lovelace",
      phone: "555-0100",
      status: "WITHDRAWN",
      interests: ["check-in"],
    });
    expect(memory.state.grants).toHaveLength(beforeGrants);
    expect(memory.state.acceptances).toHaveLength(0);
  });

  it("gives a stale or disabled request the same denial when the email already exists", async () => {
    await saveOpen("evt_1", { deadline: DEADLINE.toISOString() });
    await submitVolunteerApplication("evt_1", application(), { now: DEADLINE });
    const expired = await submitVolunteerApplication(
      "evt_1",
      application({ name: "Overwrite" }),
      { now: new Date(DEADLINE.getTime() + 1) },
    );
    expect(expired).toMatchObject({ ok: false, code: "deadline_passed" });
    expect(JSON.stringify(expired)).not.toContain("ada@example.com");
    await saveOpen("evt_1", { enabled: false });
    const disabled = await submitVolunteerApplication("evt_1", application(), { now: NOW });
    expect(disabled).toMatchObject({ ok: false, code: "program_disabled" });
    expect(memory.state.profiles[0]!.name).toBe("Ada Lovelace");
  });

  it("uses the email unique constraint when the lookup misses, and not an untargeted unique error", async () => {
    await saveOpen();
    await submitVolunteerApplication("evt_1", application(), { now: NOW });
    memory.hooks.emailLookupMisses = 1;
    const raced = await submitVolunteerApplication(
      "evt_1",
      application({ name: "Race Winner" }),
      { now: NOW },
    );
    expect(raced).toEqual(ACCEPTED);
    expect(memory.state.profiles).toHaveLength(1);
    expect(memory.state.profiles[0]!.name).toBe("Ada Lovelace");

    memory.hooks.profileCreateUntargeted = true;
    await expect(
      submitVolunteerApplication(
        "evt_1",
        application({ email: "fresh@example.com", name: "Fresh Person" }),
        { now: NOW },
      ),
    ).rejects.toThrow(/Unique constraint failed/);
    expect(memory.state.profiles).toHaveLength(1);
  });

  it("serializes overlapping submissions onto one profile", async () => {
    await saveOpen();
    const [left, right] = await Promise.all([
      submitVolunteerApplication("evt_1", application({ name: "Ada Lovelace" }), { now: NOW }),
      submitVolunteerApplication(
        "evt_1",
        application({ email: " Ada@Example.com ", name: "Other Ada" }),
        { now: NOW },
      ),
    ]);
    expect(left).toEqual(ACCEPTED);
    expect(right).toEqual(ACCEPTED);
    expect(memory.state.profiles).toHaveLength(1);
    expect(memory.state.grants).toHaveLength(1);
    expect(["Ada Lovelace", "Other Ada"]).toContain(memory.state.profiles[0]!.name);
  });
});

describe("waiver evidence", () => {
  const FIRST = "First approved wording.";
  const SECOND = "Replacement wording.";

  async function approveCurrent(text: string) {
    const draft = await createVolunteerWaiverDraft("evt_1", { text }, ACTOR, { now: NOW });
    expect(draft.ok).toBe(true);
    if (!draft.ok) throw new Error("draft failed");
    const approved = await approveVolunteerWaiverVersion("evt_1", draft.value.id, ACTOR, {
      now: NOW,
    });
    expect(approved.ok).toBe(true);
    const selected = await selectCurrentVolunteerWaiverVersion(
      "evt_1",
      draft.value.id,
      ACTOR,
    );
    expect(selected.ok).toBe(true);
    return draft.value;
  }

  it("refuses to require a waiver without an approved current version", async () => {
    await saveOpen();
    const blocked = await saveVolunteerProgram(
      "evt_1",
      openConfig({ waiverRequired: true }),
      ACTOR,
    );
    expect(blocked).toMatchObject({ ok: false, code: "waiver_unapproved" });
    expect(memory.state.programs[0]!.waiverRequired).toBe(false);
    const draft = await createVolunteerWaiverDraft("evt_1", { text: FIRST }, ACTOR);
    expect(draft.ok).toBe(true);
    expect(memory.state.programs[0]!.currentWaiverVersionId).toBeNull();
    const stillBlocked = await saveVolunteerProgram(
      "evt_1",
      openConfig({ waiverRequired: true }),
      ACTOR,
    );
    expect(stillBlocked).toMatchObject({ ok: false, code: "waiver_unapproved" });
  });

  it("keeps the first approval and replaces the current version only when selected", async () => {
    await saveOpen();
    const first = await createVolunteerWaiverDraft("evt_1", { text: `  ${FIRST}  ` }, ACTOR);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.value.text).toBe(FIRST);
    expect(first.value.textSha256).toBe(sha256(FIRST));
    expect(first.value.approvedAt).toBeNull();
    const approved = await approveVolunteerWaiverVersion("evt_1", first.value.id, ACTOR, {
      now: NOW,
    });
    const again = await approveVolunteerWaiverVersion(
      "evt_1",
      first.value.id,
      OTHER_ACTOR,
      { now: new Date(NOW.getTime() + 60_000) },
    );
    expect(approved.ok && again.ok).toBe(true);
    if (!approved.ok || !again.ok) return;
    expect(again.value.approvedAt).toBe(approved.value.approvedAt);
    expect(again.value.approvedById).toBe(ACTOR.id);
    expect(again.value.approvedAt).toBe(NOW.toISOString());
    await selectCurrentVolunteerWaiverVersion("evt_1", first.value.id, ACTOR);
    const second = await createVolunteerWaiverDraft("evt_1", { text: SECOND }, OTHER_ACTOR);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(memory.state.programs[0]!.currentWaiverVersionId).toBe(first.value.id);
    expect(memory.state.versions.map((version) => version.text)).toEqual([FIRST, SECOND]);
    expect(memory.state.versions[0]!.approvedById).toBe(ACTOR.id);
    expect(memory.state.versions[1]!.approvedAt).toBeNull();
    const required = await saveVolunteerProgram(
      "evt_1",
      openConfig({ waiverRequired: true }),
      ACTOR,
    );
    expect(required.ok).toBe(true);
    if (!required.ok) return;
    expect(required.value.currentWaiverVersionId).toBe(first.value.id);
    expect(required.value.versions).toHaveLength(2);
  });

  it("rejects unchecked, unapproved, and stale waivers without writing", async () => {
    await saveOpen();
    const draft = await createVolunteerWaiverDraft("evt_1", { text: FIRST }, ACTOR);
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    await selectCurrentVolunteerWaiverVersion("evt_1", draft.value.id, ACTOR);
    const unapproved = await saveVolunteerProgram(
      "evt_1",
      openConfig({ waiverRequired: true }),
      ACTOR,
    );
    expect(unapproved).toMatchObject({ ok: false, code: "waiver_unapproved" });
    await approveVolunteerWaiverVersion("evt_1", draft.value.id, ACTOR, { now: NOW });
    await selectCurrentVolunteerWaiverVersion("evt_1", draft.value.id, ACTOR);
    await saveVolunteerProgram("evt_1", openConfig({ waiverRequired: true }), ACTOR);

    const unchecked = await submitVolunteerApplication("evt_1", application(), { now: NOW });
    expect(unchecked).toEqual({
      ok: false,
      code: "waiver_unchecked",
      message: "Accept the current waiver and type your name.",
      waiver: { version: 1, text: FIRST },
    });
    if (!unchecked.ok) {
      expect(Object.keys(unchecked).sort()).toEqual(["code", "message", "ok", "waiver"]);
      expect(Object.keys(unchecked.waiver ?? {}).sort()).toEqual(["text", "version"]);
    }
    expect(memory.state.profiles).toHaveLength(0);
    expect(memory.state.acceptances).toHaveLength(0);
    expect(memory.state.grants).toHaveLength(0);
    const stale = await submitVolunteerApplication(
      "evt_1",
      application({
        waiver: { accepted: true, version: 9, typedName: "Ada Lovelace" },
      }),
      { now: NOW },
    );
    expect(stale).toMatchObject({
      ok: false,
      code: "waiver_stale",
      waiver: { version: 1, text: FIRST },
    });
    if (!stale.ok) {
      expect(Object.keys(stale.waiver ?? {}).sort()).toEqual(["text", "version"]);
    }
    expect(memory.state.profiles).toHaveLength(0);
    expect(memory.state.acceptances).toHaveLength(0);
    expect(memory.state.grants).toHaveLength(0);
  });

  it("stores server text and rolls back the whole application when evidence fails", async () => {
    await saveOpen();
    await approveCurrent(FIRST);
    await saveVolunteerProgram("evt_1", openConfig({ waiverRequired: true }), ACTOR);
    const accepted = await submitVolunteerApplication(
      "evt_1",
      application({
        waiver: { accepted: true, version: 1, typedName: " Ada Lovelace ", textSha256: "client" },
      }),
      { now: NOW },
    );
    expect(accepted).toMatchObject({ ok: false, code: "invalid_request" });
    const stored = await submitVolunteerApplication(
      "evt_1",
      application({
        waiver: { accepted: true, version: 1, typedName: " Ada Lovelace " },
      }),
      { now: NOW },
    );
    expect(stored).toEqual(ACCEPTED);
    expect(memory.state.acceptances[0]).toMatchObject({
      textSnapshot: FIRST,
      textSha256: sha256(FIRST),
      typedName: "Ada Lovelace",
    });

    memory.hooks.acceptanceCreateError = "generic";
    await expect(
      submitVolunteerApplication(
        "evt_1",
        application({
          email: "grace@example.com",
          name: "Grace Hopper",
          waiver: { accepted: true, version: 1, typedName: "Grace Hopper" },
        }),
        { now: NOW },
      ),
    ).rejects.toThrow(/induced acceptance failure/);
    memory.hooks.acceptanceCreateError = "unique";
    await expect(
      submitVolunteerApplication(
        "evt_1",
        application({
          email: "grace@example.com",
          name: "Grace Hopper",
          waiver: { accepted: true, version: 1, typedName: "Grace Hopper" },
        }),
        { now: NOW },
      ),
    ).rejects.toThrow(/Unique constraint failed/);
    expect(memory.state.profiles.map((profile) => profile.email)).toEqual(["ada@example.com"]);
    expect(memory.state.grants).toHaveLength(1);
    expect(memory.state.acceptances).toHaveLength(1);
  });

  it("does not let a new draft replace the active approved wording", async () => {
    await saveOpen();
    const first = await approveCurrent(FIRST);
    await saveVolunteerProgram("evt_1", openConfig({ waiverRequired: true }), ACTOR);
    await submitVolunteerApplication(
      "evt_1",
      application({
        waiver: { accepted: true, version: 1, typedName: "Ada Lovelace" },
      }),
      { now: NOW },
    );
    const second = await createVolunteerWaiverDraft("evt_1", { text: SECOND }, ACTOR);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const stale = await submitVolunteerApplication(
      "evt_1",
      application({
        email: "grace@example.com",
        name: "Grace Hopper",
        waiver: { accepted: true, version: second.value.version, typedName: "Grace Hopper" },
      }),
      { now: NOW },
    );
    expect(stale).toMatchObject({
      ok: false,
      code: "waiver_stale",
      waiver: { version: 1, text: FIRST },
    });
    expect(memory.state.profiles).toHaveLength(1);
    await approveVolunteerWaiverVersion("evt_1", second.value.id, OTHER_ACTOR, {
      now: new Date("2027-03-02T00:00:00.000Z"),
    });
    await selectCurrentVolunteerWaiverVersion("evt_1", second.value.id, OTHER_ACTOR);
    expect(memory.state.versions.find((version) => version.id === first.id)?.text).toBe(FIRST);
    expect(memory.state.acceptances[0]!.textSnapshot).toBe(FIRST);
    const next = await submitVolunteerApplication(
      "evt_1",
      application({
        email: "grace@example.com",
        name: "Grace Hopper",
        waiver: { accepted: true, version: 2, typedName: "Grace Hopper" },
      }),
      { now: NOW },
    );
    expect(next).toEqual(ACCEPTED);
    expect(memory.state.acceptances.map((acceptance) => acceptance.textSnapshot)).toEqual([
      FIRST,
      SECOND,
    ]);
  });

  it("returns conflict when a version number collides and does not treat that as public success", async () => {
    memory.hooks.versionCreateConstraintName = true;
    const result = await createVolunteerWaiverDraft("evt_1", { text: FIRST }, ACTOR);
    expect(result).toMatchObject({ ok: false, code: "conflict" });
    expect(memory.state.versions).toHaveLength(0);
    expect(result).not.toEqual(ACCEPTED);
  });
});

describe("event mismatch and profile identity", () => {
  it("rejects another event's profile, version, and benefit ids", async () => {
    seedEvent("evt_2", "Other Conference");
    await saveOpen();
    await saveOpen("evt_2");
    const submitted = await submitVolunteerApplication("evt_1", application(), { now: NOW });
    expect(submitted.ok).toBe(true);
    const profile = memory.state.profiles[0]!;
    const missing = await getOrganizerVolunteerProfile("evt_2", profile.id, ACTOR);
    expect(missing).toMatchObject({ ok: false, code: "not_found" });
    const update = await updateOrganizerVolunteerProfile(
      "evt_2",
      profile.id,
      { phone: "999", internalNotes: "leak" },
      ACTOR,
    );
    expect(update).toMatchObject({ ok: false, code: "not_found" });
    expect(memory.state.profiles[0]).toMatchObject({ phone: "555-0100", internalNotes: "" });

    const draft = await createVolunteerWaiverDraft("evt_2", { text: "Other event." }, ACTOR);
    expect(draft.ok).toBe(true);
    if (!draft.ok) return;
    const approved = await approveVolunteerWaiverVersion("evt_1", draft.value.id, ACTOR, {
      now: NOW,
    });
    expect(approved).toMatchObject({ ok: false, code: "not_found" });
    expect(memory.state.versions[0]!.approvedAt).toBeNull();
    const selected = await selectCurrentVolunteerWaiverVersion("evt_1", draft.value.id, ACTOR);
    expect(selected).toMatchObject({ ok: false, code: "not_found" });
    expect(memory.state.programs.find((item) => item.eventId === "evt_1")!.currentWaiverVersionId).toBeNull();
  });

  it("allows name and email changes only before acceptance", async () => {
    seedEvent("evt_2");
    await saveOpen();
    await saveOpen("evt_2");
    await submitVolunteerApplication("evt_1", application(), { now: NOW });
    await submitVolunteerApplication(
      "evt_2",
      application({ email: "taken@example.com", name: "Taken Person" }),
      { now: NOW },
    );
    const profile = memory.state.profiles[0]!;
    const renamed = await updateOrganizerVolunteerProfile(
      "evt_1",
      profile.id,
      { name: "Ada King", email: " ada.king@example.com ", phone: "111" },
      ACTOR,
    );
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    expect(renamed.value.email).toBe("ada.king@example.com");
    expect(memory.state.profiles[0]).toMatchObject({
      email: "ada.king@example.com",
      emailNormalized: "ada.king@example.com",
      phone: "111",
    });
    const collision = await updateOrganizerVolunteerProfile(
      "evt_2",
      memory.state.profiles[1]!.id,
      { email: "ada.king@example.com" },
      ACTOR,
    );
    expect(collision.ok).toBe(true);

    const sameEventCollision = await updateOrganizerVolunteerProfile(
      "evt_1",
      profile.id,
      { email: "ada.king@example.com" },
      ACTOR,
    );
    expect(sameEventCollision.ok).toBe(true);

    await submitVolunteerApplication(
      "evt_1",
      application({ email: "other@example.com", name: "Other Person" }),
      { now: NOW },
    );
    const other = memory.state.profiles.find((item) => item.email === "other@example.com")!;
    const conflict = await updateOrganizerVolunteerProfile(
      "evt_1",
      other.id,
      { email: " Ada.King@Example.com " },
      ACTOR,
    );
    expect(conflict).toMatchObject({ ok: false, code: "email_in_use" });
    if (!conflict.ok) {
      expect(conflict.message).not.toMatch(/prisma|P2002|Unique constraint/i);
    }
    expect(other.email).toBe("other@example.com");

    const version = await createVolunteerWaiverDraft("evt_1", { text: "Words." }, ACTOR);
    expect(version.ok).toBe(true);
    if (!version.ok) return;
    await approveVolunteerWaiverVersion("evt_1", version.value.id, ACTOR, { now: NOW });
    await selectCurrentVolunteerWaiverVersion("evt_1", version.value.id, ACTOR);
    await saveVolunteerProgram("evt_1", openConfig({ waiverRequired: true }), ACTOR);
    await submitVolunteerApplication(
      "evt_1",
      application({
        email: "locked@example.com",
        name: "Locked Person",
        waiver: { accepted: true, version: 1, typedName: "Locked Person" },
      }),
      { now: NOW },
    );
    const locked = memory.state.profiles.find((item) => item.email === "locked@example.com")!;
    const blocked = await updateOrganizerVolunteerProfile(
      "evt_1",
      locked.id,
      { name: "New Name", phone: "222", availability: "Afternoons" },
      ACTOR,
    );
    expect(blocked).toMatchObject({ ok: false, code: "identity_locked" });
    expect(locked.phone).toBe("555-0100");
    expect(locked.availability).toBe("Mornings");
    const notes = await updateOrganizerVolunteerProfile(
      "evt_1",
      locked.id,
      {
        name: "Locked Person",
        email: "locked@example.com",
        phone: "333",
        availability: "Afternoons",
        skills: "Radios",
        internalNotes: "Bring a vest",
        interests: ["photography-video"],
      },
      ACTOR,
    );
    expect(notes.ok).toBe(true);
    if (!notes.ok) return;
    expect(notes.value).toMatchObject({
      name: "Locked Person",
      email: "locked@example.com",
      phone: "333",
      availability: "Afternoons",
      skills: "Radios",
      internalNotes: "Bring a vest",
      interests: ["photography-video"],
    });
    expect(notes.value.acceptances[0]!.typedName).toBe("Locked Person");
  });
});

describe("status audit and benefit snapshots", () => {
  it("records the server actor and time for each status", async () => {
    await saveOpen();
    await submitVolunteerApplication("evt_1", application(), { now: NOW });
    const profile = memory.state.profiles[0]!;
    let current = NOW;
    for (const status of ["CONTACTED", "APPROVED", "DECLINED", "WITHDRAWN", "INTERESTED"] as const) {
      current = new Date(current.getTime() + 1000);
      const updated = await setVolunteerProfileStatus("evt_1", profile.id, status, ACTOR, {
        now: current,
      });
      expect(updated.ok).toBe(true);
      if (!updated.ok) return;
      expect(updated.value.status).toBe(status);
      expect(updated.value.statusUpdatedById).toBe(ACTOR.id);
      expect(updated.value.statusUpdatedAt).toBe(current.toISOString());
    }
    expect(
      await setVolunteerProfileStatus("evt_1", profile.id, "SIGNED_UP", ACTOR, { now: NOW }),
    ).toMatchObject({ ok: false, code: "invalid_request" });
    expect(memory.state.profiles[0]!.status).toBe("INTERESTED");
  });

  it("snapshots grants, stays idempotent, and records fulfillment as current state", async () => {
    await saveOpen();
    await submitVolunteerApplication("evt_1", application(), { now: NOW });
    const profile = memory.state.profiles[0]!;
    const repeat = await grantVolunteerBenefit("evt_1", profile.id, "shirt", ACTOR);
    expect(repeat.ok).toBe(true);
    if (!repeat.ok) return;
    expect(memory.state.grants).toHaveLength(1);
    expect(repeat.value.id).toBe(memory.state.grants[0]!.id);

    await saveVolunteerProgram(
      "evt_1",
      openConfig({
        benefits: [
          {
            id: "shirt",
            label: "Renamed shirt",
            conditions: "New conditions that must not rewrite history.",
            enabled: true,
          },
          {
            id: "training",
            label: "Training",
            conditions: "Now offered.",
            enabled: true,
          },
        ],
      }),
      ACTOR,
    );
    expect(memory.state.grants[0]).toMatchObject({
      labelSnapshot: "Volunteer shirt",
      conditionsSnapshot: "While supplies last.",
    });
    const training = await grantVolunteerBenefit("evt_1", profile.id, "training", ACTOR);
    expect(training.ok).toBe(true);
    if (!training.ok) return;
    expect(training.value).toMatchObject({
      labelSnapshot: "Training",
      conditionsSnapshot: "Now offered.",
      status: "PENDING",
      fulfilledAt: null,
    });

    await saveVolunteerProgram(
      "evt_1",
      openConfig({
        benefits: [
          {
            id: "shirt",
            label: "Volunteer shirt",
            conditions: "While supplies last.",
            enabled: false,
          },
        ],
      }),
      ACTOR,
    );
    const stillThere = await grantVolunteerBenefit("evt_1", profile.id, "shirt", OTHER_ACTOR);
    expect(stillThere.ok).toBe(true);
    if (!stillThere.ok) return;
    expect(stillThere.value.labelSnapshot).toBe("Volunteer shirt");
    expect(stillThere.value.fulfilledById).toBeNull();
    expect(
      await grantVolunteerBenefit("evt_1", profile.id, "missing-benefit", ACTOR),
    ).toMatchObject({ ok: false, code: "benefit_unavailable" });
    expect(
      await grantVolunteerBenefit("evt_1", profile.id, "training", ACTOR),
    ).toMatchObject({ ok: true, value: { id: training.value.id, labelSnapshot: "Training" } });

    const fulfilledAt = new Date("2027-05-01T12:00:00.000Z");
    const fulfilled = await setVolunteerBenefitStatus(
      "evt_1",
      profile.id,
      "shirt",
      "FULFILLED",
      ACTOR,
      { now: fulfilledAt },
    );
    expect(fulfilled.ok).toBe(true);
    if (!fulfilled.ok) return;
    expect(fulfilled.value).toMatchObject({
      status: "FULFILLED",
      fulfilledAt: fulfilledAt.toISOString(),
      fulfilledById: ACTOR.id,
      labelSnapshot: "Volunteer shirt",
    });
    const again = await setVolunteerBenefitStatus(
      "evt_1",
      profile.id,
      "shirt",
      "FULFILLED",
      OTHER_ACTOR,
      { now: new Date(fulfilledAt.getTime() + 5000) },
    );
    expect(again.ok && again.ok && again.value.fulfilledAt).toBe(fulfilledAt.toISOString());
    expect(again.ok && again.value.fulfilledById).toBe(ACTOR.id);
    const reset = await setVolunteerBenefitStatus(
      "evt_1",
      profile.id,
      "shirt",
      "PENDING",
      OTHER_ACTOR,
      { now: new Date("2027-06-01T00:00:00.000Z") },
    );
    expect(reset.ok).toBe(true);
    if (!reset.ok) return;
    expect(reset.value).toMatchObject({
      status: "PENDING",
      fulfilledAt: null,
      fulfilledById: null,
      labelSnapshot: "Volunteer shirt",
      conditionsSnapshot: "While supplies last.",
    });
    expect(memory.state.grants.filter((grant) => grant.benefitKey === "shirt")).toHaveLength(1);
    expect(memory.hooks.forbidden).toBe(0);

    await saveVolunteerProgram(
      "evt_1",
      openConfig({
        benefits: [
          {
            id: "shirt",
            label: "Volunteer shirt",
            conditions: "While supplies last.",
            enabled: true,
          },
        ],
      }),
      ACTOR,
    );
    memory.hooks.grantLookupMisses = 1;
    const raced = await grantVolunteerBenefit("evt_1", profile.id, "shirt", ACTOR);
    expect(raced.ok).toBe(true);
    if (!raced.ok) return;
    expect(raced.value.id).toBe(repeat.value.id);
    expect(raced.value.labelSnapshot).toBe("Volunteer shirt");
    expect(memory.state.grants.filter((grant) => grant.benefitKey === "shirt")).toHaveLength(1);
  });
});

describe("public DTO leakage, roster, and export", () => {
  it("does not publish applicants, notes, actors, or grants", async () => {
    await saveOpen("evt_1", { deadline: DEADLINE.toISOString() });
    const version = await createVolunteerWaiverDraft("evt_1", { text: "Public wording." }, ACTOR);
    expect(version.ok).toBe(true);
    if (!version.ok) return;
    await approveVolunteerWaiverVersion("evt_1", version.value.id, ACTOR, { now: NOW });
    await selectCurrentVolunteerWaiverVersion("evt_1", version.value.id, ACTOR);
    await saveVolunteerProgram(
      "evt_1",
      openConfig({ waiverRequired: false, deadline: DEADLINE.toISOString() }),
      ACTOR,
    );
    expect(
      await submitVolunteerApplication(
        "evt_1",
        application({ internalNotes: "nope" }),
        { now: DEADLINE },
      ),
    ).toMatchObject({ ok: false, code: "invalid_request" });
    await submitVolunteerApplication("evt_1", application(), { now: DEADLINE });
    await updateOrganizerVolunteerProfile(
      "evt_1",
      memory.state.profiles[0]!.id,
      { internalNotes: "secret note" },
      ACTOR,
    );
    const pub = await getPublicVolunteerProgram("evt_1", { now: DEADLINE });
    expect(pub.ok).toBe(true);
    if (!pub.ok) return;
    expect(pub.value.acceptingApplications).toBe(true);
    expect(pub.value.waiver).toBeNull();
    const body = JSON.stringify(pub.value);
    expect(body).not.toMatch(/ada@example.com|secret note|organizer_1|profile|grant|acceptance/i);
    expect(Object.keys(pub.value).sort()).toEqual(
      [
        "acceptingApplications",
        "benefits",
        "deadline",
        "eligibility",
        "enabled",
        "event",
        "interests",
        "intro",
        "signupOpen",
        "waiver",
      ].sort(),
    );
  });

  it("filters, pages, and exports without notes, waiver text, or silent truncation", async () => {
    await saveOpen();
    await submitVolunteerApplication("evt_1", application(), { now: NOW });
    await submitVolunteerApplication(
      "evt_1",
      application({
        email: "grace@example.com",
        name: "Grace Hopper",
        interests: ["other"],
        otherHelp: "Compilers",
      }),
      { now: NOW },
    );
    memory.state.profiles[0]!.createdAt = new Date("2027-03-01T00:00:00.000Z");
    memory.state.profiles[0]!.id = "id_b";
    memory.state.profiles[1]!.createdAt = new Date("2027-03-01T00:00:00.000Z");
    memory.state.profiles[1]!.id = "id_a";
    memory.state.profiles[0]!.internalNotes = "secret note";
    await setVolunteerProfileStatus("evt_1", "id_b", "CONTACTED", ACTOR, { now: NOW });

    const page = await listVolunteerRoster(
      "evt_1",
      { search: "GRACE", page: 1, pageSize: 50 },
      ACTOR,
    );
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.value.total).toBe(1);
    expect(page.value.profiles[0]!.email).toBe("grace@example.com");
    expect(page.value.profiles[0]).not.toHaveProperty("internalNotes");
    expect(JSON.stringify(page.value)).not.toContain("secret note");

    const ordered = await listVolunteerRoster("evt_1", { pageSize: 1, page: 1 }, ACTOR);
    expect(ordered.ok && ordered.value.profiles.map((profile) => profile.id)).toEqual(["id_a"]);
    const second = await listVolunteerRoster("evt_1", { pageSize: 1, page: 2 }, ACTOR);
    expect(second.ok && second.value.total).toBe(2);
    expect(second.ok && second.value.profiles.map((profile) => profile.id)).toEqual(["id_b"]);
    const contacted = await listVolunteerRoster("evt_1", { status: "CONTACTED" }, ACTOR);
    expect(contacted.ok && contacted.value.profiles.map((profile) => profile.email)).toEqual([
      "ada@example.com",
    ]);

    memory.state.profiles[1]!.name = " =cmd";
    const exported = await exportVolunteerRoster("evt_1", {}, ACTOR, { now: NOW });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.value.rowCount).toBe(2);
    expect(exported.value.csv).toContain("' =cmd");
    expect(exported.value.csv).not.toContain("secret note");
    expect(exported.value.csv).not.toContain("internal");
    expect(exported.value.csv).not.toContain("waiver");

    for (let index = 0; index < 10_000; index += 1) {
      memory.state.profiles.push({
        ...memory.state.profiles[0]!,
        id: `extra_${index}`,
        email: `extra${index}@example.com`,
        emailNormalized: `extra${index}@example.com`,
      });
    }
    const limited = await exportVolunteerRoster("evt_1", {}, ACTOR, { now: NOW });
    expect(limited).toMatchObject({ ok: false, code: "export_limit" });
    expect(limited).not.toHaveProperty("value");
    expect(JSON.stringify(limited)).not.toContain("extra0@example.com");
  });
});

describe("authorization posture and unique-target classification", () => {
  it("attributes a trimmed server actor and never treats the actor as a grant of access", async () => {
    await saveOpen();
    await submitVolunteerApplication("evt_1", application(), { now: NOW });
    const updated = await setVolunteerProfileStatus(
      "evt_1",
      memory.state.profiles[0]!.id,
      "APPROVED",
      { id: "  actor_trimmed  " },
      { now: NOW },
    );
    expect(updated.ok && updated.ok && updated.value.statusUpdatedById).toBe("actor_trimmed");
    expect(
      await getOrganizerVolunteerProgram("evt_1", { id: "   " }),
    ).toMatchObject({ ok: false, code: "invalid_request" });
    await expect(
      getPublicVolunteerProgram("evt_1", { now: new Date("nope") }),
    ).rejects.toThrow(TypeError);
  });

  it("classifies only the profile email unique target as duplicate success", () => {
    const known = (target: unknown) =>
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
        meta: { target },
      });
    expect(
      isVolunteerProfileEmailUniqueViolation(known(["eventId", "emailNormalized"])),
    ).toBe(true);
    expect(
      isVolunteerProfileEmailUniqueViolation(
        known("VolunteerProfile_eventId_emailNormalized_key"),
      ),
    ).toBe(true);
    expect(
      isVolunteerProfileEmailUniqueViolation(known(["profileId", "waiverVersionId"])),
    ).toBe(false);
    expect(
      isVolunteerProfileEmailUniqueViolation(
        known("VolunteerWaiverVersion_eventId_version_key"),
      ),
    ).toBe(false);
    expect(isVolunteerProfileEmailUniqueViolation(known(undefined))).toBe(false);
    expect(isVolunteerProfileEmailUniqueViolation(new Error("nope"))).toBe(false);
  });

  it("classifies legacy targets and PrismaPg adapter constraints without a code-only match", () => {
    const known = (meta: Record<string, unknown>, code = "P2002") =>
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code,
        clientVersion: "7.10.1",
        meta,
      });
    const adapter = (
      constraint: { index: string } | { fields: string[] },
      kind = "UniqueConstraintViolation",
    ) =>
      known({
        driverAdapterError: {
          cause: { kind, constraint },
        },
      });

    expect(
      isVolunteerProfileEmailUniqueViolation(
        adapter({ index: "VolunteerProfile_eventId_emailNormalized_key" }),
      ),
    ).toBe(true);
    expect(
      isVolunteerProfileEmailUniqueViolation(
        adapter({ fields: ["eventId", "emailNormalized"] }),
      ),
    ).toBe(true);
    expect(
      isBenefitGrantUniqueViolation(
        known({ target: ["profileId", "benefitKey"] }),
      ),
    ).toBe(true);
    expect(
      isBenefitGrantUniqueViolation(
        known({ target: "VolunteerBenefitGrant_profileId_benefitKey_key" }),
      ),
    ).toBe(true);
    expect(
      isBenefitGrantUniqueViolation(
        adapter({ index: "VolunteerBenefitGrant_profileId_benefitKey_key" }),
      ),
    ).toBe(true);
    expect(
      isBenefitGrantUniqueViolation(adapter({ fields: ["profileId", "benefitKey"] })),
    ).toBe(true);
    expect(
      isWaiverVersionNumberUniqueViolation(known({ target: ["eventId", "version"] })),
    ).toBe(true);
    expect(
      isWaiverVersionNumberUniqueViolation(
        known({ target: "VolunteerWaiverVersion_eventId_version_key" }),
      ),
    ).toBe(true);
    expect(
      isWaiverVersionNumberUniqueViolation(
        adapter({ index: "VolunteerWaiverVersion_eventId_version_key" }),
      ),
    ).toBe(true);
    expect(
      isWaiverVersionNumberUniqueViolation(adapter({ fields: ["eventId", "version"] })),
    ).toBe(true);

    const unrelated = [
      adapter({ index: "TicketType_eventId_name_key" }),
      adapter({ fields: ["profileId", "waiverVersionId"] }),
      adapter({ fields: ["eventId", "emailNormalized"] }, "ForeignKeyConstraintViolation"),
      known({
        driverAdapterError: {
          cause: {
            kind: "UniqueConstraintViolation",
            constraint: { foreignKey: {} },
          },
        },
      }),
      known({
        driverAdapterError: {
          cause: {
            kind: "UniqueConstraintViolation",
            constraint: { fields: ["eventId", 1] },
          },
        },
      }),
      known({
        driverAdapterError: {
          cause: {
            kind: "UniqueConstraintViolation",
            constraint: { index: 12 },
          },
        },
      }),
      known({ driverAdapterError: "VolunteerProfile_eventId_emailNormalized_key" }),
      known({}),
      known({ target: undefined }),
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
      known(
        {
          driverAdapterError: {
            cause: {
              kind: "UniqueConstraintViolation",
              constraint: { index: "VolunteerProfile_eventId_emailNormalized_key" },
            },
          },
        },
        "P2003",
      ),
    ];
    for (const error of unrelated) {
      expect(isVolunteerProfileEmailUniqueViolation(error)).toBe(false);
      expect(isBenefitGrantUniqueViolation(error)).toBe(false);
      expect(isWaiverVersionNumberUniqueViolation(error)).toBe(false);
    }

    const emailIndex = adapter({ index: "VolunteerProfile_eventId_emailNormalized_key" });
    expect(isBenefitGrantUniqueViolation(emailIndex)).toBe(false);
    expect(isWaiverVersionNumberUniqueViolation(emailIndex)).toBe(false);
    const benefitIndex = adapter({
      index: "VolunteerBenefitGrant_profileId_benefitKey_key",
    });
    expect(isVolunteerProfileEmailUniqueViolation(benefitIndex)).toBe(false);
    expect(isWaiverVersionNumberUniqueViolation(benefitIndex)).toBe(false);
    const versionIndex = adapter({ index: "VolunteerWaiverVersion_eventId_version_key" });
    expect(isVolunteerProfileEmailUniqueViolation(versionIndex)).toBe(false);
    expect(isBenefitGrantUniqueViolation(versionIndex)).toBe(false);
    const acceptance = adapter({ fields: ["profileId", "waiverVersionId"] });
    expect(isVolunteerProfileEmailUniqueViolation(acceptance)).toBe(false);
    expect(isWaiverVersionNumberUniqueViolation(acceptance)).toBe(false);

    const legacyWins = known({
      target: ["profileId", "waiverVersionId"],
      driverAdapterError: {
        cause: {
          kind: "UniqueConstraintViolation",
          constraint: { index: "VolunteerProfile_eventId_emailNormalized_key" },
        },
      },
    });
    expect(isVolunteerProfileEmailUniqueViolation(legacyWins)).toBe(false);
    expect(isBenefitGrantUniqueViolation(legacyWins)).toBe(false);
    expect(isWaiverVersionNumberUniqueViolation(legacyWins)).toBe(false);
  });

  it("is a server data kernel with no remote writer and no shift-signup edits", () => {
    const source = readFileSync("src/lib/volunteer-program-service.ts", "utf8");
    const lines = source.split("\n").map((line) => line.trim());
    expect(lines).toContain('import "server-only";');
    expect(lines.some((line) => line === '"use server";' || line === "'use server';")).toBe(false);
    expect(source).not.toContain("requireEventMemberAction(");
    expect(source).toContain("event:manage");
    expect(source).toContain("withSerializableRetry");
    expect(source).not.toMatch(/tx\.(registration|ticketType|ticketOrder)/);
    expect(source).not.toMatch(/deleteVolunteerWaiver|acceptance\.delete|waiverAcceptance\.delete/);
    expect(lines.some((line) => line.startsWith("import ") && line.includes("volunteers-core"))).toBe(
      false,
    );
    expect(readFileSync("src/lib/errors.ts", "utf8")).not.toContain("volunteer-program");
  });
});

describe("PrismaPg adapter unique errors keep the stored result", () => {
  function adapterError(
    constraint: { index: string } | { fields: string[] },
  ): Prisma.PrismaClientKnownRequestError {
    return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "7.10.1",
      meta: {
        driverAdapterError: {
          cause: {
            kind: "UniqueConstraintViolation",
            constraint,
          },
        },
      },
    });
  }

  it("returns email_in_use for an adapter profile collision and leaves both identities", async () => {
    await saveOpen();
    await submitVolunteerApplication("evt_1", application(), { now: NOW });
    await submitVolunteerApplication(
      "evt_1",
      application({ email: "other@example.com", name: "Other Person" }),
      { now: NOW },
    );
    const first = memory.state.profiles.find((profile) => profile.email === "ada@example.com")!;
    const second = memory.state.profiles.find((profile) => profile.email === "other@example.com")!;
    memory.hooks.nextError.profileUpdate = adapterError({
      index: "VolunteerProfile_eventId_emailNormalized_key",
    });
    const conflict = await updateOrganizerVolunteerProfile(
      "evt_1",
      second.id,
      { email: " Ada@Example.com " },
      ACTOR,
    );
    expect(conflict).toMatchObject({ ok: false, code: "email_in_use" });
    if (!conflict.ok) {
      expect(conflict.message).not.toMatch(/prisma|P2002|Unique constraint/i);
    }
    expect(memory.state.profiles).toHaveLength(2);
    expect(
      memory.state.profiles.find((profile) => profile.id === first.id),
    ).toMatchObject({
      name: "Ada Lovelace",
      email: "ada@example.com",
      emailNormalized: "ada@example.com",
      phone: "555-0100",
    });
    expect(
      memory.state.profiles.find((profile) => profile.id === second.id),
    ).toMatchObject({
      name: "Other Person",
      email: "other@example.com",
      emailNormalized: "other@example.com",
      phone: "555-0100",
    });
  });

  it("keeps public duplicate success opaque for an adapter email constraint", async () => {
    await saveOpen();
    const first = await submitVolunteerApplication("evt_1", application(), { now: NOW });
    memory.hooks.emailLookupMisses = 1;
    memory.hooks.nextError.profileCreate = adapterError({
      fields: ["eventId", "emailNormalized"],
    });
    const raced = await submitVolunteerApplication(
      "evt_1",
      application({ name: "Race Winner" }),
      { now: NOW },
    );
    expect(raced).toEqual(ACCEPTED);
    expect(JSON.stringify(raced)).toBe(JSON.stringify(first));
    expect(memory.state.profiles).toHaveLength(1);
    expect(memory.state.profiles[0]).toMatchObject({
      name: "Ada Lovelace",
      email: "ada@example.com",
      emailNormalized: "ada@example.com",
    });
    expect(memory.state.grants).toHaveLength(1);
  });

  it("returns the stored grant for an adapter benefit constraint", async () => {
    await saveOpen();
    await submitVolunteerApplication("evt_1", application(), { now: NOW });
    const profile = memory.state.profiles[0]!;
    const existing = memory.state.grants[0]!;
    memory.hooks.grantLookupMisses = 1;
    memory.hooks.nextError.grantCreate = adapterError({
      index: "VolunteerBenefitGrant_profileId_benefitKey_key",
    });
    const raced = await grantVolunteerBenefit("evt_1", profile.id, "shirt", ACTOR);
    expect(raced).toMatchObject({
      ok: true,
      value: {
        id: existing.id,
        labelSnapshot: "Volunteer shirt",
        conditionsSnapshot: "While supplies last.",
        status: "PENDING",
      },
    });
    expect(memory.state.grants).toHaveLength(1);
    expect(memory.state.grants[0]).toMatchObject({
      id: existing.id,
      benefitKey: "shirt",
      labelSnapshot: "Volunteer shirt",
    });
  });

  it("returns waiver conflict for an adapter version constraint and stores nothing", async () => {
    memory.hooks.nextError.versionCreate = adapterError({
      index: "VolunteerWaiverVersion_eventId_version_key",
    });
    const result = await createVolunteerWaiverDraft("evt_1", { text: "Adapter wording." }, ACTOR);
    expect(result).toMatchObject({ ok: false, code: "conflict" });
    expect(result).not.toEqual(ACCEPTED);
    expect(memory.state.versions).toHaveLength(0);
  });

  it("does not treat an unrelated or code-only P2002 as a stored duplicate", async () => {
    await saveOpen();
    await submitVolunteerApplication("evt_1", application(), { now: NOW });
    const profile = memory.state.profiles[0]!;
    memory.hooks.nextError.profileUpdate = Object.assign(new Error("Unique constraint failed"), {
      code: "P2002",
    });
    await expect(
      updateOrganizerVolunteerProfile(
        "evt_1",
        profile.id,
        { email: "fresh@example.com" },
        ACTOR,
      ),
    ).rejects.toThrow(/Unique constraint failed/);
    expect(memory.state.profiles.find((row) => row.id === profile.id)).toMatchObject({
      email: "ada@example.com",
      emailNormalized: "ada@example.com",
      name: "Ada Lovelace",
    });

    memory.hooks.emailLookupMisses = 1;
    memory.hooks.nextError.profileCreate = adapterError({
      index: "VolunteerWaiverVersion_eventId_version_key",
    });
    await expect(
      submitVolunteerApplication(
        "evt_1",
        application({ email: "fresh@example.com", name: "Fresh Person" }),
        { now: NOW },
      ),
    ).rejects.toThrow(/Unique constraint failed/);
    expect(memory.state.profiles).toHaveLength(1);

    memory.hooks.grantLookupMisses = 1;
    memory.hooks.nextError.grantCreate = Object.assign(new Error("Unique constraint failed"), {
      code: "P2002",
      meta: {},
    });
    await expect(grantVolunteerBenefit("evt_1", profile.id, "shirt", ACTOR)).rejects.toThrow(
      /Unique constraint failed/,
    );
    expect(memory.state.grants).toHaveLength(1);

    memory.hooks.nextError.versionCreate = adapterError({
      fields: ["profileId", "waiverVersionId"],
    });
    await expect(
      createVolunteerWaiverDraft("evt_1", { text: "Not a version collision." }, ACTOR),
    ).rejects.toThrow(/Unique constraint failed/);
    expect(memory.state.versions).toHaveLength(0);
  });
});
