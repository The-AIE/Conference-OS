/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { mapClerkUserToActor } from "@/lib/identity/clerk";
import { summarizeProfileFoundRecords } from "@/lib/profile-found-records";

type Row = {
  id: string;
  email: string;
  clerkUserId: string | null;
  talkTitle: string;
};

type Where = {
  id?: { in: string[] };
  clerkUserId?: string | null;
  OR?: Where[];
};

type RawQuery = { sql: string; values: unknown[] };
type UpdateManyArgs = { where: Where; data: { clerkUserId: string } };

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  rows: [] as Array<{
    id: string;
    email: string;
    clerkUserId: string | null;
    talkTitle: string;
  }>,
  queryRaw: vi.fn(),
  updateMany: vi.fn(),
  findMany: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getCurrentUser: mocks.getCurrentUser,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    cfpSubmission: {
      updateMany: mocks.updateMany,
      findMany: mocks.findMany,
    },
  },
}));

import {
  claimCfpSubmissionsForCurrentUser,
  listProfileCfpSubmissions,
  profileCfpSubmissionsWhere,
} from "@/lib/cfp-submission-claim";

/**
 * In-memory stand-in for `lower(btrim("email", $trim)) = ANY($emails::text[])`.
 * JavaScript trim removes exactly the bound trim set (people-normalize.test.ts).
 */
function applyQueryRaw(query: RawQuery): Array<{ id: string }> {
  if (!query.sql.includes('FROM "CfpSubmission"')) {
    throw new Error(`unexpected raw query: ${query.sql}`);
  }
  const emails = query.values.find(Array.isArray) as string[];
  return mocks.rows
    .filter((row) => emails.includes(row.email.trim().toLowerCase()))
    .map((row) => ({ id: row.id }));
}

/**
 * Applies the Prisma `where` shapes these helpers send, so a dropped ownership
 * guard really leaks or overwrites rows here. Unknown keys fail loudly.
 */
function matches(row: Row, where: Where): boolean {
  for (const key of Object.keys(where)) {
    if (!["id", "clerkUserId", "OR"].includes(key)) {
      throw new Error(`unexpected where key: ${key}`);
    }
  }
  if (where.id && !where.id.in.includes(row.id)) return false;
  if ("clerkUserId" in where && row.clerkUserId !== where.clerkUserId) {
    return false;
  }
  if (where.OR && !where.OR.some((branch) => matches(row, branch))) {
    return false;
  }
  return true;
}

function row(
  id: string,
  email: string,
  clerkUserId: string | null,
  talkTitle = `Talk ${id}`,
): Row {
  return { id, email, clerkUserId, talkTitle };
}

function actorWithEmails(
  id: string,
  emails: Array<{ address: string; verified: boolean }>,
) {
  return mapClerkUserToActor({
    id,
    primaryEmailAddressId: "email_0",
    emailAddresses: emails.map((email, index) => ({
      id: `email_${index}`,
      emailAddress: email.address,
      verification: { status: email.verified ? "verified" : "unverified" },
    })),
  });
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
  mocks.updateMany.mockImplementation(async (args: UpdateManyArgs) => {
    let count = 0;
    for (const candidate of mocks.rows) {
      if (!matches(candidate, args.where)) continue;
      candidate.clerkUserId = args.data.clerkUserId;
      count += 1;
    }
    return { count };
  });
  mocks.findMany.mockImplementation(async (args: { where: Where }) =>
    mocks.rows
      .filter((candidate) => matches(candidate, args.where))
      .map((candidate) => ({
        id: candidate.id,
        talkTitle: candidate.talkTitle,
        status: "SUBMITTED",
        event: { name: "All Things AI 2026", slug: "all-things-ai-2026" },
        session: null,
      })),
  );
});

