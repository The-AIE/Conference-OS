/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * First-run setup wizard server actions (#28): org identity, event
 * quick-create, and starter feature flags. Auth-gate style mirrors
 * tests/unit/setup-hardening-auth.test.ts (the pre-existing pattern for
 * this same "signed-in-and-no-admin-yet OR organizer:admin" gate).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  requireAuth: vi.fn(),
  requireAuthorized: vi.fn(),
  requireAdmin: vi.fn(),
  hasAdminClaimMarker: vi.fn(),
  getUserList: vi.fn(),
  runHardeningPass: vi.fn(),
  organizationFindFirst: vi.fn(),
  organizationUpdate: vi.fn(),
  organizationCreate: vi.fn(),
  pipelineFindUnique: vi.fn(),
  pipelineCreate: vi.fn(),
  stageFindMany: vi.fn(),
  stageCreate: vi.fn(),
  eventCount: vi.fn(),
  eventFindFirst: vi.fn(),
  eventFindUnique: vi.fn(),
  eventUpdate: vi.fn(),
  createEventAction: vi.fn(),
}));

vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({
    users: { getUserList: mocks.getUserList },
  }),
}));

vi.mock("@/lib/authz", () => ({
  requireAuthorized: mocks.requireAuthorized,
}));

vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
  requireAuth: mocks.requireAuth,
}));

vi.mock("@/lib/setup/admin-claim", () => ({
  hasAdminClaimMarker: mocks.hasAdminClaimMarker,
  releaseAdminClaimIfOwner: vi.fn(),
  tryClaimAdminSlot: vi.fn(),
}));

vi.mock("@/lib/hardening", () => ({
  runHardeningPass: mocks.runHardeningPass,
}));

vi.mock("@/app/(admin)/organizer/events/new/actions", () => ({
  createEvent: mocks.createEventAction,
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

// withSerializableRetry (src/lib/prisma-retry.ts) wraps the org
// find-then-create-or-update in prisma.$transaction; the mock `tx` reuses
// the same organization mocks so existing assertions on them still work.
vi.mock("@/lib/db", () => ({
  prisma: {
    organization: {
      findFirst: mocks.organizationFindFirst,
      update: mocks.organizationUpdate,
      create: mocks.organizationCreate,
    },
    event: {
      count: mocks.eventCount,
      findFirst: mocks.eventFindFirst,
      findUnique: mocks.eventFindUnique,
      update: mocks.eventUpdate,
    },
    eulaAcceptance: { findFirst: vi.fn(), create: vi.fn() },
    adminClaim: { create: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
    auditLog: { create: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) =>
      fn({
        organization: {
          findFirst: mocks.organizationFindFirst,
          update: mocks.organizationUpdate,
          create: mocks.organizationCreate,
        },
        crmPipeline: {
          findUnique: mocks.pipelineFindUnique,
          create: mocks.pipelineCreate,
        },
        crmPipelineStageDef: {
          findMany: mocks.stageFindMany,
          create: mocks.stageCreate,
        },
      })
    ),
  },
}));

import { prisma } from "@/lib/db";
import {
  createFirstRunEvent,
  getFirstRunStatus,
  saveFirstRunFeatureFlags,
  saveFirstRunOrgIdentity,
} from "../../src/app/setup/actions";

describe("getFirstRunStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue("user_1");
    mocks.getUserList.mockResolvedValue({ data: [] });
  });

  it("rejects unsigned callers (fail-closed)", async () => {
    mocks.auth.mockResolvedValue({ userId: null });
    mocks.hasAdminClaimMarker.mockResolvedValue(true);
    mocks.requireAuthorized.mockRejectedValue(new Error("Unauthorized"));

    await expect(getFirstRunStatus()).rejects.toThrow(/Unauthorized/);
    expect(mocks.organizationFindFirst).not.toHaveBeenCalled();
    expect(mocks.requireAuth.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.requireAuthorized.mock.invocationCallOrder[0]!,
    );
  });

  it("does not read setup state when requireAuth refuses", async () => {
    mocks.requireAuth.mockRejectedValue(new Error("sign-in required"));

    await expect(getFirstRunStatus()).rejects.toThrow(/sign-in required/);
    expect(mocks.requireAuthorized).not.toHaveBeenCalled();
    expect(mocks.hasAdminClaimMarker).not.toHaveBeenCalled();
    expect(mocks.organizationFindFirst).not.toHaveBeenCalled();
    expect(mocks.getUserList).not.toHaveBeenCalled();
  });

  it("computes 'admin' as the step on a fresh install for a first-run signed-in caller", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_1" });
    mocks.hasAdminClaimMarker.mockResolvedValue(false);
    mocks.organizationFindFirst.mockResolvedValue(null);
    mocks.eventCount.mockResolvedValue(0);
    mocks.eventFindFirst.mockResolvedValue(null);

    const status = await getFirstRunStatus();
    expect(status.step).toBe("admin");
    expect(status.adminExists).toBe(false);
    expect(status.organization).toBeNull();
  });

  it("computes 'complete' once org identity, admin, and an event all exist", async () => {
    mocks.auth.mockResolvedValue({ userId: "user_admin" });
    mocks.hasAdminClaimMarker.mockResolvedValue(true);
    mocks.requireAuthorized.mockResolvedValue("user_admin");
    mocks.organizationFindFirst.mockResolvedValue({
      name: "Space Jam",
      tagline: null,
      logoUrl: null,
    });
    mocks.eventCount.mockResolvedValue(1);
    mocks.eventFindFirst.mockResolvedValue({
      id: "evt_1",
      slug: "space-jam-2027",
      name: "Space Jam 2027",
    });

    const status = await getFirstRunStatus();
    expect(status.step).toBe("complete");
  });
});

