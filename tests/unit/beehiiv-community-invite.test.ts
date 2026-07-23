/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it, vi } from "vitest";
import {
  hasExplicitCommunityInviteConsent,
  inviteRegistrationToCommunity,
  shouldEnqueueCommunityInvite,
  type CommunityInviteDeps,
} from "@/lib/esp/beehiiv-community-invite";
import {
  createBeehiivCommunityClient,
  type BeehiivCommunityClientOptions,
} from "@/lib/esp/beehiiv-community";
import type { CommPreferenceDb } from "@/lib/comm-preferences";

const SECRET = "bh_secret_invite_test";
const ENV = {
  BEEHIIV_API_KEY: SECRET,
  BEEHIIV_PUBLICATION_ID: "pub_inv",
};

function mockStore(options: {
  registration?: Record<string, unknown> | null;
  integration?: { enabled: boolean; config: unknown } | null;
  alreadyInvited?: boolean;
  /** When set, backs hasExplicitCommunityInviteConsent / default consent path. */
  communityOptedIn?: boolean | null;
}) {
  const domainCreates: unknown[] = [];
  const findUniquePref = vi.fn(async () => {
    if (options.communityOptedIn === undefined) return null;
    if (options.communityOptedIn === null) return null;
    return { optedIn: options.communityOptedIn };
  });
  return {
    domainCreates,
    findUniquePref,
    store: {
      eventIntegration: {
        findUnique: vi.fn(async () => options.integration ?? null),
      },
      registration: {
        findUnique: vi.fn(async () => options.registration ?? null),
      },
      domainEvent: {
        findFirst: vi.fn(async () =>
          options.alreadyInvited ? { id: "de_1" } : null,
        ),
        create: vi.fn(async ({ data }: { data: unknown }) => {
          domainCreates.push(data);
          return { id: "de_new" };
        }),
      },
      commPreference: {
        findUnique: findUniquePref,
      },
    } as unknown as CommunityInviteDeps["store"],
  };
}

const enabledIntegration = {
  enabled: true,
  config: { inviteOnRegistration: "true" },
} as const;

function inviteCapableClient(
  fetchImpl: ReturnType<typeof vi.fn>,
  opts: BeehiivCommunityClientOptions,
) {
  return createBeehiivCommunityClient({
    ...opts,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    capabilities: {
      create_community_invite: {
        supported: true,
        method: "POST",
        pathTemplate: "/publications/{publicationId}/community/invites",
        notes: "test",
      },
    },
  });
}

describe("shouldEnqueueCommunityInvite", () => {
  it("requires enabled integration + inviteOnRegistration + confirmed status", () => {
    expect(
      shouldEnqueueCommunityInvite({
        integrationEnabled: true,
        config: { inviteOnRegistration: "true" },
        registrationStatus: "CONFIRMED",
      }),
    ).toBe(true);
    expect(
      shouldEnqueueCommunityInvite({
        integrationEnabled: false,
        config: { inviteOnRegistration: "true" },
        registrationStatus: "CONFIRMED",
      }),
    ).toBe(false);
    expect(
      shouldEnqueueCommunityInvite({
        integrationEnabled: true,
        config: { inviteOnRegistration: "false" },
        registrationStatus: "CONFIRMED",
      }),
    ).toBe(false);
    expect(
      shouldEnqueueCommunityInvite({
        integrationEnabled: true,
        config: { inviteOnRegistration: "true" },
        registrationStatus: "PENDING",
      }),
    ).toBe(false);
  });

  it("does not enqueue when event ESP is disabled", () => {
    expect(
      shouldEnqueueCommunityInvite({
        integrationEnabled: true,
        config: { inviteOnRegistration: "true" },
        registrationStatus: "CONFIRMED",
        espEnabled: false,
      }),
    ).toBe(false);
    expect(
      shouldEnqueueCommunityInvite({
        integrationEnabled: true,
        config: { inviteOnRegistration: "true" },
        registrationStatus: "CONFIRMED",
        espEnabled: true,
      }),
    ).toBe(true);
  });
});

