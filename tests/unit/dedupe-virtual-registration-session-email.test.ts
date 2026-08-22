/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  compareWinnerRank,
  isForbiddenProductionHost,
  planVirtualRegistrationDedupe,
  summarizeDedupePlan,
  type VirtualRegistrationDedupeRow,
} from "../../scripts/dedupe-virtual-registration-session-email";

function row(
  partial: Partial<VirtualRegistrationDedupeRow> &
    Pick<VirtualRegistrationDedupeRow, "id" | "virtualSessionId" | "email">,
): VirtualRegistrationDedupeRow {
  return {
    registrationId: null,
    firstName: "A",
    lastName: "B",
    organization: null,
    joinedAt: null,
    leftAt: null,
    watchTimeSeconds: null,
    externalId: null,
    espSynced: false,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...partial,
  };
}

describe("isForbiddenProductionHost", () => {
  it("blocks production host without DEDUP_FORCE", () => {
    expect(
      isForbiddenProductionHost(
        "postgresql://u:p@ep-noisy-wildflower-amb4t05z.us-east-2.aws.neon.tech/neondb",
        undefined,
      ),
    ).toBe(true);
  });

  it("allows production host with DEDUP_FORCE=1", () => {
    expect(
      isForbiddenProductionHost(
        "postgresql://u:p@ep-noisy-wildflower-amb4t05z.us-east-2.aws.neon.tech/neondb",
        "1",
      ),
    ).toBe(false);
  });

  it("allows non-prod hosts", () => {
    expect(
      isForbiddenProductionHost(
        "postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/neondb",
        undefined,
      ),
    ).toBe(false);
  });

  it("refuses demo production without DEDUP_FORCE (#1481)", () => {
    expect(
      isForbiddenProductionHost(
        "postgresql://u:p@ep-divine-mud-aub01pjx-pooler.us-east-2.aws.neon.tech/db",
        undefined,
      ),
    ).toBe(true);
    expect(
      isForbiddenProductionHost(
        "postgresql://u:p@ep-divine-mud-aub01pjx-pooler.us-east-2.aws.neon.tech/db",
        "1",
      ),
    ).toBe(false);
  });

  it("refuses the ?host= production redirect without DEDUP_FORCE (#1481)", () => {
    expect(
      isForbiddenProductionHost(
        "postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/conferenceos?sslmode=require&host=ep-noisy-wildflower-amb4t05z-pooler.us-east-2.aws.neon.tech",
        undefined,
      ),
    ).toBe(true);
    expect(
      isForbiddenProductionHost(
        "postgresql://u:p@ep-little-sound-avxpucoh-pooler.us-east-2.aws.neon.tech/conferenceos?sslmode=require&host=ep-noisy-wildflower-amb4t05z-pooler.us-east-2.aws.neon.tech",
        "1",
      ),
    ).toBe(false);
  });

  it("refuses present-but-unparseable DATABASE_URL without DEDUP_FORCE (#1481)", () => {
    expect(isForbiddenProductionHost("not-a-url", undefined)).toBe(true);
    expect(isForbiddenProductionHost(undefined, undefined)).toBe(false);
  });
});

describe("compareWinnerRank", () => {
  it("prefers registrationId, then espSynced, then externalId, then earliest", () => {
    const withReg = row({
      id: "b",
      virtualSessionId: "vs",
      email: "a@x.com",
      registrationId: "reg",
      createdAt: new Date("2026-02-01"),
    });
    const synced = row({
      id: "a",
      virtualSessionId: "vs",
      email: "a@x.com",
      espSynced: true,
      createdAt: new Date("2026-01-01"),
    });
    expect(compareWinnerRank(withReg, synced)).toBeLessThan(0);
  });
});

describe("planVirtualRegistrationDedupe", () => {
  it("returns empty when no duplicates", () => {
    const plans = planVirtualRegistrationDedupe([
      row({ id: "1", virtualSessionId: "vs1", email: "a@x.com" }),
      row({ id: "2", virtualSessionId: "vs1", email: "b@x.com" }),
    ]);
    expect(plans).toEqual([]);
  });

  it("groups case-insensitive email duplicates and keeps best winner", () => {
    const plans = planVirtualRegistrationDedupe([
      row({
        id: "old",
        virtualSessionId: "vs1",
        email: "Ada@Example.com",
        createdAt: new Date("2026-01-01"),
      }),
      row({
        id: "new",
        virtualSessionId: "vs1",
        email: "ada@example.com",
        registrationId: "reg_1",
        externalId: "bh_1",
        espSynced: true,
        createdAt: new Date("2026-02-01"),
      }),
      row({
        id: "other",
        virtualSessionId: "vs2",
        email: "solo@example.com",
      }),
    ]);

    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      virtualSessionId: "vs1",
      emailKey: "ada@example.com",
      winnerId: "new",
      loserIds: ["old"],
      rowCount: 2,
    });
  });

  it("fill-empty merges loser fields into winner patch", () => {
    const plans = planVirtualRegistrationDedupe([
      row({
        id: "keep",
        virtualSessionId: "vs1",
        email: "a@x.com",
        firstName: "Keep",
        lastName: "",
        registrationId: "reg",
        createdAt: new Date("2026-01-01"),
      }),
      row({
        id: "drop",
        virtualSessionId: "vs1",
        email: "a@x.com",
        firstName: "Drop",
        lastName: "LoserLast",
        externalId: "ext_1",
        watchTimeSeconds: 42,
        createdAt: new Date("2026-02-01"),
      }),
    ]);

    expect(plans).toHaveLength(1);
    expect(plans[0]!.winnerId).toBe("keep");
    expect(plans[0]!.winnerPatch).toMatchObject({
      lastName: "LoserLast",
      externalId: "ext_1",
      watchTimeSeconds: 42,
    });
    // Winner already has firstName — do not overwrite from loser.
    expect(plans[0]!.winnerPatch.firstName).toBeUndefined();
  });

  it("summarize counts groups and deletes", () => {
    const plans = planVirtualRegistrationDedupe([
      row({ id: "1", virtualSessionId: "vs", email: "a@x.com" }),
      row({ id: "2", virtualSessionId: "vs", email: "a@x.com" }),
      row({ id: "3", virtualSessionId: "vs", email: "a@x.com" }),
    ]);
    expect(summarizeDedupePlan(plans)).toEqual({
      groups: 1,
      rowsToDelete: 2,
      winnersToPatch: 0,
    });
  });
});