describe("saveFirstRunOrgIdentity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUserList.mockResolvedValue({ data: [] });
    mocks.auth.mockResolvedValue({ userId: "user_1" });
    mocks.hasAdminClaimMarker.mockResolvedValue(true);
    mocks.requireAdmin.mockResolvedValue(undefined);
    mocks.organizationCreate.mockResolvedValue({
      id: "org_new",
      name: "Space Jam",
    });
    mocks.pipelineFindUnique.mockResolvedValue(null);
    mocks.pipelineCreate.mockResolvedValue({ id: "pipe-new" });
    mocks.stageFindMany.mockResolvedValue([]);
    mocks.stageCreate.mockImplementation(
      async ({ data }: { data: { key: string } }) => ({
        id: `stage-${data.key}`,
        key: data.key,
      })
    );
  });

  it("rejects a blank name with a field error, and never touches the database", async () => {
    const result = await saveFirstRunOrgIdentity({ name: "  " });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors?.name).toBeTruthy();
    }
    expect(mocks.organizationCreate).not.toHaveBeenCalled();
    expect(mocks.organizationUpdate).not.toHaveBeenCalled();
  });

  it("rejects a malformed logo URL", async () => {
    const result = await saveFirstRunOrgIdentity({
      name: "Space Jam",
      logoUrl: "not a url",
    });
    expect(result.ok).toBe(false);
  });

  it("creates the singleton on first save, writing only name/tagline/logoUrl", async () => {
    mocks.organizationFindFirst.mockResolvedValue(null);
    const result = await saveFirstRunOrgIdentity({
      name: "Space Jam",
      tagline: "The conference",
      logoUrl: "https://example.com/logo.svg",
    });
    expect(result.ok).toBe(true);
    expect(mocks.organizationCreate).toHaveBeenCalledTimes(1);
    const data = mocks.organizationCreate.mock.calls[0][0].data;
    expect(data.name).toBe("Space Jam");
    expect(data.tagline).toBe("The conference");
    expect(data.logoUrl).toBe("https://example.com/logo.svg");
    expect(mocks.organizationUpdate).not.toHaveBeenCalled();
  });

  it("updates the existing singleton without recreating it (a full-form save: omitted optional fields are stored as null, matching the wizard's own form which always hydrates from the current record first)", async () => {
    mocks.organizationFindFirst.mockResolvedValue({ id: "org_1" });
    const result = await saveFirstRunOrgIdentity({ name: "Space Jam" });
    expect(result.ok).toBe(true);
    expect(mocks.organizationUpdate).toHaveBeenCalledWith({
      where: { id: "org_1" },
      data: { name: "Space Jam", tagline: null, logoUrl: null },
    });
    expect(mocks.organizationCreate).not.toHaveBeenCalled();
  });

  it("requires an admin, so a signed-in non-admin cannot brand the site during first run", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));
    await expect(saveFirstRunOrgIdentity({ name: "Space Jam" })).rejects.toThrow(
      /Unauthorized/
    );
    expect(mocks.organizationCreate).not.toHaveBeenCalled();
    expect(mocks.organizationUpdate).not.toHaveBeenCalled();
  });

  it("runs the find-then-create-or-update inside a serializable transaction, retrying once on a P2034 write conflict (two concurrent first-run saves racing to create the singleton)", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const transactionMock = prisma.$transaction as any;
    const { Prisma } = await import("@prisma/client");
    let calls = 0;
    transactionMock.mockImplementationOnce(async () => {
      calls += 1;
      throw new Prisma.PrismaClientKnownRequestError("conflict", {
        code: "P2034",
        clientVersion: "test",
      });
    });
    mocks.organizationFindFirst.mockResolvedValue(null);

    const result = await saveFirstRunOrgIdentity({ name: "Space Jam" });

    expect(result.ok).toBe(true);
    expect(calls).toBe(1); // the throwing call
    expect(transactionMock).toHaveBeenCalledTimes(2); // 1 conflict + 1 real retry that ran fn()
    expect(mocks.organizationCreate).toHaveBeenCalledTimes(1); // only the successful retry actually created a row
  });
});

