/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { existsSync } from "node:fs";
import type { execFile as ExecFile } from "node:child_process";
import { join } from "node:path";
import type { PrismaClient } from "@prisma/client";
import { expect, it, vi } from "vitest";
import type * as PostgresHarnessModule from "../helpers/postgres-harness";
import type {
  BinaryLookup,
  ChildProcessRunner,
  DescribeWithPostgresOptions,
  PostgresSuiteRegistrar,
  ThrowawayPostgres,
} from "../helpers/postgres-harness";

const BIN_DIR = "/usr/lib/postgresql/16/bin";

const seam = vi.hoisted(() => ({
  runner: undefined as ChildProcessRunner | undefined,
  commands: [] as Array<{ command: string; args: string[]; timeout?: number }>,
  registrations: [] as Array<{
    name: string;
    options: DescribeWithPostgresOptions | undefined;
  }>,
}));

vi.mock("../helpers/postgres-harness", async (importOriginal) => {
  const original = await importOriginal<typeof PostgresHarnessModule>();
  return {
    ...original,
    createSetsidPostgresRunner: () => ((request) => {
      if (!seam.runner) throw new Error('Recorded PostgreSQL runner is missing');
      return seam.runner(request);
    }) satisfies ChildProcessRunner,
    describeWithPostgres: (
      name: string,
      _suite: (getDb: () => ThrowawayPostgres) => void,
      options?: DescribeWithPostgresOptions,
    ) => {
      seam.registrations.push({ name, options });
    },
  };
});

function recordingRegistrar() {
  let beforeAllHook: (() => unknown) | undefined;
  let afterAllHook: (() => unknown) | undefined;
  const api: PostgresSuiteRegistrar = {
    describe: (_name, suite) => suite(),
    describeSkip: () => undefined,
    beforeAll: (hook) => {
      beforeAllHook = hook;
    },
    afterAll: (hook) => {
      afterAllHook = hook;
    },
    it: () => undefined,
    itSkip: () => undefined,
  };
  return {
    api,
    beforeAll: () => beforeAllHook?.(),
    afterAll: () => afterAllHook?.(),
  };
}

it("registers the Stripe invoice suite with portable owned PostgreSQL startup and cleanup", async () => {
  seam.commands.length = 0;
  seam.registrations.length = 0;
  await import("../integration/stripe-open-invoice.integration");

  expect(seam.registrations).toEqual([
    {
      name: "Stripe open invoice holds (#525)",
      options: { runChild: expect.any(Function) },
    },
  ]);

  const harness = await vi.importActual<typeof PostgresHarnessModule>(
    "../helpers/postgres-harness",
  );
  const recorded = recordingRegistrar();
  const lookup: BinaryLookup = (name) => join(BIN_DIR, name);
  const options = seam.registrations[0]?.options;
  let ownedDirectory: string | undefined;
  const exec = ((
    command: string,
    args: string[],
    childOptions: { timeout?: number },
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ) => {
    if (command === "setsid") {
      seam.commands.push({ command, args, timeout: childOptions.timeout });
      callback(
        Object.assign(new Error("spawn setsid ENOENT"), { code: "ENOENT" }),
        "",
        "",
      );
    } else {
      seam.commands.push({ command, args, timeout: childOptions.timeout });
      callback(null, "", "");
    }
    return undefined;
  }) as unknown as typeof ExecFile;
  seam.runner = harness.createSetsidPostgresRunner(exec);
  harness.describeWithPostgres("captured Stripe invoice registration", () => undefined, {
    ...options,
    env: { COS_REQUIRE_POSTGRES: "1" },
    lookup,
    registrar: recorded.api,
    runChild: options?.runChild ?? harness.createDefaultChildProcessRunner(exec),
    onDirectory: (directory) => {
      ownedDirectory = directory;
    },
    createClient: () =>
      ({ $disconnect: async () => undefined }) as unknown as PrismaClient,
  });

  await recorded.beforeAll();
  try {
    expect(ownedDirectory).toBeTypeOf("string");
    expect(existsSync(ownedDirectory!)).toBe(true);
    expect(seam.commands).toContainEqual(expect.objectContaining({ command: 'setsid', args: expect.arrayContaining([join(BIN_DIR, 'pg_ctl'), 'start']) }));
    expect(seam.commands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ command: join(BIN_DIR, "initdb"), timeout: 60_000 }),
        expect.objectContaining({
          command: join(BIN_DIR, "pg_ctl"),
          args: expect.arrayContaining(["start"]),
          timeout: 60_000,
        }),
      ]),
    );
  } finally {
    await recorded.afterAll();
  }
  expect(existsSync(ownedDirectory!)).toBe(false);
  expect(seam.commands).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        command: join(BIN_DIR, "pg_ctl"),
        args: expect.arrayContaining(["stop"]),
        timeout: 30_000,
      }),
    ]),
  );
});
