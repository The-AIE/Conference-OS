/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  eventFindUnique: vi.fn(),
  loadEditor: vi.fn(),
  savePolicy: vi.fn(),
  saveSource: vi.fn(),
  retireSource: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/event-permission", () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));
vi.mock("@/lib/db", () => ({ prisma: { event: { findUnique: mocks.eventFindUnique } } }));
vi.mock("@/lib/sponsor-entitlement-writes", () => ({
  loadSponsorEntitlementEditor: mocks.loadEditor,
  saveSponsorEntitlementPolicy: mocks.savePolicy,
  saveSponsorEntitlementSource: mocks.saveSource,
  retireSponsorEntitlementSource: mocks.retireSource,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));

import {
  loadSponsorEntitlementEditorAction,
  retireSponsorEntitlementSourceAction,
  saveSponsorEntitlementPolicyAction,
  saveSponsorEntitlementSourceAction,
} from "../../src/app/(admin)/organizer/events/[slug]/sponsorship/entitlement-actions";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue("org-1");
  mocks.eventFindUnique.mockResolvedValue({ id: "event-a", slug: "acme-2027" });
  mocks.loadEditor.mockResolvedValue({ policy: { ticketsConfigured: false, reportsConfigured: false }, sources: [] });
  mocks.savePolicy.mockResolvedValue({});
  mocks.saveSource.mockResolvedValue({});
  mocks.retireSource.mockResolvedValue({});
});

describe("sponsor entitlement actions (#877)", () => {
  it("loads the editor only after event permission and a matching slug", async () => {
    const result = await loadSponsorEntitlementEditorAction("acme-2027");
    expect(result.success).toBe(true);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", { eventSlug: "acme-2027" });
    expect(mocks.loadEditor).toHaveBeenCalledWith(expect.anything(), "event-a");
  });

  it("does not read the editor when permission is missing or throws", async () => {
    mocks.requireAdmin.mockResolvedValueOnce(null);
    const missing = await loadSponsorEntitlementEditorAction("acme-2027");
    expect(missing.success).toBe(false);
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.loadEditor).not.toHaveBeenCalled();

    mocks.requireAdmin.mockRejectedValueOnce(new Error("Unauthorized"));
    const thrown = await loadSponsorEntitlementEditorAction("acme-2027");
    expect(thrown.success).toBe(false);
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.loadEditor).not.toHaveBeenCalled();
  });

  it("does not write when the caller is unauthorized", async () => {
    mocks.requireAdmin.mockRejectedValueOnce(new Error("Unauthorized"));
    const result = await saveSponsorEntitlementSourceAction("acme-2027", {
      kind: "tier", targetId: "tier-a", expectedSourceState: null, allowances: [], attendeeReportAllowed: null,
    });
    expect(result.success).toBe(false);
    expect(mocks.saveSource).not.toHaveBeenCalled();
  });

  it("saves a source as the acting organizer", async () => {
    const result = await saveSponsorEntitlementSourceAction("acme-2027", {
      kind: "exception", targetId: "es-a", expectedSourceState: null,
      allowances: [{ ticketTypeId: "ticket-a", quantity: 1 }],
      attendeeReportAllowed: true, approvalReason: "Synthetic adjustment",
    });
    expect(result).toEqual({ success: true });
    expect(mocks.saveSource).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      eventId: "event-a", actorId: "org-1", kind: "exception", targetId: "es-a", expectedSourceState: null,
    }), expect.any(Function));
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/organizer/events/acme-2027/sponsorship");
  });

  it("refuses to activate ticket or report entitlements", async () => {
    const result = await saveSponsorEntitlementPolicyAction("acme-2027", {
      ticketsConfigured: true, reportsConfigured: false,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/activation is not available/i);
    expect(mocks.savePolicy).not.toHaveBeenCalled();
  });

  it("allows saving both category switches off", async () => {
    const result = await saveSponsorEntitlementPolicyAction("acme-2027", {
      ticketsConfigured: false, reportsConfigured: false,
    });
    expect(result).toEqual({ success: true });
    expect(mocks.savePolicy).toHaveBeenCalledWith(expect.anything(), {
      eventId: "event-a", actorId: "org-1", ticketsConfigured: false, reportsConfigured: false,
    }, expect.any(Function));
  });

  it("retires a source as the acting organizer", async () => {
    const result = await retireSponsorEntitlementSourceAction("acme-2027", {
      kind: "exception", targetId: "es-a", sourceId: "src-1",
      expectedSourceState: "a".repeat(64), reason: "Deal ended",
    });
    expect(result).toEqual({ success: true });
    expect(mocks.retireSource).toHaveBeenCalledWith(expect.anything(), {
      eventId: "event-a", actorId: "org-1", kind: "exception", targetId: "es-a",
      sourceId: "src-1", expectedSourceState: "a".repeat(64), reason: "Deal ended",
    }, expect.any(Function));
  });

  it("does not retire when the later grant recheck fails", async () => {
    mocks.requireAdmin.mockResolvedValueOnce("org-1").mockRejectedValueOnce(new Error("Unauthorized"));
    mocks.retireSource.mockImplementation(async (_db, _input, authorize: () => Promise<string>) => {
      await authorize();
      return {};
    });
    const result = await retireSponsorEntitlementSourceAction("acme-2027", {
      kind: "tier", targetId: "tier-a", sourceId: "src-1",
      expectedSourceState: "a".repeat(64), reason: "No longer needed",
    });
    expect(result.success).toBe(false);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("rejects malformed or missing state fingerprints before either mutation", async () => {
    const invalid = [undefined, "", "x".repeat(64)];
    for (const expectedSourceState of invalid) {
      const save = await saveSponsorEntitlementSourceAction("acme-2027", {
        kind: "tier", targetId: "tier-a", allowances: [], attendeeReportAllowed: null,
        expectedSourceState: expectedSourceState as string,
      });
      expect(save.success).toBe(false);
      const retire = await retireSponsorEntitlementSourceAction("acme-2027", {
        kind: "tier", targetId: "tier-a", sourceId: "src-1", reason: "No longer needed",
        expectedSourceState: expectedSourceState as string,
      });
      expect(retire.success).toBe(false);
    }
    expect(mocks.saveSource).not.toHaveBeenCalled();
    expect(mocks.retireSource).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});
