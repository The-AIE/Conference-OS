/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { disposableStampTarget } from "@/lib/disposable-database-stamp";
import { assertSeedTargetAllowed } from "../../prisma/seed";

const mocks = vi.hoisted(() => ({ create: vi.fn(), direct: false }));
vi.mock("@/lib/prisma-factory", () => ({ createPrismaClient: mocks.create }));
vi.mock("../../scripts/lib/is-main.mjs", () => ({ isMainModule: () => mocks.direct }));
const URL = "postgresql://ep-example-staging-pooler.us-east-1.aws.neon.tech/db";
afterEach(() => { mocks.direct = false; vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it.each([false, true])("prisma seed requires matching remote stamp: %s (#294)", async (matching) => {
  const exit = vi.fn();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  await assertSeedTargetAllowed({ disposableDatabaseStamp: {
    findUnique: async () => matching ? { target: disposableStampTarget(URL)! } : null,
  } }, URL, undefined, exit);
  expect(exit.mock.calls).toEqual(matching ? [] : [[1]]);
});

describe.each(["demo", "orbital"])("%s remote seed entry point (#294)", (script) => {
  it.each([false, true])("writes only with a matching stamp: %s", async (matching) => {
    vi.resetModules();
    vi.stubEnv("DATABASE_URL", URL);
    vi.stubEnv("SEED_FORCE", "");
    mocks.direct = true;
    const writes: Array<{ demoMode: boolean; slug: string }> = [];
    let finished = false;
    const disconnect = vi.fn(async () => {});
    const client = {
      disposableDatabaseStamp: { findUnique: async () => matching ? { target: disposableStampTarget(URL) } : null },
      venue: { findFirst: async () => ({ id: "venue" }), update: async () => ({ id: "venue" }) },
      room: { findFirst: async () => ({ id: "room" }), update: async () => ({ id: "room" }) },
      event: {
        findUnique: async () => null,
        create: async ({ data }: { data: { demoMode: boolean; slug: string } }) => {
          writes.push(data);
          throw new Error("stop after recording the first seed write");
        },
      },
      $disconnect: disconnect,
    };
    mocks.create.mockReturnValue(client);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation((message) => {
      if (String(message).toLowerCase().includes("seed failed")) finished = true;
    });
    vi.spyOn(process, "exit").mockImplementation(() => {
      if (!finished) throw new Error("seed refused before writes");
      return undefined as never;
    });
    if (script === "demo") await import("../../scripts/seed-demo");
    else await import("../../scripts/seed-orbital-summit-2026");
    await vi.waitFor(() => expect(finished).toBe(true));
    expect(writes.map(({ demoMode, slug }) => ({ demoMode, slug }))).toEqual(
      matching ? [{ demoMode: true, slug: script === "demo" ? "conferenceos-demo" : "orbital-summit-2026" }] : [],
    );
    if (matching) expect(disconnect).toHaveBeenCalledOnce();
  });
});
