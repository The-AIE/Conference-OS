/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { mapClerkUserToActor } from "@/lib/identity/clerk";

type Row = { id: string; email: string; clerkUserId: string | null };

type Where = {
  id?: { in: string[] };
  clerkUserId?: string | null | { in: string[] };
  OR?: Where[];
  NOT?: Where;
};

type RawQuery = { sql: string; values: unknown[] };
type UpdateManyArgs = { where: Where; data: { clerkUserId: string } };

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  rows: [] as Array<{ id: string; email: string; clerkUserId: string | null }>,
  queryRaw: vi.fn(),
  findMany: vi.fn(),
  updateMany: vi.fn(),
  getUser: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
  isClerkConfigured: true,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    registration: {
      findMany: mocks.findMany,
      updateMany: mocks.updateMany,
    },
  },
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({
    users: { getUser: mocks.getUser },
  }),
}));

import {
  claimImportedRegistrationsForCurrentUser,
  isSyntheticRegistrationOwnerId,
} from "@/lib/registration-claim";

const IMPORTED_METADATA = {
  importedFrom: "eventbrite",
  importedAt: "2026-08-08T00:00:00.000Z",
};

/**
 * In-memory stand-in for `lower(btrim("email", $trim)) = ANY($emails::text[])`.
 * JavaScript trim removes exactly the bound trim set (people-normalize.test.ts).
 */
function applyQueryRaw(query: RawQuery): Array<{ id: string }> {
  if (!query.sql.includes('FROM "Registration"')) {
    throw new Error(`unexpected raw query: ${query.sql}`);
  }
  const emails = query.values.find(Array.isArray) as string[];
  return mocks.rows
    .filter((row) => emails.includes(row.email.trim().toLowerCase()))
    .map((row) => ({ id: row.id }));
}

/**
 * SQL-style evaluation of the Prisma `where` shapes the claim sends (a NULL
 * owner neither equals nor NOT-equals anything), so a loosened write guard
 * really claims rows here. Unknown keys fail loudly.
 */
function matches(row: Row, where: Where): boolean {
  for (const key of Object.keys(where)) {
    if (!["id", "clerkUserId", "OR", "NOT"].includes(key)) {
      throw new Error(`unexpected where key: ${key}`);
    }
  }
  if (where.id && !where.id.in.includes(row.id)) return false;
  if ("clerkUserId" in where) {
    const filter = where.clerkUserId;
    if (filter === null) {
      if (row.clerkUserId !== null) return false;
    } else if (typeof filter === "string") {
      if (row.clerkUserId !== filter) return false;
    } else if (filter) {
      if (row.clerkUserId === null || !filter.in.includes(row.clerkUserId)) {
        return false;
      }
    }
  }
  if (where.OR && !where.OR.some((branch) => matches(row, branch))) {
    return false;
  }
  if (where.NOT) {
    if (row.clerkUserId === null || matches(row, where.NOT)) return false;
  }
  return true;
}

/** Emails the claim matched with: the single bound array parameter. */
function queriedEmails(): string[] {
  const query = mocks.queryRaw.mock.calls[0]?.[0] as RawQuery | undefined;
  return (query?.values.find(Array.isArray) as string[] | undefined) ?? [];
}

function rowById(id: string): Row {
  const found = mocks.rows.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`missing row ${id}`);
  return found;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rows = [];
  mocks.queryRaw.mockImplementation(async (query: RawQuery) =>
    applyQueryRaw(query),
  );
  mocks.findMany.mockImplementation(async (args: { where: Where }) =>
    mocks.rows
      .filter((row) => matches(row, args.where))
      .map((row) => ({ id: row.id, clerkUserId: row.clerkUserId })),
  );
  mocks.updateMany.mockImplementation(async (args: UpdateManyArgs) => {
    let count = 0;
    for (const row of mocks.rows) {
      if (!matches(row, args.where)) continue;
      row.clerkUserId = args.data.clerkUserId;
      count += 1;
    }
    return { count };
  });
  mocks.getUser.mockResolvedValue({ id: "user_x", publicMetadata: {} });
});

