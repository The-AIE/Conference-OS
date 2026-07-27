/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    eventIntegration: { findMany: vi.fn(), findUnique: vi.fn() },
    event: { findUnique: vi.fn() },
    ticketType: { findFirst: vi.fn(), count: vi.fn() },
    registration: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock("@/lib/activity-write-server", () => ({
  recordActivity: vi.fn(async () => ({
    ok: true,
    id: "act_mock",
    created: true,
  })),
}));

import type { LumaGuest, LumaPage, LumaResult } from "@/lib/luma";
import {
  importLumaGuestsBatch,
  importLumaGuestsForEvent,
  isValidImportEmail,
  lumaClerkUserId,
  mapLumaGuestToRegistrationFields,
  mapLumaGuestToRegistrationStatus,
  parseLumaGuestIdFromClerkUserId,
  registrationMatchesLumaImport,
  splitGuestName,
  type LumaGuestImportStore,
  type LumaImportExistingRegistration,
  type LumaImportTargetEvent,
} from "@/lib/luma-guest-import";

const SECRET_KEY = "luma_secret_test_key_do_not_leak_xyz789";

function assertNoSecretLeak(value: unknown): void {
  const serialized = JSON.stringify(value);
  expect(serialized).not.toContain(SECRET_KEY);
  expect(serialized).not.toMatch(/luma_secret/i);
}

function guest(partial: Partial<LumaGuest> & { id: string }): LumaGuest {
  return {
    id: partial.id,
    email: partial.email ?? null,
    name: partial.name ?? null,
    firstName: partial.firstName ?? null,
    lastName: partial.lastName ?? null,
    approvalStatus: partial.approvalStatus ?? "approved",
    registeredAt: partial.registeredAt ?? "2026-07-01T12:00:00.000Z",
    checkedInAt: partial.checkedInAt ?? null,
    checkInQrCode: partial.checkInQrCode ?? null,
    raw: partial.raw ?? {
      id: partial.id,
      user_email: partial.email,
      custom_source: "newsletter",
      ticket_type_id: "tt-luma-1",
    },
  };
}

function okPage(
  entries: LumaGuest[],
  next?: { hasMore?: boolean; nextCursor?: string | null },
): LumaResult<LumaPage<LumaGuest>> {
  return {
    status: "ok",
    data: {
      entries,
      hasMore: next?.hasMore ?? false,
      nextCursor: next?.nextCursor ?? null,
    },
  };
}

const TARGET: LumaImportTargetEvent = {
  eventId: "evt_cos_1",
  eventSlug: "all-things-ai",
  eventName: "All Things AI",
  lumaEventId: "evt-luma-abc",
  lumaCalendarId: "cal-1",
  ticketTypeId: "tt_ga",
};

function memoryStore(seed: LumaImportExistingRegistration[] = []): {
  store: LumaGuestImportStore;
  rows: Map<string, LumaImportExistingRegistration>;
} {
  const rows = new Map(seed.map((r) => [r.clerkUserId, { ...r }]));
  let seq = 1;

  const store: LumaGuestImportStore = {
    async listConfiguredEvents() {
      return [TARGET];
    },
    async getEventBySlug(slug) {
      return slug === TARGET.eventSlug ? TARGET : null;
    },
    async findByLumaClerkUserId(eventId, clerkUserId) {
      if (eventId !== TARGET.eventId) return null;
      return rows.get(clerkUserId) ?? null;
    },
    async createRegistration(data) {
      const row: LumaImportExistingRegistration = {
        id: `reg_${seq++}`,
        email: data.email,
        firstName: data.firstName,
        lastName: data.lastName,
        status: data.status,
        checkInAt: data.checkInAt,
        clerkUserId: data.clerkUserId,
        qrCode: data.qrCode ?? null,
      };
      rows.set(data.clerkUserId, row);
      return { ...row };
    },
    async updateRegistration(id, data) {
      for (const [key, row] of rows) {
        if (row.id === id) {
          const next = {
            ...row,
            email: data.email,
            firstName: data.firstName,
            lastName: data.lastName,
            status: data.status,
            checkInAt: data.checkInAt,
            qrCode: data.qrCode !== undefined ? data.qrCode : row.qrCode,
          };
          rows.set(key, next);
          return { ...next };
        }
      }
      throw new Error(`missing registration ${id}`);
    },
  };

  return { store, rows };
}

