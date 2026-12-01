/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as fieldMapping from "@/lib/esp/field-mapping";

const mocks = vi.hoisted(() => ({
  registrationFindUnique: vi.fn(),
  registrationFindMany: vi.fn(),
  registrationUpdate: vi.fn(),
  registrationQuestionFindMany: vi.fn(),
  eventFindUnique: vi.fn(),
  eventIntegrationFindUnique: vi.fn(),
  espSyncCreate: vi.fn(),
  getEspProvider: vi.fn(),
  providerGetContact: vi.fn(),
  providerApplyTag: vi.fn(),
  providerAddContact: vi.fn(),
  providerUpdateContact: vi.fn(),
  resolveEspBinding: vi.fn(),
  buildSourceData: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    registration: {
      findUnique: mocks.registrationFindUnique,
      findMany: mocks.registrationFindMany,
      update: mocks.registrationUpdate,
    },
    registrationQuestion: {
      findMany: mocks.registrationQuestionFindMany,
    },
    event: {
      findUnique: mocks.eventFindUnique,
    },
    eventIntegration: {
      findUnique: mocks.eventIntegrationFindUnique,
    },
    espSync: {
      create: mocks.espSyncCreate,
    },
  },
}));

vi.mock("@/lib/esp/index", () => ({
  getEspProvider: mocks.getEspProvider,
}));

// #658 moved ESP config resolution to a deployment-wide singleton;
// syncRegistration() now calls resolveEspBinding() before syncing. Mock it
// at the module boundary and default to passing the eventFallback through,
// reproducing this suite's pre-#658 behavior (no site-level row in tests).
vi.mock("@/lib/site-integration-settings", () => ({
  resolveEspBinding: mocks.resolveEspBinding,
}));

vi.mock('@/lib/esp/field-mapping', async importOriginal => {
  const actual = await importOriginal<typeof fieldMapping>();
  return { ...actual, buildSourceData: mocks.buildSourceData.mockImplementation(actual.buildSourceData) };
});

// syncRegistration / bulkSyncEvent imported after the mocks above are registered.
import { bulkSyncEvent, syncRegistration } from "../../src/lib/esp/sync";

const BASE_REGISTRATION = {
  id: "reg_1",
  email: "attendee@example.com",
  firstName: "Ada",
  lastName: "Lovelace",
  organization: "Analytical Engines Inc",
  jobTitle: "Engineer",
  espSynced: false,
  checkInAt: null,
  answers: [] as { questionId: string; value: unknown }[],
  event: {
    id: "evt_1",
    slug: "test-event",
    espProvider: "BEEHIIV",
    espListId: "pub_123",
    espEnabled: true,
  },
  ticketType: { name: "General" },
};