describe("hasExplicitCommunityInviteConsent", () => {
  it("is fail-closed: missing row or optedOut → false; explicit true → true", async () => {
    const findUnique = vi.fn();
    const db = {
      commPreference: { findUnique },
    } as unknown as CommPreferenceDb;

    findUnique.mockResolvedValueOnce(null);
    expect(
      await hasExplicitCommunityInviteConsent("ada@example.com", db),
    ).toBe(false);

    findUnique.mockResolvedValueOnce({ optedIn: false });
    expect(
      await hasExplicitCommunityInviteConsent("ada@example.com", db),
    ).toBe(false);

    findUnique.mockResolvedValueOnce({ optedIn: true });
    expect(
      await hasExplicitCommunityInviteConsent("ada@example.com", db),
    ).toBe(true);

    expect(findUnique).toHaveBeenCalledWith({
      where: {
        email_channel_category: {
          email: "ada@example.com",
          channel: "email",
          category: "community",
        },
      },
      select: { optedIn: true },
    });
  });
});

describe("inviteRegistrationToCommunity", () => {
  const baseReg = {
    id: "reg_1",
    email: "ada@example.com",
    firstName: "Ada",
    lastName: "Lovelace",
    status: "CONFIRMED",
    eventId: "evt_1",
    event: {
      id: "evt_1",
      slug: "demo",
      espEnabled: true,
      espProvider: "BEEHIIV" as const,
    },
  };

  it("skips when registration missing", async () => {
    const { store } = mockStore({ registration: null });
    const result = await inviteRegistrationToCommunity("missing", {
      store,
      env: ENV,
      ensureSubscriber: false,
    });
    expect(result).toMatchObject({
      status: "skipped",
      reason: "registration_not_found",
    });
  });

  it("skips when integration disabled or invite off", async () => {
    const { store } = mockStore({
      registration: baseReg,
      integration: {
        enabled: true,
        config: { inviteOnRegistration: "false" },
      },
      communityOptedIn: true,
    });
    const off = await inviteRegistrationToCommunity("reg_1", {
      store,
      env: ENV,
      ensureSubscriber: false,
    });
    expect(off).toMatchObject({ status: "skipped", reason: "invite_off" });

    const { store: store2 } = mockStore({
      registration: baseReg,
      integration: {
        enabled: false,
        config: { inviteOnRegistration: "true" },
      },
      communityOptedIn: true,
    });
    const disabled = await inviteRegistrationToCommunity("reg_1", {
      store: store2,
      env: ENV,
      ensureSubscriber: false,
    });
    expect(disabled).toMatchObject({
      status: "skipped",
      reason: "integration_disabled",
    });
  });

  it("skips as integration_disabled when event espEnabled is false (no network)", async () => {
    const fetchImpl = vi.fn();
    const { store } = mockStore({
      registration: {
        ...baseReg,
        event: { ...baseReg.event, espEnabled: false },
      },
      integration: enabledIntegration,
      communityOptedIn: true,
    });
    const result = await inviteRegistrationToCommunity("reg_1", {
      store,
      env: ENV,
      ensureSubscriber: false,
      clientFactory: (opts) => inviteCapableClient(fetchImpl, opts),
    });
    expect(result).toMatchObject({
      status: "skipped",
      reason: "integration_disabled",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("skips as opted_out when community consent absent (no network)", async () => {
    const fetchImpl = vi.fn();
    const { store, domainCreates, findUniquePref } = mockStore({
      registration: baseReg,
      integration: enabledIntegration,
      // no communityOptedIn → findUnique returns null → fail closed
    });
    const result = await inviteRegistrationToCommunity("reg_1", {
      store,
      env: ENV,
      ensureSubscriber: false,
      clientFactory: (opts) => inviteCapableClient(fetchImpl, opts),
    });
    expect(result).toMatchObject({
      status: "skipped",
      reason: "opted_out",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(domainCreates).toHaveLength(0);
    expect(findUniquePref).toHaveBeenCalled();
  });

  it("skips as opted_out when community preference is optedIn=false", async () => {
    const fetchImpl = vi.fn();
    const { store } = mockStore({
      registration: baseReg,
      integration: enabledIntegration,
      communityOptedIn: false,
    });
    const result = await inviteRegistrationToCommunity("reg_1", {
      store,
      env: ENV,
      ensureSubscriber: false,
      clientFactory: (opts) => inviteCapableClient(fetchImpl, opts),
    });
    expect(result).toMatchObject({
      status: "skipped",
      reason: "opted_out",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("skips already invited (idempotent)", async () => {
    const { store } = mockStore({
      registration: baseReg,
      alreadyInvited: true,
      integration: enabledIntegration,
      communityOptedIn: true,
    });
    const result = await inviteRegistrationToCommunity("reg_1", {
      store,
      env: ENV,
      ensureSubscriber: false,
    });
    expect(result).toMatchObject({
      status: "skipped",
      reason: "already_invited",
    });
  });

  it("no-ops as not_configured when API key unset", async () => {
    const { store } = mockStore({
      registration: baseReg,
      integration: enabledIntegration,
      communityOptedIn: true,
    });
    const result = await inviteRegistrationToCommunity("reg_1", {
      store,
      env: {},
      ensureSubscriber: false,
    });
    expect(result).toMatchObject({
      status: "skipped",
      reason: "not_configured",
    });
  });

  it("skips not_supported without writing domain event when API capability off", async () => {
    const { store, domainCreates } = mockStore({
      registration: baseReg,
      integration: {
        enabled: true,
        config: {
          inviteOnRegistration: "true",
          segmentId: "seg_1",
          codeOfConductUrl: "https://example.com/coc",
        },
      },
      communityOptedIn: true,
    });
    const result = await inviteRegistrationToCommunity("reg_1", {
      store,
      env: ENV,
      ensureSubscriber: false,
    });
    expect(result).toMatchObject({
      status: "skipped",
      reason: "not_supported",
    });
    expect(domainCreates).toHaveLength(0);
  });

  it("invites and records domain event when consent present + capability enabled", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: { id: "inv_99", email: "ada@example.com", status: "pending" },
      }),
    });
    const { store, domainCreates } = mockStore({
      registration: baseReg,
      integration: {
        enabled: true,
        config: {
          inviteOnRegistration: "true",
          segmentId: "seg_1",
        },
      },
      communityOptedIn: true,
    });

    const result = await inviteRegistrationToCommunity("reg_1", {
      store,
      env: ENV,
      ensureSubscriber: false,
      clientFactory: (opts: BeehiivCommunityClientOptions) =>
        inviteCapableClient(fetchImpl, opts),
    });

    expect(result.status).toBe("invited");
    if (result.status === "invited") {
      expect(result.email).toBe("ada@example.com");
      expect(result.inviteId).toBe("inv_99");
    }
    expect(domainCreates).toHaveLength(1);
    const created = domainCreates[0] as {
      name: string;
      payload: { registrationId: string };
    };
    expect(created.name).toBe("beehiiv.community.invite");
    expect(created.payload.registrationId).toBe("reg_1");
    expect(fetchImpl).toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it("respects hasCommunityInviteConsent override (present → invite)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: { id: "inv_1", email: "ada@example.com", status: "pending" },
      }),
    });
    const { store } = mockStore({
      registration: baseReg,
      integration: enabledIntegration,
      communityOptedIn: false, // store would deny; override wins
    });
    const result = await inviteRegistrationToCommunity("reg_1", {
      store,
      env: ENV,
      ensureSubscriber: false,
      hasCommunityInviteConsent: async () => true,
      clientFactory: (opts) => inviteCapableClient(fetchImpl, opts),
    });
    expect(result.status).toBe("invited");
    expect(fetchImpl).toHaveBeenCalled();
  });
});
