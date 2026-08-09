/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CLERK_PAGE_DELAY_MS,
  buildEphemeralImportMetadata,
  createOrLinkClerkUser,
  isEphemeralImportedClerkUser,
  planCreateOrLinkClerkUser,
  type ClerkUsersClient,
} from "@/lib/ephemeral-clerk-user";

function mockClerk(overrides?: Partial<ClerkUsersClient>): {
  client: ClerkUsersClient;
  getUserList: ReturnType<typeof vi.fn>;
  createUser: ReturnType<typeof vi.fn>;
  getUser: ReturnType<typeof vi.fn>;
} {
  const getUserList = vi.fn().mockResolvedValue({ data: [] });
  const createUser = vi.fn().mockResolvedValue({ id: "user_created" });
  const getUser = vi.fn();
  return {
    client: {
      getUserList,
      createUser,
      getUser,
      ...overrides,
    },
    getUserList,
    createUser,
    getUser,
  };
}

const noSleep = async () => undefined;

describe("isEphemeralImportedClerkUser / buildEphemeralImportMetadata", () => {
  it("detects importedFrom stamp", () => {
    expect(
      isEphemeralImportedClerkUser({
        importedFrom: "eventbrite",
        importedAt: "2026-08-08T00:00:00.000Z",
      }),
    ).toBe(true);
    expect(isEphemeralImportedClerkUser({ role: "attendee" })).toBe(false);
    expect(isEphemeralImportedClerkUser(null)).toBe(false);
    expect(isEphemeralImportedClerkUser({ importedFrom: "  " })).toBe(false);
  });

  it("builds consistent metadata shape", () => {
    const meta = buildEphemeralImportMetadata({
      importedFrom: "eventbrite",
      importedAt: "2026-08-08T12:00:00.000Z",
    });
    expect(meta).toEqual({
      importedFrom: "eventbrite",
      importedAt: "2026-08-08T12:00:00.000Z",
    });
  });
});

describe("createOrLinkClerkUser (#1144)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("links an existing Clerk user by email (idempotent, no create)", async () => {
    const { client, getUserList, createUser } = mockClerk();
    getUserList.mockResolvedValue({
      data: [{ id: "user_existing", publicMetadata: { role: "attendee" } }],
    });

    const first = await createOrLinkClerkUser(
      "Ada@Example.COM",
      "Ada",
      "Lovelace",
      { importedFrom: "eventbrite" },
      { clerk: client, sleep: noSleep, pageDelayMs: 0 },
    );
    const second = await createOrLinkClerkUser(
      "ada@example.com",
      "Ada",
      "Lovelace",
      { importedFrom: "eventbrite" },
      { clerk: client, sleep: noSleep, pageDelayMs: 0 },
    );

    expect(first).toEqual({ clerkUserId: "user_existing", outcome: "linked" });
    expect(second).toEqual({ clerkUserId: "user_existing", outcome: "linked" });
    expect(createUser).not.toHaveBeenCalled();
    expect(getUserList).toHaveBeenCalledWith({
      emailAddress: ["ada@example.com"],
      limit: 10,
    });
  });

  it("creates an ephemeral user when none exists, with import metadata", async () => {
    const { client, getUserList, createUser } = mockClerk();
    getUserList.mockResolvedValue({ data: [] });
    createUser.mockResolvedValue({ id: "user_ephemeral" });

    const result = await createOrLinkClerkUser(
      "new@example.com",
      "New",
      "Person",
      {
        importedFrom: "eventbrite",
        importedAt: "2026-08-08T15:00:00.000Z",
      },
      { clerk: client, sleep: noSleep, pageDelayMs: 0 },
    );

    expect(result).toEqual({
      clerkUserId: "user_ephemeral",
      outcome: "created",
    });
    expect(createUser).toHaveBeenCalledOnce();
    expect(createUser).toHaveBeenCalledWith({
      emailAddress: ["new@example.com"],
      firstName: "New",
      lastName: "Person",
      publicMetadata: {
        importedFrom: "eventbrite",
        importedAt: "2026-08-08T15:00:00.000Z",
      },
      skipPasswordRequirement: true,
    });
  });

  it("is idempotent: second call after create links the same id", async () => {
    const { client, getUserList, createUser } = mockClerk();
    getUserList
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValue({
        data: [
          {
            id: "user_ephemeral",
            publicMetadata: { importedFrom: "eventbrite" },
          },
        ],
      });
    createUser.mockResolvedValue({ id: "user_ephemeral" });

    const created = await createOrLinkClerkUser(
      "same@example.com",
      "S",
      "Ame",
      { importedFrom: "eventbrite" },
      { clerk: client, sleep: noSleep, pageDelayMs: 0 },
    );
    const linked = await createOrLinkClerkUser(
      "same@example.com",
      "S",
      "Ame",
      { importedFrom: "eventbrite" },
      { clerk: client, sleep: noSleep, pageDelayMs: 0 },
    );

    expect(created.outcome).toBe("created");
    expect(linked).toEqual({
      clerkUserId: "user_ephemeral",
      outcome: "linked",
    });
    expect(createUser).toHaveBeenCalledTimes(1);
  });

  it("dry-run never calls createUser; reports would-create", async () => {
    const { client, getUserList, createUser } = mockClerk();
    getUserList.mockResolvedValue({ data: [] });

    const result = await createOrLinkClerkUser(
      "dry@example.com",
      "Dry",
      "Run",
      { importedFrom: "eventbrite" },
      { dryRun: true, clerk: client, sleep: noSleep, pageDelayMs: 0 },
    );

    expect(result).toEqual({ clerkUserId: null, outcome: "would-create" });
    expect(createUser).not.toHaveBeenCalled();
    expect(getUserList).toHaveBeenCalledOnce();
  });

  it("dry-run reports would-link when email already exists", async () => {
    const { client, getUserList, createUser } = mockClerk();
    getUserList.mockResolvedValue({
      data: [{ id: "user_real", publicMetadata: {} }],
    });

    const result = await planCreateOrLinkClerkUser("real@example.com", {
      clerk: client,
      sleep: noSleep,
      pageDelayMs: 0,
    });

    expect(result).toEqual({
      clerkUserId: "user_real",
      outcome: "would-link",
    });
    expect(createUser).not.toHaveBeenCalled();
  });

  it("on create race, re-looks up and links", async () => {
    const { client, getUserList, createUser } = mockClerk();
    getUserList
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({
        data: [{ id: "user_won_race", publicMetadata: {} }],
      });
    createUser.mockRejectedValue(new Error("email_address_taken"));

    const result = await createOrLinkClerkUser(
      "race@example.com",
      null,
      null,
      { importedFrom: "eventbrite" },
      { clerk: client, sleep: noSleep, pageDelayMs: 0 },
    );

    expect(result).toEqual({
      clerkUserId: "user_won_race",
      outcome: "linked",
    });
  });

  it("rejects invalid email", async () => {
    const { client } = mockClerk();
    await expect(
      createOrLinkClerkUser("not-an-email", null, null, undefined, {
        clerk: client,
        sleep: noSleep,
        pageDelayMs: 0,
      }),
    ).rejects.toThrow(/invalid email/);
  });

  it("defaults pageDelayMs to the Clerk-safe budget constant", () => {
    expect(DEFAULT_CLERK_PAGE_DELAY_MS).toBe(100);
  });
});