describe("Luma guest mapping helpers (#782)", () => {
  it("encodes and parses synthetic clerkUserId without schema", () => {
    expect(lumaClerkUserId("gst-123")).toBe("luma:gst-123");
    expect(parseLumaGuestIdFromClerkUserId("luma:gst-123")).toBe("gst-123");
    expect(parseLumaGuestIdFromClerkUserId("user_clerk")).toBeNull();
    expect(lumaClerkUserId("luma:already")).toBe("luma:already");
  });

  it("maps approval + check-in to RegistrationStatus", () => {
    expect(
      mapLumaGuestToRegistrationStatus({
        approvalStatus: "approved",
        checkedInAt: null,
      }),
    ).toBe("CONFIRMED");
    expect(
      mapLumaGuestToRegistrationStatus({
        approvalStatus: "cancelled",
        checkedInAt: null,
      }),
    ).toBe("CANCELLED");
    expect(
      mapLumaGuestToRegistrationStatus({
        approvalStatus: "refunded",
        checkedInAt: "2026-07-02T00:00:00Z",
      }),
    ).toBe("CANCELLED");
    expect(
      mapLumaGuestToRegistrationStatus({
        approvalStatus: "approved",
        checkedInAt: "2026-07-02T00:00:00Z",
      }),
    ).toBe("CHECKED_IN");
    expect(
      mapLumaGuestToRegistrationStatus({
        approvalStatus: "pending_approval",
        checkedInAt: null,
      }),
    ).toBe("PENDING");
  });

  it("splits names and preserves residual audit payload", () => {
    expect(
      splitGuestName({
        firstName: null,
        lastName: null,
        name: "Ada Lovelace",
        email: "ada@example.com",
      }),
    ).toEqual({ firstName: "Ada", lastName: "Lovelace" });

    const mapped = mapLumaGuestToRegistrationFields(
      guest({
        id: "gst-1",
        email: "Ada@Example.com",
        firstName: "Ada",
        lastName: "Lovelace",
        raw: {
          id: "gst-1",
          user_email: "Ada@Example.com",
          custom_source: "newsletter",
          ticket_type_id: "tt-luma-1",
        },
      }),
    );
    expect(mapped.email).toBe("ada@example.com");
    expect(mapped.clerkUserId).toBe("luma:gst-1");
    expect(mapped.auditPayload.residual).toMatchObject({
      custom_source: "newsletter",
      ticket_type_id: "tt-luma-1",
    });
    expect(isValidImportEmail(mapped.email)).toBe(true);
  });

  it("detects no-op re-imports", () => {
    const mapped = mapLumaGuestToRegistrationFields(
      guest({
        id: "gst-1",
        email: "ada@example.com",
        firstName: "Ada",
        lastName: "Lovelace",
      }),
    );
    expect(
      registrationMatchesLumaImport(
        {
          email: "ada@example.com",
          firstName: "Ada",
          lastName: "Lovelace",
          status: "CONFIRMED",
          checkInAt: null,
        },
        mapped,
      ),
    ).toBe(true);
    expect(
      registrationMatchesLumaImport(
        {
          email: "ada@example.com",
          firstName: "Ada",
          lastName: "Lovelace",
          status: "CANCELLED",
          checkInAt: null,
        },
        mapped,
      ),
    ).toBe(false);
  });
});