function mockProvider() {
  mocks.getEspProvider.mockResolvedValue({
    getContact: mocks.providerGetContact,
    applyTag: mocks.providerApplyTag,
    addContact: mocks.providerAddContact,
    updateContact: mocks.providerUpdateContact,
    removeTag: vi.fn(),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockProvider();
  mocks.registrationFindUnique.mockResolvedValue(BASE_REGISTRATION);
  mocks.registrationQuestionFindMany.mockResolvedValue([]);
  mocks.eventIntegrationFindUnique.mockResolvedValue(null);
  mocks.resolveEspBinding.mockImplementation(
    async (opts?: { eventFallback?: unknown }) =>
      opts?.eventFallback ?? { espEnabled: false, espProvider: null, espListId: null }
  );
  mocks.espSyncCreate.mockResolvedValue({});
  mocks.registrationUpdate.mockResolvedValue({});
  mocks.providerAddContact.mockResolvedValue({
    externalId: "ext_1",
    email: BASE_REGISTRATION.email,
  });
  mocks.providerUpdateContact.mockResolvedValue({
    externalId: "ext_1",
    email: BASE_REGISTRATION.email,
  });
});

describe("syncRegistration — field mapping (#80)", () => {
  it("passes the resolved ESP binding's list id into getEspProvider (#658)", async () => {
    mocks.providerGetContact.mockResolvedValue(null);
    mocks.resolveEspBinding.mockResolvedValue({
      espEnabled: true,
      espProvider: "BEEHIIV",
      espListId: "site_level_pub_id",
    });

    await syncRegistration("reg_1");

    // Regression guard: getEspProvider must receive the RESOLVED binding's
    // list id, not just the provider name — otherwise BeehiivProvider
    // silently falls back to the BEEHIIV_PUBLICATION_ID env var and #658's
    // site-level override has no effect on the actual sync call.
    expect(mocks.getEspProvider).toHaveBeenCalledWith(
      "BEEHIIV",
      "site_level_pub_id"
    );
  });

  it("new contact, no mappings configured: customFields stays unset (zero behavior change)", async () => {
    mocks.providerGetContact.mockResolvedValue(null);

    const result = await syncRegistration("reg_1");

    expect(result.success).toBe(true);
    expect(mocks.eventIntegrationFindUnique).toHaveBeenCalledTimes(1);
    const addContactArg = mocks.providerAddContact.mock.calls[0][0];
    expect(addContactArg.customFields).toBeUndefined();
  });

  it("new contact, mappings configured: computed customFields flow into addContact", async () => {
    mocks.providerGetContact.mockResolvedValue(null);
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        fieldMappings: [
          { id: "r1", source: "ticketTypeName", target: "ticket_tier", transform: "copy" },
        ],
      },
    });

    await syncRegistration("reg_1");

    const addContactArg = mocks.providerAddContact.mock.calls[0][0];
    expect(addContactArg.customFields).toEqual({ ticket_tier: "General" });
  });

  it("existing contact, no mappings configured: updateContact is never called (unchanged behavior)", async () => {
    mocks.providerGetContact.mockResolvedValue({
      externalId: "ext_existing",
      email: BASE_REGISTRATION.email,
      tags: [],
      customFields: {},
    });

    const result = await syncRegistration("reg_1");

    expect(result.success).toBe(true);
    expect(mocks.providerApplyTag).toHaveBeenCalledWith("ext_existing", "General");
    expect(mocks.providerUpdateContact).not.toHaveBeenCalled();
    expect(mocks.providerAddContact).not.toHaveBeenCalled();
  });

  it("existing contact, mappings configured: updateContact IS called with the computed fields (new #80 behavior)", async () => {
    mocks.providerGetContact.mockResolvedValue({
      externalId: "ext_existing",
      email: BASE_REGISTRATION.email,
      tags: [],
      customFields: {},
    });
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        fieldMappings: [
          { id: "r1", source: "checkedIn", target: "checked_in_flag", transform: "copy" },
        ],
      },
    });

    const result = await syncRegistration("reg_1");

    expect(result.success).toBe(true);
    expect(mocks.providerUpdateContact).toHaveBeenCalledWith({
      email: BASE_REGISTRATION.email,
      customFields: { checked_in_flag: "false" },
    });
  });

  it("drops a question-sourced mapping while custom-question mapping is gated off (#80 code review round 6)", async () => {
    // CUSTOM_QUESTION_MAPPING_ENABLED is permanently false (#989 — see
    // its doc comment in field-mapping.ts) — even though
    // the question exists, has an active answer, and a mapping rule was
    // configured for it, syncRegistration must not include it: the
    // catalog it builds allowedSourceKeys from gets an empty question
    // list regardless of what registrationQuestion.findMany returns.
    mocks.providerGetContact.mockResolvedValue(null);
    mocks.registrationFindUnique.mockResolvedValue({
      ...BASE_REGISTRATION,
      answers: [{ questionId: "q1", value: "Vegan" }],
    });
    mocks.registrationQuestionFindMany.mockResolvedValue([
      { id: "q1", label: "Dietary restrictions" },
    ]);
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        fieldMappings: [
          { id: "r1", source: "question:q1", target: "diet", transform: "copy" },
        ],
      },
    });

    await syncRegistration("reg_1");

    const addContactArg = mocks.providerAddContact.mock.calls[0][0];
    expect(addContactArg.customFields).toBeUndefined();
  });

  it("drops a stored rule referencing a since-deleted question rather than failing the sync", async () => {
    mocks.providerGetContact.mockResolvedValue(null);
    mocks.registrationQuestionFindMany.mockResolvedValue([]); // question no longer exists
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        fieldMappings: [
          { id: "r1", source: "question:deleted", target: "gone", transform: "copy" },
        ],
      },
    });

    const result = await syncRegistration("reg_1");

    expect(result.success).toBe(true);
    const addContactArg = mocks.providerAddContact.mock.calls[0][0];
    expect(addContactArg.customFields).toBeUndefined();
  });

  it("excludes question mappings without querying answers or question labels (#80 code review)", async () => {
    mocks.providerGetContact.mockResolvedValue(null);
    // The question still exists but is deactivated — findMany with the
    // real { active: true } filter would return [], simulated here.
    mocks.registrationQuestionFindMany.mockResolvedValue([]);
    mocks.eventIntegrationFindUnique.mockResolvedValue({
      config: {
        fieldMappings: [
          { id: "r1", source: "question:q1", target: "diet_flag", transform: "copy" },
        ],
      },
    });

    await syncRegistration("reg_1");

    expect(mocks.registrationQuestionFindMany).not.toHaveBeenCalled();
    const addContactArg = mocks.providerAddContact.mock.calls[0][0];
    expect(addContactArg.customFields).toBeUndefined();
  });

  it("never queries EventIntegration/RegistrationQuestion for a non-Beehiiv provider", async () => {
    mocks.registrationFindUnique.mockResolvedValue({
      ...BASE_REGISTRATION,
      event: { ...BASE_REGISTRATION.event, espProvider: "KIT" },
    });
    mocks.providerGetContact.mockResolvedValue(null);

    await syncRegistration("reg_1");

    expect(mocks.eventIntegrationFindUnique).not.toHaveBeenCalled();
    expect(mocks.registrationQuestionFindMany).not.toHaveBeenCalled();
  });

  it("uses a pre-resolved binding when provided and skips resolveEspBinding (#1253)", async () => {
    mocks.providerGetContact.mockResolvedValue(null);
    const preResolved = {
      espEnabled: true,
      espProvider: "BEEHIIV" as const,
      espListId: "pre_resolved_pub",
    };

    const result = await syncRegistration("reg_1", preResolved);

    expect(result.success).toBe(true);
    expect(mocks.resolveEspBinding).not.toHaveBeenCalled();
    expect(mocks.getEspProvider).toHaveBeenCalledWith(
      "BEEHIIV",
      "pre_resolved_pub",
    );
  });
});

