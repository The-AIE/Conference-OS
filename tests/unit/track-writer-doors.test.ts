/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[], active: false, options: [] as unknown[],
  permission: vi.fn(), revalidate: vi.fn(), audits: [] as unknown[],
}));
vi.mock("@/lib/event-permission", () => ({ requireEventPermission: state.permission }));
vi.mock("next/cache", () => ({ revalidatePath: state.revalidate }));
vi.mock("@/lib/db", () => {
  const row = (id: string) => state.rows.find(row => row.id === id);
  const tx = {
    event: { findUnique: async () => ({ id: "event", slug: "proof", venueId: null }) },
    track: {
      findUnique: async ({ where }: { where: { id: string } }) => row(where.id),
      findMany: async () => state.rows,
      findFirstOrThrow: async ({ where }: { where: { id: string } }) => ({ ...row(where.id), room: null, sessions: [] }),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const created = { id: `new-${state.rows.length}`, ...data, event: { slug: "proof" } };
        state.rows.push(created); return created;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => Object.assign(row(where.id)!, data),
    },
    cfpSubmission: { findMany: async () => [] },
    auditLog: { create: async (data: unknown) => { state.audits.push(data); } },
  };
  const root = Object.fromEntries(Object.entries(tx).map(([model, methods]) => [model,
    Object.fromEntries(Object.entries(methods).map(([name, method]) => [name, (...args: unknown[]) => {
      if (state.active) throw new Error("root query inside transaction");
      return (method as (...args: unknown[]) => unknown)(...args);
    }])),
  ]));
  return { prisma: { ...root, $transaction: async (fn: (client: typeof tx) => Promise<unknown>, options: unknown) => {
    state.options.push(options); state.active = true;
    const before = structuredClone(state.rows);
    try { return await fn(tx); } catch (error) { state.rows = before; throw error; } finally { state.active = false; }
  } } };
});
import * as settings from "@/app/(admin)/organizer/events/[slug]/settings/actions/program";
import * as schedule from "@/app/(admin)/organizer/events/[slug]/schedule/actions";
import { createTrack, updateTrack } from "@/lib/mcp-tools/handlers/tracks";
const ctx = { keyId: "test", role: "event_admin" as const, eventId: "event", scopes: ["mcp"] };
const doors = [
  { name: "mcp", create: (name: string) => createTrack({ name, confirm: true }, ctx, "event"), update: (name: string) => updateTrack({ trackId: "first", name }, ctx, "event") },
  { name: "settings", create: (name: string) => settings.createTrack("event", { name, description: null, color: null, roomId: null }), update: (name: string) => settings.updateTrack("first", { name }) },
  { name: "schedule", create: (name: string) => schedule.createTrack("event", { name }), update: (name: string) => schedule.updateTrack("event", "first", { name }) },
];
beforeEach(() => {
  state.rows = [{ id: "first", eventId: "event", name: "First", event: { slug: "proof" } }];
  state.active = false; state.options = []; state.audits = [];
  state.permission.mockReset().mockResolvedValue("organizer"); state.revalidate.mockReset();
});
it.each(doors)("$name uses canonical create/rename validation and collision checks", async door => {
  await door.create(" Cafe\u0301 ");
  expect(state.rows[1].name).toBe("Café");
  await expect(door.update("CAFÉ")).rejects.toThrow("Track name already exists in this event");
  expect(state.rows[0].name).toBe("First");
  if (door.name === "mcp") await expect(door.create("CAFÉ")).resolves.toMatchObject({ created: false });
  else await expect(door.create("CAFÉ")).rejects.toThrow("Track name already exists in this event");
  expect(state.rows).toHaveLength(2);
  await expect(door.create("A\u200bB")).rejects.toThrow("name must be a trimmed string of 1 to 120 Unicode code points");
  await expect(door.update("\u2060")).rejects.toThrow("name must be a trimmed string of 1 to 120 Unicode code points");
  expect(state.options.every(option => JSON.stringify(option) === JSON.stringify({ isolationLevel: "Serializable" }))).toBe(true);
});
it.each(doors)("$name preserves no-op behavior and invalidates the complete subtree only after a rename", async door => {
  await door.update("First");
  expect(state.options).toEqual([]); expect(state.audits).toEqual([]); expect(state.revalidate).not.toHaveBeenCalled();
  await door.update("Renamed");
  expect(state.rows[0].name).toBe("Renamed");
  expect(state.revalidate).toHaveBeenCalledWith("/events/proof", "layout");
  expect(state.revalidate).toHaveBeenCalledWith("/");
  if (door.name === "settings") expect(state.revalidate).toHaveBeenCalledWith("/organizer/events/proof/settings");
  if (door.name === "schedule") expect(state.revalidate).toHaveBeenCalledWith("/organizer/events/proof/schedule");
});
it.each(doors.slice(1))("$name preserves permission failures before any transaction", async door => {
  state.permission.mockRejectedValue(new Error("permission denied"));
  await expect(door.create("New")).rejects.toThrow("permission denied");
  await expect(door.update("New")).rejects.toThrow("permission denied");
  expect(state.options).toEqual([]); expect(state.rows).toHaveLength(1); expect(state.revalidate).not.toHaveBeenCalled();
});