describe("createFirstRunEvent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue(undefined);
  });

  it("rejects a blank name without calling requireAdmin's downstream work", async () => {
    const result = await createFirstRunEvent({ name: "  ", startDate: "2027-03-01" });
    expect(result.success).toBe(false);
  });

  it("rejects an unparsable start date", async () => {
    const result = await createFirstRunEvent({
      name: "Space Jam",
      startDate: "not-a-date",
    });
    expect(result.success).toBe(false);
  });

  it("uses the base slug when it is free, and creates with a one-day default end date", async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    mocks.createEventAction.mockResolvedValue({ success: true, eventId: "evt_1" });

    const result = await createFirstRunEvent({
      name: "Space Jam 2027",
      startDate: "2027-03-01",
    });

    expect(result.success).toBe(true);
    expect(mocks.createEventAction).toHaveBeenCalledTimes(1);
    const call = mocks.createEventAction.mock.calls[0][0];
    expect(call.slug).toBe("space-jam-2027");
    expect(call.startDate.toISOString()).toBe("2027-03-01T00:00:00.000Z");
    expect(call.endDate.toISOString()).toBe("2027-03-02T00:00:00.000Z");
    expect(call.status).toBe("DRAFT");
    // No theme preset requested -> no follow-up update.
    expect(mocks.eventUpdate).not.toHaveBeenCalled();
  });

  it("dedupes the slug when the base slug is already taken", async () => {
    mocks.eventFindUnique
      .mockResolvedValueOnce({ id: "existing" }) // base taken
      .mockResolvedValueOnce(null); // -2 free
    mocks.createEventAction.mockResolvedValue({ success: true, eventId: "evt_2" });

    const result = await createFirstRunEvent({
      name: "Space Jam",
      startDate: "2027-03-01",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.slug).toBe("space-jam-2");
    }
  });

  it("applies the chosen theme preset to the newly created event", async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    mocks.createEventAction.mockResolvedValue({ success: true, eventId: "evt_3" });

    await createFirstRunEvent({
      name: "Space Jam",
      startDate: "2027-03-01",
      themePresetId: "dark",
    });

    expect(mocks.eventUpdate).toHaveBeenCalledTimes(1);
    const data = mocks.eventUpdate.mock.calls[0][0].data;
    expect(data.themeFont).toBe("space-grotesk");
  });

  it("still reports success when the event was created but the cosmetic theme-preset update fails (the event itself already exists by then — that's the outcome that matters)", async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    mocks.createEventAction.mockResolvedValue({ success: true, eventId: "evt_4" });
    mocks.eventUpdate.mockRejectedValueOnce(new Error("transient DB error"));
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await createFirstRunEvent({
      name: "Space Jam",
      startDate: "2027-03-01",
      themePresetId: "corporate",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.eventId).toBe("evt_4");
    }
    expect(mocks.eventUpdate).toHaveBeenCalledTimes(1); // the update was attempted
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1); // and the failure was logged, not silently dropped
    consoleErrorSpy.mockRestore();
  });

  it("propagates a failure from the underlying createEvent action", async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    mocks.createEventAction.mockResolvedValue({
      success: false,
      error: "An event with this slug already exists",
    });

    const result = await createFirstRunEvent({
      name: "Space Jam",
      startDate: "2027-03-01",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toMatch(/already exists/);
    }
  });
});

describe("saveFirstRunFeatureFlags", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue(undefined);
  });

  it("returns an error when the event does not exist", async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    const result = await saveFirstRunFeatureFlags("evt_missing", {
      testimonials: true,
    });
    expect(result.success).toBe(false);
  });

  it("writes only known FEATURE_FLAGS keys, silently dropping anything else", async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: "evt_1",
      slug: "space-jam",
      features: null,
    });

    const hostileInput = JSON.parse(
      '{"testimonials": true, "not_a_real_flag": true}'
    );
    const result = await saveFirstRunFeatureFlags("evt_1", hostileInput);

    expect(result.success).toBe(true);
    const written = mocks.eventUpdate.mock.calls[0][0].data.features;
    expect(written).toEqual({ testimonials: true });
    expect(Object.prototype.hasOwnProperty.call(written, "not_a_real_flag")).toBe(
      false
    );
  });

  it("merges onto existing features rather than clobbering them", async () => {
    mocks.eventFindUnique.mockResolvedValue({
      id: "evt_1",
      slug: "space-jam",
      features: { sms_suite: true },
    });

    await saveFirstRunFeatureFlags("evt_1", { testimonials: true });

    const written = mocks.eventUpdate.mock.calls[0][0].data.features;
    expect(written).toEqual({ sms_suite: true, testimonials: true });
  });

  it("requires admin", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));
    await expect(saveFirstRunFeatureFlags("evt_1", {})).rejects.toThrow(/Unauthorized/);
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
  });
});
