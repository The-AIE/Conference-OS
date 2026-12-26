/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from "react";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "../helpers/component-render";
import type { AccessPersonRow } from "../../src/lib/access-directory";

const mocks = vi.hoisted(() => ({
  searchAccessAction: vi.fn(),
  deletePersonAccessAction: vi.fn(),
  previewDeletePersonAction: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh, push: () => undefined }),
}));

vi.mock("../../src/app/(admin)/organizer/admin/users/actions", () => ({
  addOrganizerAction: vi.fn(),
  changeEventRoleAction: vi.fn(),
  deletePersonAccessAction: mocks.deletePersonAccessAction,
  previewDeletePersonAction: mocks.previewDeletePersonAction,
  refreshAccessDirectoryAction: vi.fn(),
  removeEventMembershipAction: vi.fn(),
  searchAccessAction: mocks.searchAccessAction,
  setMcpAccessAction: vi.fn(),
  setSiteAdminAction: vi.fn(),
}));

import { UsersAndRolesClient } from "../../src/app/(admin)/organizer/admin/users/users-and-roles-client";

function pat(overrides: Partial<AccessPersonRow> = {}): AccessPersonRow {
  return {
    key: "user:user_pat",
    userId: "user_pat",
    name: "Pat Example",
    email: "pat@example.com",
    hasAccount: true,
    accountMissing: false,
    siteAdmin: true,
    siteRole: "admin",
    mcpAdmin: true,
    memberships: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.previewDeletePersonAction.mockResolvedValue({ success: true, previewVersion: "a".repeat(32) });
});