describe("importLumaGuestsForEvent (#782)", () => {
  const activities: unknown[] = [];

  beforeEach(() => {
    activities.length = 0;
  });

  const writeActivity = async (input: unknown) => {
    activities.push(input);
    return { ok: true, id: `act_${activities.length}`, created: true };
  };

  it("fresh import creates registrations and activity rows", async () => {
    const { store, rows } = memoryStore();
    const listGuestsPage = vi.fn(async () =>
      okPage([
        guest({
          id: "gst-ada",
          email: "ada@example.com",
          firstName: "Ada",
          lastName: "Lovelace",
        }),
        guest({
          id: "gst-bob",
          email: "bob@example.com",
          name: "Bob Builder",
        }),
      ]),
    );

    const result = await importLumaGuestsForEvent({
      store,
      target: TARGET,
      listGuestsPage,
      writeActivity,
    });

    expect(result.status).toBe("ok");
    expect(result.counts).toMatchObject({
      created: 2,
      updated: 0,
      skipped: 0,
      errored: 0,
      guestsSeen: 2,
      pages: 1,
    });
    expect(rows.size).toBe(2);
    expect(rows.get("luma:gst-ada")?.email).toBe("ada@example.com");
    expect(rows.get("luma:gst-bob")?.firstName).toBe("Bob");

    const importActs = activities.filter(
      (a) =>
        a &&
        typeof a === "object" &&
        (a as { name?: string }).name === "registration.imported",
    );
    expect(importActs).toHaveLength(2);
    const runActs = activities.filter(
      (a) =>
        a &&
        typeof a === "object" &&
        (a as { name?: string }).name === "registration.luma_import_run",
    );
    expect(runActs).toHaveLength(1);
    assertNoSecretLeak(result);
    assertNoSecretLeak(activities);
  });

  it("re-import is a no-op (skipped) without duplicate rows", async () => {
    const existing: LumaImportExistingRegistration = {
      id: "reg_existing",
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      status: "CONFIRMED",
      checkInAt: null,
      clerkUserId: "luma:gst-ada",
    };
    const { store, rows } = memoryStore([existing]);
    const listGuestsPage = vi.fn(async () =>
      okPage([
        guest({
          id: "gst-ada",
          email: "ada@example.com",
          firstName: "Ada",
          lastName: "Lovelace",
        }),
      ]),
    );

    const result = await importLumaGuestsForEvent({
      store,
      target: TARGET,
      listGuestsPage,
      writeActivity,
    });

    expect(result.counts).toMatchObject({
      created: 0,
      updated: 0,
      skipped: 1,
      errored: 0,
    });
    expect(rows.size).toBe(1);
    expect(rows.get("luma:gst-ada")?.id).toBe("reg_existing");
    // Only the run summary — no new registration.imported activity.
    expect(
      activities.filter(
        (a) =>
          a &&
          typeof a === "object" &&
          (a as { name?: string }).name === "registration.imported",
      ),
    ).toHaveLength(0);
  });

  it("cancelled / refunded Luma guests mark Registration CANCELLED", async () => {
    const existing: LumaImportExistingRegistration = {
      id: "reg_existing",
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      status: "CONFIRMED",
      checkInAt: null,
      clerkUserId: "luma:gst-ada",
    };
    const { store, rows } = memoryStore([existing]);
    const listGuestsPage = vi.fn(async () =>
      okPage([
        guest({
          id: "gst-ada",
          email: "ada@example.com",
          firstName: "Ada",
          lastName: "Lovelace",
          approvalStatus: "refunded",
        }),
      ]),
    );

    const result = await importLumaGuestsForEvent({
      store,
      target: TARGET,
      listGuestsPage,
      writeActivity,
    });

    expect(result.counts.updated).toBe(1);
    expect(rows.get("luma:gst-ada")?.status).toBe("CANCELLED");
  });

  it("partial page failure keeps earlier upserts and reports error", async () => {
    const { store, rows } = memoryStore();
    let calls = 0;
    const listGuestsPage = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return okPage(
          [
            guest({
              id: "gst-page1",
              email: "p1@example.com",
              firstName: "Page",
              lastName: "One",
            }),
          ],
          { hasMore: true, nextCursor: "cursor-2" },
        );
      }
      return {
        status: "error" as const,
        message: "Luma server error (HTTP 500).",
        httpStatus: 500,
      };
    });

    const result = await importLumaGuestsForEvent({
      store,
      target: TARGET,
      listGuestsPage,
      writeActivity,
    });

    expect(result.status).toBe("error");
    expect(result.reason).toBe("page_failed");
    expect(result.counts.created).toBe(1);
    expect(result.counts.errored).toBe(1);
    expect(rows.has("luma:gst-page1")).toBe(true);
    expect(listGuestsPage).toHaveBeenCalledTimes(2);
  });

  it("guest-level errors do not abort the rest of the page", async () => {
    const { store, rows } = memoryStore();
    const listGuestsPage = vi.fn(async () =>
      okPage([
        guest({
          id: "gst-bad",
          email: null,
          firstName: "No",
          lastName: "Email",
        }),
        guest({
          id: "gst-good",
          email: "good@example.com",
          firstName: "Good",
          lastName: "Guest",
        }),
      ]),
    );

    const result = await importLumaGuestsForEvent({
      store,
      target: TARGET,
      listGuestsPage,
      writeActivity,
    });

    expect(result.counts.created).toBe(1);
    expect(result.counts.errored).toBe(1);
    expect(rows.has("luma:gst-good")).toBe(true);
    expect(rows.has("luma:gst-bad")).toBe(false);
    expect(result.errors[0]?.message).toMatch(/email/i);
  });

  it("batch path considers configured events only", async () => {
    const { store } = memoryStore();
    const listGuestsPage = vi.fn(async () => okPage([]));
    const batch = await importLumaGuestsBatch({
      store,
      listGuestsPage,
      writeActivity,
      now: new Date("2026-07-27T12:00:00.000Z"),
    });
    expect(batch.considered).toBe(1);
    expect(batch.ranAt).toBe("2026-07-27T12:00:00.000Z");
    expect(batch.results[0]?.eventSlug).toBe("all-things-ai");
  });

  it("imports Luma check-in onto Registration and emits checkin.completed (#783)", async () => {
    const { store, rows } = memoryStore();
    const listGuestsPage = vi.fn(async () =>
      okPage([
        guest({
          id: "gst-checked",
          email: "checked@example.com",
          firstName: "Checked",
          lastName: "In",
          checkedInAt: "2026-07-22T08:00:00.000Z",
          checkInQrCode: "LUMA-DOOR-QR-1",
        }),
      ]),
    );

    const result = await importLumaGuestsForEvent({
      store,
      target: TARGET,
      listGuestsPage,
      writeActivity,
    });

    expect(result.counts.created).toBe(1);
    const row = rows.get("luma:gst-checked");
    expect(row?.status).toBe("CHECKED_IN");
    expect(row?.checkInAt?.toISOString()).toBe("2026-07-22T08:00:00.000Z");
    expect(row?.qrCode).toBe("LUMA-DOOR-QR-1");

    const checkInActs = activities.filter(
      (a) =>
        a &&
        typeof a === "object" &&
        (a as { name?: string }).name === "checkin.completed",
    );
    expect(checkInActs).toHaveLength(1);
    expect(checkInActs[0]).toMatchObject({
      idempotencyKey: `checkin.completed:${row?.id}`,
      fields: expect.objectContaining({ source: "luma" }),
    });
    assertNoSecretLeak(activities);
  });

  it("does not clobber COS door check-in when Luma poll lacks checkedInAt (#783)", async () => {
    const cosAt = new Date("2026-07-22T07:30:00.000Z");
    const existing: LumaImportExistingRegistration = {
      id: "reg_cos_door",
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      status: "CHECKED_IN",
      checkInAt: cosAt,
      clerkUserId: "luma:gst-ada",
      qrCode: "cos-cuid-qr",
    };
    const { store, rows } = memoryStore([existing]);
    const listGuestsPage = vi.fn(async () =>
      okPage([
        guest({
          id: "gst-ada",
          email: "ada@example.com",
          firstName: "Ada",
          lastName: "Lovelace",
          checkedInAt: null,
        }),
      ]),
    );

    const result = await importLumaGuestsForEvent({
      store,
      target: TARGET,
      listGuestsPage,
      writeActivity,
    });

    // Merge preserves CHECKED_IN → row matches → skipped (no write).
    expect(result.counts).toMatchObject({
      updated: 0,
      skipped: 1,
      created: 0,
    });
    expect(rows.get("luma:gst-ada")?.status).toBe("CHECKED_IN");
    expect(rows.get("luma:gst-ada")?.checkInAt).toBe(cosAt);
    expect(
      activities.filter(
        (a) =>
          a &&
          typeof a === "object" &&
          (a as { name?: string }).name === "checkin.completed",
      ),
    ).toHaveLength(0);
  });

  it("updates existing CONFIRMED → CHECKED_IN when Luma later checks in (#783)", async () => {
    const existing: LumaImportExistingRegistration = {
      id: "reg_existing",
      email: "ada@example.com",
      firstName: "Ada",
      lastName: "Lovelace",
      status: "CONFIRMED",
      checkInAt: null,
      clerkUserId: "luma:gst-ada",
    };
    const { store, rows } = memoryStore([existing]);
    const listGuestsPage = vi.fn(async () =>
      okPage([
        guest({
          id: "gst-ada",
          email: "ada@example.com",
          firstName: "Ada",
          lastName: "Lovelace",
          checkedInAt: "2026-07-22T11:00:00.000Z",
        }),
      ]),
    );

    const result = await importLumaGuestsForEvent({
      store,
      target: TARGET,
      listGuestsPage,
      writeActivity,
    });

    expect(result.counts.updated).toBe(1);
    expect(rows.get("luma:gst-ada")?.status).toBe("CHECKED_IN");
    const checkInActs = activities.filter(
      (a) =>
        a &&
        typeof a === "object" &&
        (a as { name?: string }).name === "checkin.completed",
    );
    expect(checkInActs).toHaveLength(1);
    expect(checkInActs[0]).toMatchObject({
      idempotencyKey: "checkin.completed:reg_existing",
    });
  });
});