describe("claimImportedRegistrationsForCurrentUser (#1180 / #1144 / #2001)", () => {
  it("returns claimed: 0 and does not query when user.email is undefined", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_1",
      email: undefined,
    });

    await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
      claimed: 0,
    });
    expect(mocks.queryRaw).not.toHaveBeenCalled();
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("returns claimed: 0 when there is no signed-in user", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);

    await expect(claimImportedRegistrationsForCurrentUser()).resolves.toEqual({
      claimed: 0,
    });
    expect(mocks.queryRaw).not.toHaveBeenCalled();
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("claims rows owned by an ephemeral imported Clerk user with matching email", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_ada_real",
      email: "Ada@Example.COM",
    });
    mocks.rows = [
      { id: "reg_1", email: "ada@example.com", clerkUserId: "user_ephemeral" },
      { id: "reg_2", email: "ADA@example.com", clerkUserId: "user_ephemeral" },
      { id: "reg_x", email: "grace@example.com", clerkUserId: "user_ephemeral" },
    ];
    mocks.getUser.mockResolvedValue({
      id: "user_ephemeral",
      publicMetadata: IMPORTED_METADATA,
    });

    await expect(
      claimImportedRegistrationsForCurrentUser({
        clerkUsers: { getUser: mocks.getUser },
      }),
    ).resolves.toEqual({ claimed: 2 });

    expect(queriedEmails()).toEqual(["ada@example.com"]);
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["reg_1", "reg_2"] },
        OR: [
          { clerkUserId: null },
          { NOT: { clerkUserId: "user_ada_real" } },
        ],
      },
      select: { id: true, clerkUserId: true },
    });
    expect(mocks.getUser).toHaveBeenCalledWith("user_ephemeral");
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["reg_1", "reg_2"] },
        OR: [
          { clerkUserId: null },
          { clerkUserId: { in: ["user_ephemeral"] } },
        ],
      },
      data: { clerkUserId: "user_ada_real" },
    });
    expect(rowById("reg_1").clerkUserId).toBe("user_ada_real");
    expect(rowById("reg_2").clerkUserId).toBe("user_ada_real");
    expect(rowById("reg_x").clerkUserId).toBe("user_ephemeral");
  });

  it("does not claim rows owned by a non-ephemeral (real) Clerk user", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_ada",
      email: "ada@example.com",
    });
    mocks.rows = [
      {
        id: "reg_other",
        email: "ada@example.com",
        clerkUserId: "user_someone_else",
      },
    ];
    mocks.getUser.mockResolvedValue({
      id: "user_someone_else",
      publicMetadata: { role: "attendee" },
    });

    await expect(
      claimImportedRegistrationsForCurrentUser({
        clerkUsers: { getUser: mocks.getUser },
      }),
    ).resolves.toEqual({ claimed: 0 });
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(rowById("reg_other").clerkUserId).toBe("user_someone_else");
  });

  it("still claims legacy null clerkUserId rows by verified email", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_ada",
      email: "ada@example.com",
    });
    mocks.rows = [{ id: "reg_null", email: "ada@example.com", clerkUserId: null }];

    await expect(
      claimImportedRegistrationsForCurrentUser({
        clerkUsers: { getUser: mocks.getUser },
      }),
    ).resolves.toEqual({ claimed: 1 });

    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["reg_null"] },
        OR: [{ clerkUserId: null }],
      },
      data: { clerkUserId: "user_ada" },
    });
  });

  it("never accepts a caller-supplied email (function has zero required parameters)", () => {
    // Optional deps object only — no email argument.
    expect(claimImportedRegistrationsForCurrentUser.length).toBeLessThanOrEqual(
      1,
    );
  });

  it("is idempotent: a second call after rows are owned claims zero", async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_ada",
      email: "ada@example.com",
    });
    mocks.rows = [
      { id: "reg_1", email: "ada@example.com", clerkUserId: "user_eph" },
    ];
    mocks.getUser.mockResolvedValue({
      id: "user_eph",
      publicMetadata: { importedFrom: "eventbrite" },
    });

    await expect(
      claimImportedRegistrationsForCurrentUser({
        clerkUsers: { getUser: mocks.getUser },
      }),
    ).resolves.toEqual({ claimed: 1 });
    await expect(
      claimImportedRegistrationsForCurrentUser({
        clerkUsers: { getUser: mocks.getUser },
      }),
    ).resolves.toEqual({ claimed: 0 });
    expect(mocks.updateMany).toHaveBeenCalledTimes(1);
  });

  describe("any verified email (#2001)", () => {
    it("claims rows imported under a secondary verified email", async () => {
      mocks.getCurrentUser.mockResolvedValue(
        mapClerkUserToActor({
          id: "user_ada",
          primaryEmailAddressId: "email_primary",
          emailAddresses: [
            {
              id: "email_primary",
              emailAddress: "ada@personal.example",
              verification: { status: "verified" },
            },
            {
              id: "email_work",
              emailAddress: "ada@work.example",
              verification: { status: "verified" },
            },
          ],
        }),
      );
      mocks.rows = [
        { id: "reg_work", email: "ada@work.example", clerkUserId: null },
      ];

      await expect(
        claimImportedRegistrationsForCurrentUser({
          clerkUsers: { getUser: mocks.getUser },
        }),
      ).resolves.toEqual({ claimed: 1 });

      expect(queriedEmails()).toEqual([
        "ada@personal.example",
        "ada@work.example",
      ]);
      expect(mocks.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ["reg_work"] },
          OR: [{ clerkUserId: null }],
        },
        data: { clerkUserId: "user_ada" },
      });
      expect(rowById("reg_work").clerkUserId).toBe("user_ada");
    });

    it("never queries with an unverified email", async () => {
      mocks.getCurrentUser.mockResolvedValue(
        mapClerkUserToActor({
          id: "user_ada",
          primaryEmailAddressId: "email_primary",
          emailAddresses: [
            {
              id: "email_primary",
              emailAddress: "ada@personal.example",
              verification: { status: "verified" },
            },
            {
              id: "email_claimed_by_typo",
              emailAddress: "grace@example.com",
              verification: { status: "unverified" },
            },
          ],
        }),
      );

      await claimImportedRegistrationsForCurrentUser({
        clerkUsers: { getUser: mocks.getUser },
      });

      expect(queriedEmails()).toEqual(["ada@personal.example"]);
      expect(queriedEmails()).not.toContain("grace@example.com");
    });

    it("does not query at all when every email on the account is unverified", async () => {
      mocks.getCurrentUser.mockResolvedValue(
        mapClerkUserToActor({
          id: "user_ada",
          primaryEmailAddressId: "email_primary",
          emailAddresses: [
            {
              id: "email_primary",
              emailAddress: "ada@example.com",
              verification: { status: "unverified" },
            },
          ],
        }),
      );

      await expect(
        claimImportedRegistrationsForCurrentUser({
          clerkUsers: { getUser: mocks.getUser },
        }),
      ).resolves.toEqual({ claimed: 0 });
      expect(mocks.queryRaw).not.toHaveBeenCalled();
      expect(mocks.findMany).not.toHaveBeenCalled();
      expect(mocks.updateMany).not.toHaveBeenCalled();
    });

    it("normalizes case and whitespace and de-duplicates addresses", async () => {
      mocks.getCurrentUser.mockResolvedValue({
        id: "user_ada",
        email: "  Ada@Example.COM ",
        verifiedEmails: ["ada@example.com", " ADA.work@Example.com"],
      });

      await claimImportedRegistrationsForCurrentUser({
        clerkUsers: { getUser: mocks.getUser },
      });

      expect(queriedEmails()).toEqual([
        "ada@example.com",
        "ada.work@example.com",
      ]);
    });

    it("leaves another real account's rows untouched even when a secondary email matches", async () => {
      mocks.getCurrentUser.mockResolvedValue({
        id: "user_ada",
        email: "ada@personal.example",
        verifiedEmails: ["ada@personal.example", "shared@work.example"],
      });
      mocks.rows = [
        {
          id: "reg_grace",
          email: "shared@work.example",
          clerkUserId: "user_grace_real",
        },
        { id: "reg_unowned", email: "shared@work.example", clerkUserId: null },
      ];
      mocks.getUser.mockResolvedValue({
        id: "user_grace_real",
        publicMetadata: { role: "speaker" },
      });

      await expect(
        claimImportedRegistrationsForCurrentUser({
          clerkUsers: { getUser: mocks.getUser },
        }),
      ).resolves.toEqual({ claimed: 1 });
      expect(mocks.updateMany).toHaveBeenCalledTimes(1);
      const written = mocks.updateMany.mock.calls[0]?.[0] as UpdateManyArgs;
      expect(written.where.id?.in).toEqual(["reg_unowned"]);
      expect(rowById("reg_grace").clerkUserId).toBe("user_grace_real");
    });

    it("never claims synthetic owner ids, even if a lookup would call them imported", async () => {
      mocks.getCurrentUser.mockResolvedValue({
        id: "user_ada",
        email: "ada@example.com",
        verifiedEmails: ["ada@example.com"],
      });
      mocks.rows = [
        "anon_abc",
        "group_abc",
        "invite_claim_abc",
        "media_abc",
        "scholarship_abc",
        "sponsor_comp_abc",
        "ada@example.com",
      ].map((ownerId, index) => ({
        id: `reg_synthetic_${index}`,
        email: "ada@example.com",
        clerkUserId: ownerId,
      }));
      // A permissive lookup: proves the synthetic guard, not Clerk, blocks them.
      mocks.getUser.mockImplementation(async (id: string) => ({
        id,
        publicMetadata: IMPORTED_METADATA,
      }));

      await expect(
        claimImportedRegistrationsForCurrentUser({
          clerkUsers: { getUser: mocks.getUser },
        }),
      ).resolves.toEqual({ claimed: 0 });
      expect(mocks.getUser).not.toHaveBeenCalled();
      expect(mocks.updateMany).not.toHaveBeenCalled();
    });
  });

  describe("literal email matching (#2001 review)", () => {
    it("matches through one bound SQL array, never a Prisma insensitive filter", async () => {
      mocks.getCurrentUser.mockResolvedValue({
        id: "user_ada",
        email: "ada_smith@example.com",
        verifiedEmails: ["ada_smith@example.com", "a%@example.com"],
      });
      mocks.rows = [
        { id: "reg_1", email: "ada_smith@example.com", clerkUserId: null },
      ];

      await expect(
        claimImportedRegistrationsForCurrentUser({
          clerkUsers: { getUser: mocks.getUser },
        }),
      ).resolves.toEqual({ claimed: 1 });

      const query = mocks.queryRaw.mock.calls[0]?.[0] as RawQuery;
      expect(query.sql).toContain('lower(btrim("email", ?::text)) = ANY(');
      expect(query.values).toEqual([
        expect.any(String),
        ["ada_smith@example.com", "a%@example.com"],
      ]);
      expect(query.sql).not.toContain("ada_smith");
      expect(query.sql).not.toMatch(/\bI?LIKE\b/i);
      for (const call of [
        ...mocks.findMany.mock.calls,
        ...mocks.updateMany.mock.calls,
      ]) {
        const sent = JSON.stringify(call[0]);
        expect(sent).not.toContain("insensitive");
        expect(sent).not.toContain("email");
      }
    });
  });

  describe("write-time guard (#2001 review)", () => {
    it("does not claim a row re-pointed to another real account after selection", async () => {
      mocks.getCurrentUser.mockResolvedValue({
        id: "user_ada",
        email: "ada@example.com",
      });
      mocks.rows = [
        { id: "reg_eph", email: "ada@example.com", clerkUserId: "user_ephemeral" },
      ];
      // While Clerk is consulted, another account takes the row.
      mocks.getUser.mockImplementation(async (id: string) => {
        rowById("reg_eph").clerkUserId = "user_grace_real";
        return { id, publicMetadata: IMPORTED_METADATA };
      });

      await expect(
        claimImportedRegistrationsForCurrentUser({
          clerkUsers: { getUser: mocks.getUser },
        }),
      ).resolves.toEqual({ claimed: 0 });
      // The candidate reached the write; the write's WHERE excluded it.
      expect(mocks.updateMany).toHaveBeenCalledTimes(1);
      expect(rowById("reg_eph").clerkUserId).toBe("user_grace_real");
    });

    it("does not claim a null-owner row assigned to another real account after selection, and counts from the update", async () => {
      mocks.getCurrentUser.mockResolvedValue({
        id: "user_ada",
        email: "ada@example.com",
      });
      mocks.rows = [
        { id: "reg_null", email: "ada@example.com", clerkUserId: null },
        { id: "reg_eph", email: "ada@example.com", clerkUserId: "user_ephemeral" },
      ];
      mocks.getUser.mockImplementation(async (id: string) => {
        rowById("reg_null").clerkUserId = "user_grace_real";
        return { id, publicMetadata: IMPORTED_METADATA };
      });

      await expect(
        claimImportedRegistrationsForCurrentUser({
          clerkUsers: { getUser: mocks.getUser },
        }),
      ).resolves.toEqual({ claimed: 1 });
      const written = mocks.updateMany.mock.calls[0]?.[0] as UpdateManyArgs;
      expect(written.where.id?.in).toEqual(["reg_null", "reg_eph"]);
      expect(rowById("reg_null").clerkUserId).toBe("user_grace_real");
      expect(rowById("reg_eph").clerkUserId).toBe("user_ada");
    });

    it("does not claim a row whose email stopped matching after selection", async () => {
      mocks.getCurrentUser.mockResolvedValue({
        id: "user_ada",
        email: "ada@example.com",
      });
      mocks.rows = [
        { id: "reg_eph", email: "ada@example.com", clerkUserId: "user_ephemeral" },
      ];
      mocks.getUser.mockImplementation(async (id: string) => {
        rowById("reg_eph").email = "grace@example.com";
        return { id, publicMetadata: IMPORTED_METADATA };
      });

      await expect(
        claimImportedRegistrationsForCurrentUser({
          clerkUsers: { getUser: mocks.getUser },
        }),
      ).resolves.toEqual({ claimed: 0 });
      expect(mocks.queryRaw).toHaveBeenCalledTimes(2);
      expect(rowById("reg_eph").clerkUserId).toBe("user_ephemeral");
    });
  });
});

describe("isSyntheticRegistrationOwnerId", () => {
  it.each([
    "anon_1",
    "group_1",
    "invite_claim_1",
    "media_1",
    "scholarship_1",
    "sponsor_comp_1",
    "someone@example.com",
    " Media_1",
  ])("treats %s as synthetic", (id) => {
    expect(isSyntheticRegistrationOwnerId(id)).toBe(true);
  });

  it.each(["user_2abc", "user_ephemeral"])("treats %s as a Clerk id", (id) => {
    expect(isSyntheticRegistrationOwnerId(id)).toBe(false);
  });
});