describe("claimCfpSubmissionsForCurrentUser (#2001)", () => {
  it("does nothing without a signed-in user", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    await expect(claimCfpSubmissionsForCurrentUser()).resolves.toEqual({
      linked: 0,
    });
    expect(mocks.queryRaw).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("does nothing when the account has no verified email", async () => {
    mocks.getCurrentUser.mockResolvedValue(
      actorWithEmails("user_ada", [
        { address: "ada@example.com", verified: false },
      ]),
    );
    mocks.rows = [row("cfp_1", "ada@example.com", null)];

    await expect(claimCfpSubmissionsForCurrentUser()).resolves.toEqual({
      linked: 0,
    });
    expect(mocks.queryRaw).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(rowById("cfp_1").clerkUserId).toBeNull();
  });

  it("links an unowned submission sent from a secondary verified email", async () => {
    mocks.getCurrentUser.mockResolvedValue(
      actorWithEmails("user_ada", [
        { address: "ada@personal.example", verified: true },
        { address: "ada@work.example", verified: true },
      ]),
    );
    mocks.rows = [row("cfp_work", "ada@work.example", null)];

    await expect(claimCfpSubmissionsForCurrentUser()).resolves.toEqual({
      linked: 1,
    });
    expect(rowById("cfp_work").clerkUserId).toBe("user_ada");
  });

  it("never uses an unverified email on the account", async () => {
    mocks.getCurrentUser.mockResolvedValue(
      actorWithEmails("user_ada", [
        { address: "ada@personal.example", verified: true },
        { address: "someone-else@work.example", verified: false },
      ]),
    );
    mocks.rows = [row("cfp_unverified", "someone-else@work.example", null)];

    await expect(claimCfpSubmissionsForCurrentUser()).resolves.toEqual({
      linked: 0,
    });
    expect(rowById("cfp_unverified").clerkUserId).toBeNull();
    const query = mocks.queryRaw.mock.calls[0]?.[0] as RawQuery;
    expect(query.values).toEqual([expect.any(String), ["ada@personal.example"]]);
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("matches across case and surrounding whitespace on both sides", async () => {
    mocks.getCurrentUser.mockResolvedValue(
      actorWithEmails("user_ada", [
        { address: "  Ada@Example.COM ", verified: true },
      ]),
    );
    mocks.rows = [row("cfp_1", " ADA@example.com ", null)];

    await expect(claimCfpSubmissionsForCurrentUser()).resolves.toEqual({
      linked: 1,
    });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["cfp_1"] }, clerkUserId: null },
      data: { clerkUserId: "user_ada" },
    });
  });

  it("matches through one bound SQL array, never a Prisma insensitive filter", async () => {
    mocks.getCurrentUser.mockResolvedValue(
      actorWithEmails("user_ada", [
        { address: "ada_smith@example.com", verified: true },
      ]),
    );
    mocks.rows = [row("cfp_1", "ada_smith@example.com", null)];

    await claimCfpSubmissionsForCurrentUser();

    const query = mocks.queryRaw.mock.calls[0]?.[0] as RawQuery;
    expect(query.sql).toContain('lower(btrim("email", ?::text)) = ANY(');
    expect(query.values).toEqual([expect.any(String), ["ada_smith@example.com"]]);
    expect(query.sql).not.toContain("ada_smith");
    const sent = JSON.stringify(mocks.updateMany.mock.calls[0]?.[0]);
    expect(sent).not.toContain("insensitive");
    expect(sent).not.toContain("email");
  });

  it("writes the link only when clerkUserId is null and never overwrites another account", async () => {
    mocks.getCurrentUser.mockResolvedValue(
      actorWithEmails("user_ada", [{ address: "ada@example.com", verified: true }]),
    );
    mocks.rows = [
      row("cfp_unowned", "ada@example.com", null),
      row("cfp_other", "ada@example.com", "user_other"),
      row("cfp_synthetic", "ada@example.com", "anon_123"),
      row("cfp_mine", "ada@example.com", "user_ada"),
    ];

    await expect(claimCfpSubmissionsForCurrentUser()).resolves.toEqual({
      linked: 1,
    });
    expect(rowById("cfp_unowned").clerkUserId).toBe("user_ada");
    expect(rowById("cfp_other").clerkUserId).toBe("user_other");
    expect(rowById("cfp_synthetic").clerkUserId).toBe("anon_123");
    expect(rowById("cfp_mine").clerkUserId).toBe("user_ada");
  });

  it("is idempotent: a second visit links nothing new", async () => {
    mocks.getCurrentUser.mockResolvedValue(
      actorWithEmails("user_ada", [{ address: "ada@example.com", verified: true }]),
    );
    mocks.rows = [row("cfp_1", "ada@example.com", null)];

    await expect(claimCfpSubmissionsForCurrentUser()).resolves.toEqual({
      linked: 1,
    });
    await expect(claimCfpSubmissionsForCurrentUser()).resolves.toEqual({
      linked: 0,
    });
  });

  it("never accepts a caller-supplied email", () => {
    expect(claimCfpSubmissionsForCurrentUser.length).toBe(0);
  });
});

