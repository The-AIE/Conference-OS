/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { EventMemberAccess } from "@/lib/event-member";
import { resolveFreshCurrentIdentity } from "@/lib/identity/fresh";
import { claimOrganizerRetry, claimQueuedOrganizer } from "@/lib/community-partner-invites/claim";

const h = vi.hoisted(() => ({
  authorize: vi.fn(),
  transaction: vi.fn(),
  lock: vi.fn(),
  find: vi.fn(),
  recent: vi.fn(),
  update: vi.fn(),
  result: vi.fn(),
  plan: vi.fn(),
  operations: [] as string[],
}));
vi.mock("@/lib/event-member", () => ({
  requireEventMemberAction: h.authorize,
  getEventMemberAccess: h.authorize,
  eventMemberAllows: (access: EventMemberAccess | null, action: string) =>
    action === "event:manage" && !!access && (access.kind === "global_admin" || access.eventMemberRole !== "REVIEWER"),
}));
vi.mock("@/lib/identity/fresh", () => ({ resolveFreshCurrentIdentity: vi.fn() }));
vi.mock("@/lib/prisma-retry", () => ({ withSerializableRetry: h.transaction }));
vi.mock("@/lib/community-partner-invites/plan", () => ({
  deliveryFence: (row: {id: string}) => ({ id: row.id }),
  deliveryPlan: h.plan,
  deliverySelect: {},
}));

const scope = { eventId: "event", applicationId: "app", organizerId: "org" };
const member: EventMemberAccess = {
  kind: "member", memberId: "member", clerkUserId: "manager", eventMemberRole: "OWNER",
};
const admin: EventMemberAccess = { kind: "global_admin", clerkUserId: "admin", eventMemberRole: null };
const row = { id: "org", email: "organizer@example.invalid" };
const tx = {
  $queryRaw: h.lock,
  communityPartnerOrganizer: { findFirst: h.find, updateMany: h.update, findUniqueOrThrow: h.result },
  partnerOnboardingInvite: { findMany: h.recent },
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("PARTNER_ONBOARDING_WIZARD_ENABLED", "true");
  h.operations.length = 0;
  h.transaction.mockImplementation(async (work: (client: typeof tx) => Promise<unknown>) => work(tx));
  h.lock.mockImplementation(async () => { h.operations.push("lock"); return [{ id: "member" }]; });
  h.find.mockImplementation(async () => { h.operations.push("read"); return row; });
  h.recent.mockResolvedValue([]);
  h.update.mockImplementation(async () => { h.operations.push("write"); return { count: 1 }; });
  h.result.mockResolvedValue(row);
  h.plan.mockReturnValue("retry");
});
afterEach(() => vi.unstubAllEnvs());

it("authorizes again under the exact held manager grant before reading the recipient", async () => {
  h.authorize.mockImplementation(async () => { h.operations.push("authorize"); return member; });
  expect(await claimOrganizerRetry(scope)).toEqual(row);
  expect(h.operations).toEqual(["authorize", "lock", "authorize", "read", "write"]);
  expect(h.lock.mock.calls[0]?.slice(1)).toEqual(["member", "event"]);
  expect(h.authorize).toHaveBeenNthCalledWith(1, "event", "event:manage", { linkIdentity: false });
  expect(h.authorize).toHaveBeenNthCalledWith(2, "event", resolveFreshCurrentIdentity, { linkIdentity: false });
});

for (const [name, current] of [
  ["revoked", null],
  ["demoted", { ...member, eventMemberRole: "REVIEWER" }],
  ["different member", { ...member, memberId: "other-member" }],
  ["different actor on the same row", { ...member, clerkUserId: "other-user" }],
  ["changed to a global role", { ...admin, clerkUserId: member.clerkUserId }],
] as const) {
  it(`denies a ${name} grant after the initial manager check`, async () => {
    h.authorize.mockResolvedValueOnce(member).mockResolvedValueOnce(current);
    expect(await claimOrganizerRetry(scope)).toBeNull();
    expect(h.find).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
  });
}

it("denies a missing lock target even if the initial lookup matched", async () => {
  h.authorize.mockResolvedValue(member);
  h.lock.mockResolvedValue([]);
  expect(await claimOrganizerRetry(scope)).toBeNull();
  expect(h.find).not.toHaveBeenCalled();
  expect(h.update).not.toHaveBeenCalled();
});

it("rechecks external global role at the transaction and immediately before the write", async () => {
  h.authorize.mockResolvedValueOnce(admin).mockResolvedValueOnce(admin).mockResolvedValueOnce(null);
  expect(await claimOrganizerRetry(scope)).toBeNull();
  expect(h.find).toHaveBeenCalledTimes(1);
  expect(h.update).not.toHaveBeenCalled();
  expect(h.lock).not.toHaveBeenCalled();
});

it("permits a still-authorized global role without fictitious membership", async () => {
  h.authorize.mockResolvedValue(admin);
  expect(await claimOrganizerRetry(scope)).toEqual(row);
  expect(h.authorize).toHaveBeenCalledTimes(3);
  expect(h.lock).not.toHaveBeenCalled();
});

it("rechecks on each retryable transaction attempt", async () => {
  h.authorize.mockResolvedValueOnce(member).mockResolvedValueOnce(member).mockResolvedValueOnce(null);
  h.transaction.mockImplementation(async (work: (client: typeof tx) => Promise<unknown>) => {
    await work(tx); // simulates a discarded first transaction; no provider effect
    return work(tx);
  });
  expect(await claimOrganizerRetry(scope)).toBeNull();
  expect(h.find).toHaveBeenCalledTimes(1);
  expect(h.update).toHaveBeenCalledTimes(1);
});

it("does not require a manager session for the already committed queue", async () => {
  h.plan.mockReturnValue("resume");
  expect(await claimQueuedOrganizer(scope)).toEqual(row);
  expect(h.authorize).not.toHaveBeenCalled();
  expect(h.lock).not.toHaveBeenCalled();
});