describe("bulkSyncEvent — binding resolved once (#1253)", () => {
  it("calls resolveEspBinding exactly once for an N-registration bulk sync", async () => {
    // N > 1 so a regression that re-resolves per registration would fail
    // this assertion (old behavior: N binding resolutions for N regs).
    const registrationIds = ["reg_a", "reg_b", "reg_c"];
    mocks.eventFindUnique.mockResolvedValue({
      id: "evt_1",
      slug: "test-event",
      espProvider: "BEEHIIV",
      espListId: "pub_123",
      espEnabled: true,
    });
    mocks.registrationFindMany.mockResolvedValue(
      registrationIds.map((id) => ({ id })),
    );
    mocks.registrationFindUnique.mockImplementation(
      async ({ where }: { where: { id: string } }) => ({
        ...BASE_REGISTRATION,
        id: where.id,
        email: `${where.id}@example.com`,
      }),
    );
    mocks.providerGetContact.mockResolvedValue(null);
    mocks.providerAddContact.mockResolvedValue({
      externalId: "ext_bulk",
      email: "bulk@example.com",
    });

    const result = await bulkSyncEvent("test-event");

    expect(result.total).toBe(3);
    expect(result.synced).toBe(3);
    expect(result.failed).toBe(0);
    // The readiness gate at the top of bulkSyncEvent is the sole
    // resolveEspBinding call; each syncRegistration reuses that binding.
    expect(mocks.resolveEspBinding).toHaveBeenCalledTimes(1);
    // Sanity: we actually walked all three registrations (would still
    // pass call-count alone if the loop early-exited after one success).
    expect(mocks.registrationFindUnique).toHaveBeenCalledTimes(3);
  });
});


it('syncs mapped ticket fields despite malformed answer ciphertext (#534)', async () => {
  mocks.providerGetContact.mockResolvedValue(null);
  mocks.registrationFindUnique.mockResolvedValue({ ...BASE_REGISTRATION, answers: [{ questionId: 'q1', value: 'enc:v1:AAAA' }] });
  mocks.registrationQuestionFindMany.mockResolvedValue([{ id: 'q1', label: 'Dietary needs' }]);
  mocks.eventIntegrationFindUnique.mockResolvedValue({ config: { fieldMappings: [
    { id: 'r1', source: 'ticketTypeName', target: 'ticket_tier', transform: 'copy' },
  ] } });
  expect((await syncRegistration('reg_1')).success).toBe(true);
  expect(mocks.buildSourceData.mock.calls[0][0].answers).toEqual([]);
  expect(mocks.providerAddContact.mock.calls[0][0].customFields).toEqual({ ticket_tier: 'General' });
});

it('drops deactivated sealed answers before building ESP source data (#534)', async () => {
  mocks.providerGetContact.mockResolvedValue(null);
  mocks.registrationFindUnique.mockResolvedValue({ ...BASE_REGISTRATION, answers: [{ questionId: 'inactive', value: 'enc:v1:AAAA' }] });
  mocks.registrationQuestionFindMany.mockResolvedValue([]);
  mocks.eventIntegrationFindUnique.mockResolvedValue({ config: { fieldMappings: [
    { id: 'r1', source: 'ticketTypeName', target: 'ticket_tier', transform: 'copy' },
  ] } });
  expect((await syncRegistration('reg_1')).success).toBe(true);
  expect(mocks.buildSourceData.mock.calls[0][0].answers).toEqual([]);
  expect(mocks.buildSourceData.mock.calls[0][0].answers).toEqual([]);
  expect(mocks.providerAddContact.mock.calls[0][0].customFields).toEqual({ ticket_tier: 'General' });
});