describe("profile CFP read (#2001)", () => {
  const verifiedEmails = ["b@personal.example", "former@work.example"];

  /**
   * Account A owned a submission under a former work address; account B now
   * verifies that address. A synthetic owner holds another matching row.
   */
  function seed() {
    mocks.rows = [
      row("cfp_a_real", "former@work.example", "user_a", "Account A's talk"),
      row(
        "cfp_synthetic",
        "former@work.example",
        "anon_123",
        "Synthetic owner's talk",
      ),
      row("cfp_unowned", " Former@Work.example", null, "Unowned talk"),
      row("cfp_mine", "b@personal.example", "user_b", "B's own talk"),
    ];
  }

  function titles(
    submissions: Awaited<ReturnType<typeof listProfileCfpSubmissions>>,
  ): string[] {
    return summarizeProfileFoundRecords({
      registrations: [],
      cfpSubmissions: submissions,
    })
      .talks.map((talk) => talk.title)
      .sort();
  }

  it("after a successful link, reads only rows this account owns", async () => {
    seed();
    await expect(
      profileCfpSubmissionsWhere({
        clerkUserId: "user_b",
        verifiedEmails,
        linkSucceeded: true,
      }),
    ).resolves.toEqual({ clerkUserId: "user_b" });
    expect(mocks.queryRaw).not.toHaveBeenCalled();

    const listed = await listProfileCfpSubmissions({
      clerkUserId: "user_b",
      verifiedEmails,
      linkSucceeded: true,
    });
    expect(listed.map((submission) => submission.id)).toEqual(["cfp_mine"]);
  });

  it("links unowned matching rows, then shows them, and never shows rows other accounts own", async () => {
    seed();
    mocks.getCurrentUser.mockResolvedValue({
      id: "user_b",
      email: "b@personal.example",
      verifiedEmails,
    });

    await expect(claimCfpSubmissionsForCurrentUser()).resolves.toEqual({
      linked: 1,
    });
    const listed = await listProfileCfpSubmissions({
      clerkUserId: "user_b",
      verifiedEmails,
      linkSucceeded: true,
    });

    expect(listed.map((submission) => submission.id).sort()).toEqual([
      "cfp_mine",
      "cfp_unowned",
    ]);
    expect(titles(listed)).toEqual(["B's own talk", "Unowned talk"]);
    expect(rowById("cfp_a_real").clerkUserId).toBe("user_a");
    expect(rowById("cfp_synthetic").clerkUserId).toBe("anon_123");
  });

  it("when the link failed, adds only UNOWNED rows matching a verified email", async () => {
    seed();
    const input = {
      clerkUserId: "user_b",
      verifiedEmails,
      linkSucceeded: false,
    };

    await expect(profileCfpSubmissionsWhere(input)).resolves.toEqual({
      OR: [
        { clerkUserId: "user_b" },
        {
          // Every literal email match; the null-owner guard does the filtering.
          id: {
            in: ["cfp_a_real", "cfp_synthetic", "cfp_unowned", "cfp_mine"],
          },
          clerkUserId: null,
        },
      ],
    });

    const listed = await listProfileCfpSubmissions(input);
    expect(listed.map((submission) => submission.id).sort()).toEqual([
      "cfp_mine",
      "cfp_unowned",
    ]);
    // The found-records block is built from the same rows.
    expect(titles(listed)).toEqual(["B's own talk", "Unowned talk"]);
    expect(titles(listed)).not.toContain("Account A's talk");
    expect(titles(listed)).not.toContain("Synthetic owner's talk");
  });

  it("never returns another account's row even when it is the only email match", async () => {
    mocks.rows = [
      row("cfp_a_real", "former@work.example", "user_a", "Account A's talk"),
    ];
    for (const linkSucceeded of [true, false]) {
      const listed = await listProfileCfpSubmissions({
        clerkUserId: "user_b",
        verifiedEmails,
        linkSucceeded,
      });
      expect(listed).toEqual([]);
    }
  });

  it("falls back to owned rows only when the fallback email match fails", async () => {
    seed();
    mocks.queryRaw.mockRejectedValue(new Error("database unavailable"));
    await expect(
      profileCfpSubmissionsWhere({
        clerkUserId: "user_b",
        verifiedEmails,
        linkSucceeded: false,
      }),
    ).resolves.toEqual({ clerkUserId: "user_b" });
  });
});
