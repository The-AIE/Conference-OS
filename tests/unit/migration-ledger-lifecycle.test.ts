/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as Vitest from "vitest";
import type { ExecFileException } from "node:child_process";
import type * as ChildProcess from "node:child_process";
import { existsSync } from "node:fs";
import type * as PostgresHarness from "../helpers/postgres-harness";

type Case = () => void | Promise<void>;
type Callback = (error: ExecFileException | null, stdout: string, stderr: string) => void;

// Register the real suite against controlled process completion. The integration
// configuration separately runs the same suite with real Prisma and PostgreSQL.
async function registerLedgerSuite() {
  vi.resetModules();
  const setup: Case[] = [];
  const cases = new Map<string, Case>();
  const commands: string[][] = [];
  let completeDiff: Callback | undefined;
  let dotenvPath: string | undefined;
  let notifyStarted: () => void = () => {};
  const started = new Promise<void>((resolve) => { notifyStarted = resolve; });

  vi.doMock("vitest", async (importOriginal) => ({
    ...await importOriginal<typeof Vitest>(),
    beforeAll: (fn: Case) => { setup.push(fn); },
    it: (name: string, fn: Case) => { cases.set(name, fn); },
  }));
  vi.doMock("../helpers/postgres-harness", async (importOriginal) => ({
    ...await importOriginal<typeof PostgresHarness>(),
    describeWithPostgres: (_name: string, register: (getDb: () => unknown) => void) => {
      register(() => ({
        databaseUrl: new URL("conference_os_test", "postgresql://postgres@127.0.0.1:54321/").toString(),
      }));
    },
  }));
  vi.doMock("node:child_process", async (importOriginal) => ({
    ...await importOriginal<typeof ChildProcess>(),
    execFileSync: () => "/unused/postgres/bin",
    execFile: (
      command: string,
      args: string[],
      options: { env: NodeJS.ProcessEnv },
      callback: Callback,
    ) => {
      commands.push([command, ...args]);
      if (args[0] === "migrate") {
        completeDiff = callback;
        dotenvPath = options.env.DOTENV_CONFIG_PATH;
        notifyStarted();
      } else {
        callback(null, "", "");
      }
    },
  }));
  await import("../integration/migration-ledger-alignment.integration");
  return {
    setup,
    cases,
    commands,
    started,
    dotenvPath: () => dotenvPath,
    complete: (error: ExecFileException | null, stdout: string) => {
      if (!completeDiff) throw new Error("migration diff has not started");
      completeDiff(error, stdout, "");
    },
  };
}

afterEach(() => {
  vi.doUnmock("vitest");
  vi.doUnmock("../helpers/postgres-harness");
  vi.doUnmock("node:child_process");
  vi.resetModules();
});

describe("migration ledger process lifecycle (#600)", () => {
  it("awaits the full diff in setup before assertions or shadow database reuse", async () => {
    const suite = await registerLedgerSuite();
    expect(suite.setup).toHaveLength(1);
    let settled = false;
    const ready = Promise.resolve(suite.setup[0]()).then(() => { settled = true; });
    await suite.started;
    expect(settled).toBe(false);
    expect(suite.commands).toHaveLength(3);
    expect(suite.commands[2].slice(1)).toEqual([
      "migrate", "diff", "--from-migrations", "prisma/migrations",
      "--to-schema", "prisma/schema.prisma", "--exit-code",
    ]);
    const dotenvPath = suite.dotenvPath()!;
    expect(existsSync(dotenvPath)).toBe(true);

    suite.complete(null, "No difference detected");
    await ready;
    expect(settled).toBe(true);
    expect(existsSync(dotenvPath)).toBe(false);
    await suite.cases.get("prisma migrate diff from migrations to the schema exits 0")!();
    expect(suite.commands).toHaveLength(3);
    await suite.cases.get("recreates the shadow database when that name already exists")!();
    expect(suite.commands).toHaveLength(7);
  });

  it.each([
    { name: "nonempty diff", error: { code: 2 }, output: "Schema differs" },
    { name: "missing empty-diff confirmation", error: null, output: "" },
    { name: "terminated process", error: { killed: true, signal: "SIGTERM" }, output: "No difference detected" },
  ])("retains the result assertion and cleans up after $name", async ({ error, output }) => {
    const suite = await registerLedgerSuite();
    expect(suite.setup).toHaveLength(1);
    const ready = suite.setup[0]();
    await suite.started;
    suite.complete(error as ExecFileException | null, output);
    await ready;
    expect(existsSync(suite.dotenvPath()!)).toBe(false);
    expect(() => suite.cases.get("prisma migrate diff from migrations to the schema exits 0")!()).toThrow();
  });
});
