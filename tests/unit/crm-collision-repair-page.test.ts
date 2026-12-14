// @vitest-environment jsdom
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type * as Auth from "@/lib/auth";
import type * as CrmActions from "@/app/(admin)/organizer/events/[slug]/crm/actions";
import Page from "@/app/(admin)/organizer/events/[slug]/crm/collisions/page";

const state = vi.hoisted(() => ({ needsRepair: 7 }));
vi.mock("@/lib/auth", async importOriginal => ({
  ...await importOriginal<typeof Auth>(), requireAdminOrDemoEvent: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: { event: { findUnique: async () => ({ id: "event", slug: "conf", name: "Conference" }) } } }));
vi.mock("@/app/(admin)/organizer/events/[slug]/crm/actions", async importOriginal => ({
  ...await importOriginal<typeof CrmActions>(),
  listCrmContactCollisionsAction: async () => ({ success: true, rows: [], truncated: false, needsRepair: state.needsRepair }),
}));
vi.mock("@/app/(admin)/organizer/events/[slug]/crm/crm-nav", () => ({ default: () => null }));
vi.mock("@/app/(admin)/organizer/events/[slug]/crm/collisions/collision-review", () => ({ default: () => null }));
beforeEach(() => cleanup());

it("shows the exact repair count as read-only guidance without decision controls", async () => {
  state.needsRepair = 7;
  render(await Page({ params: Promise.resolve({ slug: "conf" }) }));
  expect(screen.getByRole("status").textContent).toBe("Needs repair: 7. These stored collisions cannot be reviewed until their data is repaired. They are excluded from the active queue and its limit; this count does not change their status.");
  expect(screen.queryByRole("button")).toBeNull();
  expect(document.querySelector("input, form")).toBeNull();
});

it("omits repair guidance when every stored snapshot is usable", async () => {
  state.needsRepair = 0;
  render(await Page({ params: Promise.resolve({ slug: "conf" }) }));
  expect(screen.queryByRole("status")).toBeNull();
});