describe("Users & roles delete", () => {
  it("re-runs the search after a delete that stops part way, so the row shows what's left", async () => {
    mocks.searchAccessAction
      .mockResolvedValueOnce({ success: true, rows: [pat()] })
      .mockResolvedValueOnce({ success: true, rows: [pat({ siteAdmin: false, siteRole: null, mcpAdmin: false })] });
    mocks.deletePersonAccessAction.mockResolvedValue({
      success: false,
      error: "Couldn't remove the Example role for Pat Example: the database write failed. Already removed: site admin, MCP access. Try again.",
    });

    render(
      createElement(UsersAndRolesClient, {
        currentUserId: "user_admin",
        rows: [],
        events: [],
        accountsScanned: 10,
      })
    );

    fireEvent.change(screen.getByLabelText("Search by email or name"), {
      target: { value: "pat" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete Pat Example from Users & roles" }));
    await screen.findByRole("button", { name: "Delete access" });
    fireEvent.click(screen.getByRole("button", { name: "Delete access" }));

    await waitFor(() => expect(mocks.searchAccessAction).toHaveBeenCalledTimes(2));
    expect(mocks.searchAccessAction).toHaveBeenLastCalledWith("pat");
    expect(await screen.findByText(/Already removed: site admin, MCP access/)).toBeTruthy();
    // The confirm panel closed; it no longer lists access that is gone.
    expect(screen.queryByRole("button", { name: "Delete access" })).toBeNull();
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("keeps the record of what was removed when the refresh search fails", async () => {
    mocks.searchAccessAction
      .mockResolvedValueOnce({ success: true, rows: [pat()] })
      .mockRejectedValueOnce(new Error("network"));
    mocks.deletePersonAccessAction.mockResolvedValue({
      success: false,
      error: "Couldn't remove the Example role for Pat Example: the database write failed. Already removed: site admin, MCP access. Try again.",
    });

    render(
      createElement(UsersAndRolesClient, {
        currentUserId: "user_admin",
        rows: [],
        events: [],
        accountsScanned: 10,
      })
    );
    fireEvent.change(screen.getByLabelText("Search by email or name"), {
      target: { value: "pat" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete Pat Example from Users & roles" }));
    await screen.findByRole("button", { name: "Delete access" });
    fireEvent.click(screen.getByRole("button", { name: "Delete access" }));

    await waitFor(() => expect(mocks.searchAccessAction).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Already removed: site admin, MCP access/)).toBeTruthy();
    expect(screen.queryByText("Search failed. Try again.")).toBeNull();
    // The old results would show access the delete already removed, so they go.
    expect(screen.queryByRole("button", { name: "Delete Pat Example from Users & roles" })).toBeNull();
  });

  it("sends only the account id for an account, and only the emails for an invitation", async () => {
    const invite: AccessPersonRow = {
      ...pat(),
      key: "email:jo@example.org",
      userId: null,
      name: null,
      email: "jo@example.org",
      hasAccount: false,
      siteAdmin: false,
      siteRole: null,
      mcpAdmin: false,
      memberships: [
        { memberId: "m1", eventId: "evt_a", eventName: "A", eventSlug: "a", email: "jo@example.org", userId: null, role: "ADMIN" },
        // Stored in another case; the row groups it with the first, so one key is sent.
        { memberId: "m2", eventId: "evt_b", eventName: "B", eventSlug: "b", email: "Jo@Example.ORG", userId: null, role: "ADMIN" },
      ],
    };
    mocks.searchAccessAction.mockResolvedValue({ success: true, rows: [pat(), invite] });
    mocks.deletePersonAccessAction.mockResolvedValue({ success: true, message: "Deleted." });

    render(
      createElement(UsersAndRolesClient, {
        currentUserId: "user_admin",
        rows: [],
        events: [],
        accountsScanned: 10,
      })
    );
    fireEvent.change(screen.getByLabelText("Search by email or name"), {
      target: { value: "example" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete Pat Example from Users & roles" }));
    await screen.findByRole("button", { name: "Delete access" });
    fireEvent.click(screen.getByRole("button", { name: "Delete access" }));
    await waitFor(() => expect(mocks.deletePersonAccessAction).toHaveBeenCalledTimes(1));
    expect(mocks.deletePersonAccessAction).toHaveBeenLastCalledWith({
      userId: "user_pat",
      emails: undefined,
      confirmed: true,
      previewVersion: "a".repeat(32),
    });

    fireEvent.click(await screen.findByRole("button", { name: "Delete jo@example.org from Users & roles" }));
    await screen.findByRole("button", { name: "Delete access" });
    fireEvent.click(screen.getByRole("button", { name: "Delete access" }));
    await waitFor(() => expect(mocks.deletePersonAccessAction).toHaveBeenCalledTimes(2));
    expect(mocks.deletePersonAccessAction).toHaveBeenLastCalledWith({
      userId: null,
      emails: ["jo@example.org"],
      confirmed: true,
      previewVersion: "a".repeat(32),
    });
  });

  function renderAndOpenDelete() {
    render(
      createElement(UsersAndRolesClient, {
        currentUserId: "user_admin",
        rows: [],
        events: [],
        accountsScanned: 10,
      })
    );
    fireEvent.change(screen.getByLabelText("Search by email or name"), {
      target: { value: "pat" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
  }

  it("refreshes after a delete whose response was lost, since it may have removed access", async () => {
    mocks.searchAccessAction
      .mockResolvedValueOnce({ success: true, rows: [pat()] })
      .mockResolvedValueOnce({ success: true, rows: [pat({ siteAdmin: false, siteRole: null })] });
    mocks.deletePersonAccessAction.mockRejectedValue(new Error("network"));

    renderAndOpenDelete();
    fireEvent.click(await screen.findByRole("button", { name: "Delete Pat Example from Users & roles" }));
    await screen.findByRole("button", { name: "Delete access" });
    fireEvent.click(screen.getByRole("button", { name: "Delete access" }));

    await waitFor(() => expect(mocks.searchAccessAction).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/some access may have been removed/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete access" })).toBeNull();
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("doesn't bring back results the operator cleared while a delete was running", async () => {
    mocks.searchAccessAction.mockResolvedValue({ success: true, rows: [pat()] });
    let finishDelete!: (value: unknown) => void;
    mocks.deletePersonAccessAction.mockReturnValue(new Promise((resolve) => (finishDelete = resolve)));

    renderAndOpenDelete();
    fireEvent.click(await screen.findByRole("button", { name: "Delete Pat Example from Users & roles" }));
    await screen.findByRole("button", { name: "Delete access" });
    fireEvent.click(screen.getByRole("button", { name: "Delete access" }));
    await waitFor(() => expect(mocks.deletePersonAccessAction).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    finishDelete({ success: true, message: "Deleted Pat Example from Users & roles." });

    expect(await screen.findByText(/Deleted Pat Example/)).toBeTruthy();
    // No refresh search for the cleared query, and no rows back on screen.
    expect(mocks.searchAccessAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Delete Pat Example from Users & roles" })).toBeNull();
  });

  it("refreshes a newer search still loading, not the older one on screen, when a delete finishes", async () => {
    const alex = pat({ key: "user:user_alex", userId: "user_alex", name: "Alex Example", email: "alex@example.com" });
    let finishAlex!: (value: unknown) => void;
    mocks.searchAccessAction.mockImplementation((query: string) =>
      query === "alex"
        ? mocks.searchAccessAction.mock.calls.filter(([q]) => q === "alex").length === 1
          ? new Promise((resolve) => (finishAlex = resolve))
          : Promise.resolve({ success: true, rows: [alex] })
        : Promise.resolve({ success: true, rows: [pat()] })
    );
    let finishDelete!: (value: unknown) => void;
    mocks.deletePersonAccessAction.mockReturnValue(new Promise((resolve) => (finishDelete = resolve)));

    renderAndOpenDelete();
    fireEvent.click(await screen.findByRole("button", { name: "Delete Pat Example from Users & roles" }));
    await screen.findByRole("button", { name: "Delete access" });
    fireEvent.click(screen.getByRole("button", { name: "Delete access" }));
    await waitFor(() => expect(mocks.deletePersonAccessAction).toHaveBeenCalledTimes(1));

    // Find Alex while the delete runs; that search is still loading when it finishes.
    fireEvent.change(screen.getByLabelText("Search by email or name"), { target: { value: "alex" } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    await waitFor(() => expect(mocks.searchAccessAction).toHaveBeenCalledWith("alex"));
    finishDelete({ success: true, message: "Deleted Pat Example from Users & roles." });

    expect(await screen.findByRole("button", { name: "Delete Alex Example from Users & roles" })).toBeTruthy();
    // The refresh ran the newer query, never the older one on screen.
    expect(mocks.searchAccessAction.mock.calls.map(([q]) => q)).toEqual(["pat", "alex", "alex"]);
    // The first Alex search answering late changes nothing. act flushes the
    // update it would cause before the check.
    await act(async () => {
      finishAlex({ success: true, rows: [] });
    });
    expect(screen.getByRole("button", { name: "Delete Alex Example from Users & roles" })).toBeTruthy();
  });

  it("keeps refreshing the search on screen after an empty Find is rejected", async () => {
    mocks.searchAccessAction.mockImplementation(async (query: string) =>
      query.trim() ? { success: true, rows: [pat()] } : { success: false, error: "Enter an email or name." }
    );
    mocks.deletePersonAccessAction.mockResolvedValue({ success: true, message: "Deleted Pat Example from Users & roles." });

    renderAndOpenDelete();
    const deleteButton = await screen.findByRole("button", { name: "Delete Pat Example from Users & roles" });
    fireEvent.change(screen.getByLabelText("Search by email or name"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    await waitFor(() => expect(mocks.searchAccessAction).toHaveBeenCalledTimes(2));

    fireEvent.click(deleteButton);
    await screen.findByRole("button", { name: "Delete access" });
    fireEvent.click(screen.getByRole("button", { name: "Delete access" }));

    expect(await screen.findByText(/Deleted Pat Example/)).toBeTruthy();
    // Pat's rows were still on screen, so they are the ones refreshed.
    await waitFor(() => expect(mocks.searchAccessAction.mock.calls.map(([q]) => q)).toEqual(["pat", "   ", "pat"]));
  });

  it("refreshes the search on screen, not a newer Find that failed", async () => {
    mocks.searchAccessAction.mockImplementation(async (query: string) =>
      query === "pat" ? { success: true, rows: [pat()] } : { success: false, error: "Search failed. Try again." }
    );
    mocks.deletePersonAccessAction.mockResolvedValue({ success: true, message: "Deleted Pat Example from Users & roles." });

    renderAndOpenDelete();
    const deleteButton = await screen.findByRole("button", { name: "Delete Pat Example from Users & roles" });
    fireEvent.change(screen.getByLabelText("Search by email or name"), { target: { value: "zz" } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findByText("Search failed. Try again.")).toBeTruthy();

    fireEvent.click(deleteButton);
    await screen.findByRole("button", { name: "Delete access" });
    fireEvent.click(screen.getByRole("button", { name: "Delete access" }));

    expect(await screen.findByText(/Deleted Pat Example/)).toBeTruthy();
    await waitFor(() => expect(mocks.searchAccessAction.mock.calls.map(([q]) => q)).toEqual(["pat", "zz", "pat"]));
  });

  it("refreshes the search on screen when a delete finishes while an empty Find is still loading", async () => {
    let finishEmpty!: (value: unknown) => void;
    mocks.searchAccessAction.mockImplementation((query: string) =>
      query.trim()
        ? Promise.resolve({ success: true, rows: [pat()] })
        : new Promise((resolve) => (finishEmpty = resolve))
    );
    let finishDelete!: (value: unknown) => void;
    mocks.deletePersonAccessAction.mockReturnValue(new Promise((resolve) => (finishDelete = resolve)));

    renderAndOpenDelete();
    fireEvent.click(await screen.findByRole("button", { name: "Delete Pat Example from Users & roles" }));
    await screen.findByRole("button", { name: "Delete access" });
    fireEvent.click(screen.getByRole("button", { name: "Delete access" }));
    await waitFor(() => expect(mocks.deletePersonAccessAction).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("Search by email or name"), { target: { value: " " } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    await waitFor(() => expect(mocks.searchAccessAction).toHaveBeenCalledTimes(2));
    finishDelete({ success: true, message: "Deleted Pat Example from Users & roles." });

    // Pat's rows are on screen and the empty Find can't replace them, so
    // they are what the refresh re-runs.
    await waitFor(() => expect(mocks.searchAccessAction.mock.calls.map(([q]) => q)).toEqual(["pat", " ", "pat"]));
    await act(async () => {
      finishEmpty({ success: false, error: "Enter an email or name." });
    });
  });
});
