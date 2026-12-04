/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { execFileSync, spawn } from "node:child_process";
import type * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runVercelBuild } from "../../scripts/build.mjs";
import { createDefaultStampClient, productionPrismaDatabaseUrl } from "../../scripts/build-disposable-stamp-guard.mjs";
import { connectAndApplyLedgerRenames } from "../../scripts/migration-ledger-renames.mjs";
import type * as LedgerRenames from "../../scripts/migration-ledger-renames.mjs";
vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof ChildProcess>(), spawn: vi.fn(),
}));
vi.mock("../../scripts/migration-ledger-renames.mjs", async (importOriginal) => ({
  ...await importOriginal<typeof LedgerRenames>(),
  connectAndApplyLedgerRenames: vi.fn().mockResolvedValue([]),
}));
const databaseUrl = "postgresql://reader@localhost:5432/stamp_test?sslmode=verify-full";
const originalExitCode = process.exitCode;
function fixture(stamp: object | null = null) {
  const query = vi.fn().mockResolvedValue(stamp);
  const rawQuery = vi.fn().mockResolvedValue([{ empty: false }]);
  const connect = vi.fn().mockResolvedValue(undefined);
  const disconnect = vi.fn().mockResolvedValue(undefined);
  const createStampClient = vi.fn().mockResolvedValue({
    disposableDatabaseStamp: { findFirst: query }, $queryRaw: rawQuery,
    $connect: connect, $disconnect: disconnect,
  });
  const runCommand = vi.fn().mockResolvedValue({ code: 0, stdout: "", stderr: "" });
  const renameLedger = vi.mocked(connectAndApplyLedgerRenames).mockClear();
  return { query, rawQuery, connect, disconnect, createStampClient, runCommand, renameLedger };
}
beforeEach(() => {
  process.exitCode = 0;
  for (const name of Object.keys(process.env)) {
    if (name.startsWith("PG") || name === "NODE_TLS_REJECT_UNAUTHORIZED") vi.stubEnv(name, undefined);
  }
  vi.stubEnv("VERCEL", "1"); vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("DATABASE_URL", databaseUrl); vi.stubEnv("EXPECTED_DATABASE_HOST", "localhost");
  vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
  vi.stubEnv("CLERK_SECRET_KEY", undefined); vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("PROTECTED_DATABASE_HOSTS", "");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  process.exitCode = originalExitCode; vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.useRealTimers();
});
function refused(f: ReturnType<typeof fixture>, code: string) {
  expect(process.exitCode).toBe(1);
  expect(f.runCommand).not.toHaveBeenCalled(); expect(f.renameLedger).not.toHaveBeenCalled();
  const messages: Record<string, string> = {
    STAMPED_DATABASE_REFUSAL: "Production database is stamped disposable. After owner approval, remove its stamp with DATABASE_URL=<target-database-url> npm run db:stamp-disposable -- --remove, or repoint Production to an unstamped database.",
    STAMP_CONNECTION_FAILED: "Database connection failed or closed.",
    STAMP_TIMEOUT: "Stamp read deadline or database timeout exceeded.",
    STAMP_AUTH_FAILED: "Database authentication failed.",
    STAMP_PERMISSION_DENIED: "Database permission denied.",
    STAMP_TLS_READ_FAILED: "TLS certificate verification or configuration failed; require sslmode=verify-full.",
    STAMP_TABLE_MISSING: "Stamp table is missing; apply its migration before building.",
    STAMP_CLIENT_LOAD_FAILED: "Disposable-stamp client could not be loaded.",
    STAMP_READ_FAILED: "Stamp read did not establish whether a stamp exists.",
  };
  expect(console.error).toHaveBeenCalledWith(`[disposable-stamp] ${code}: Refusing build. ${messages[code]}`);
  expect(console.warn).not.toHaveBeenCalled();
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(databaseUrl);
}
describe("production disposable-stamp build refusal", () => {
  it("enumerates every production stamp reader and assertion caller", () => {
    const paths = execFileSync("git", ["ls-files"], { encoding: "utf8" }).trim().split("\n")
      .filter((path) => /\.[cm]?[jt]sx?$/.test(path) && !/\.(test|spec)\./.test(path) && !path.startsWith("tests/"));
    for (const name of ["readProductionDatabaseStamp", "assertProductionDatabaseNotStamped"]) {
      const callers = paths.filter((path) => readFileSync(path, "utf8").includes(name));
      expect(callers).toEqual(name === "readProductionDatabaseStamp"
        ? ["scripts/build-disposable-stamp-guard.mjs"]
        : ["scripts/build-disposable-stamp-guard.mjs", "scripts/build.mjs"]);
    }
  });
  it("sets strict TLS in the actual Prisma child environment only", async () => {
    const spawned: { args: readonly string[]; env: NodeJS.ProcessEnv }[] = [];
    vi.mocked(spawn).mockImplementation((_command, args, options) => {
      spawned.push({ args: args as readonly string[], env: options!.env! });
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
      queueMicrotask(() => child.emit("close", 0));
      return child as unknown as ReturnType<typeof spawn>;
    });
    const f = fixture();
    await runVercelBuild({ createStampClient: f.createStampClient });
    expect(process.exitCode).toBe(0);
    expect(spawned.map(({ args }) => args.slice(0, 2))).toEqual([["migrate", "diff"], ["run", "build"]]);
    expect(spawned[0].env.DATABASE_URL).toBe(productionPrismaDatabaseUrl(databaseUrl));
    expect(spawned[1].env.DATABASE_URL).toBe(databaseUrl);
    expect(process.env.DATABASE_URL).toBe(databaseUrl);
  });
  it("passes strict TLS only to every Prisma command and preserves the application URL", async () => {
    const f = fixture();
    f.runCommand.mockResolvedValueOnce({ code: 0, stdout: 'CREATE TABLE "tls_probe" (id INTEGER);', stderr: "" });
    await runVercelBuild(f);
    expect(process.exitCode).toBe(0);
    const calls = f.runCommand.mock.calls as unknown as [string, string[], string][];
    expect(calls.map(([, args]) => args.slice(0, 2))).toEqual([
      ["migrate", "diff"], ["migrate", "deploy"], ["migrate", "diff"], ["run", "build"],
    ]);
    for (const [, args, url] of calls) expect(url).toBe(args[0] === "migrate" ? productionPrismaDatabaseUrl(databaseUrl) : databaseUrl);
    expect(process.env.DATABASE_URL).toBe(databaseUrl);
  });
  it.each([
    ["unstamped", null, 0], ["stamped", { id: "stamp", target: "copied target" }, 1],
  ])("successful read: %s", async (_name, row, exit) => {
    const f = fixture(row as object | null); await runVercelBuild(f);
    expect(process.exitCode).toBe(exit); expect(f.disconnect).toHaveBeenCalledOnce();
    expect(f.query).toHaveBeenCalledWith({ select: { id: true } }); expect(f.rawQuery).not.toHaveBeenCalled();
    if (exit) refused(f, "STAMPED_DATABASE_REFUSAL");
    else {
      expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
      expect(console.log).toHaveBeenCalledWith("[disposable-stamp] Production database has no disposable stamp.");
    }
  });
  it.each([
    ["connection refused", { code: "ECONNREFUSED" }, "STAMP_CONNECTION_FAILED"],
    ["reset", { code: "ECONNRESET" }, "STAMP_CONNECTION_FAILED"],
    ["Prisma unreachable", { code: "P1001" }, "STAMP_CONNECTION_FAILED"],
    ["adapter close", { cause: { kind: "ConnectionClosed" } }, "STAMP_CONNECTION_FAILED"],
    ["clean close during negotiation", { message: "Connection terminated unexpectedly" }, "STAMP_CONNECTION_FAILED"],
    ["timeout", { code: "ETIMEDOUT" }, "STAMP_TIMEOUT"],
    ["statement timeout", { code: "57014" }, "STAMP_TIMEOUT"],
    ["authentication", { code: "28P01" }, "STAMP_AUTH_FAILED"],
    ["permission", { code: "42501" }, "STAMP_PERMISSION_DENIED"],
    ["certificate", { code: "CERT_HAS_EXPIRED" }, "STAMP_TLS_READ_FAILED"],
    ["hostname", { code: "ERR_TLS_CERT_ALTNAME_INVALID" }, "STAMP_TLS_READ_FAILED"],
    ["Prisma TLS", { code: "P1011" }, "STAMP_TLS_READ_FAILED"],
    ["adapter TLS", { cause: { kind: "TlsConnectionError" } }, "STAMP_TLS_READ_FAILED"],
    ["unknown", { code: "unexpected" }, "STAMP_READ_FAILED"],
  ])("refuses %s before schema work", async (_name, error, code) => {
    const f = fixture(); f.query.mockRejectedValue(Object.assign(new Error(databaseUrl), error));
    await runVercelBuild(f); refused(f, code); expect(f.disconnect).toHaveBeenCalledOnce();
  });
  it.each([
    { code: "42P01" }, { code: "P2021" }, { code: "P2010", meta: { code: "42P01" } },
    { meta: { driverAdapterError: { cause: { kind: "TableDoesNotExist" } } } },
  ])("refuses missing stamp table even on an empty database: %j", async (error) => {
    const f = fixture(); f.query.mockRejectedValue(error); f.rawQuery.mockResolvedValue([{ empty: true }]);
    await runVercelBuild(f); refused(f, "STAMP_TABLE_MISSING");
    expect(f.rawQuery).not.toHaveBeenCalled();
  });
  it.each([undefined, false, 0, "", "unexpected"])("refuses malformed successful reads: %j", async (value) => {
    const f = fixture(); f.query.mockResolvedValue(value);
    await runVercelBuild(f); refused(f, "STAMP_READ_FAILED");
  });
  it.each(["connect", "query", "createStampClient"] as const)("bounds never-resolving %s and refuses", async (operation) => {
    vi.useFakeTimers(); const f = fixture();
    f[operation].mockImplementation(() => new Promise(() => {}));
    let finished = false; const build = runVercelBuild(f).then(() => { finished = true; });
    await vi.advanceTimersByTimeAsync(14_999); expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(1); await build; refused(f, "STAMP_TIMEOUT");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("disposes a client whose factory resolves after the overall deadline", async () => {
    vi.useFakeTimers(); const f = fixture(); const client = await f.createStampClient();
    let resolveClient!: (value: typeof client) => void;
    f.createStampClient.mockImplementation(() => new Promise((resolve) => { resolveClient = resolve; }));
    const build = runVercelBuild(f); await vi.advanceTimersByTimeAsync(15_000); await build;
    refused(f, "STAMP_TIMEOUT"); resolveClient(client); await vi.advanceTimersByTimeAsync(0);
    expect(f.disconnect).toHaveBeenCalledOnce(); expect(f.connect).not.toHaveBeenCalled(); expect(f.query).not.toHaveBeenCalled();
  });
  it("does not start a query when connect resolves after its deadline", async () => {
    vi.useFakeTimers(); const f = fixture(); let resolveConnect!: () => void;
    f.connect.mockImplementation(() => new Promise<void>((resolve) => { resolveConnect = resolve; }));
    const build = runVercelBuild(f); await vi.advanceTimersByTimeAsync(15_000); await build;
    resolveConnect(); await vi.advanceTimersByTimeAsync(0); refused(f, "STAMP_TIMEOUT");
    expect(f.disconnect).toHaveBeenCalledOnce(); expect(f.query).not.toHaveBeenCalled();
  });
  it.each([false, true])("bounds stuck cleanup without suppressing refusal (stamped=%s)", async (stamped) => {
    vi.useFakeTimers(); const f = fixture(stamped ? {} : null);
    f.disconnect.mockImplementation(() => new Promise(() => {}));
    const build = runVercelBuild(f); await vi.advanceTimersByTimeAsync(16_000); await build;
    expect(f.disconnect).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
    if (stamped) refused(f, "STAMPED_DATABASE_REFUSAL");
    else expect(process.exitCode).toBe(0);
  });
  it("fails closed with a clear message when the default Prisma client cannot load", async () => {
    const f = fixture();
    f.createStampClient.mockImplementation((url) => createDefaultStampClient(url, { loadPrismaClient: vi.fn().mockRejectedValue(new Error(databaseUrl)) }));
    await runVercelBuild(f); refused(f, "STAMP_CLIENT_LOAD_FAILED");
  });
  it.each(["preview", "development"])("does not open a stamp client in %s", async (environment) => {
    vi.stubEnv("VERCEL_ENV", environment); const f = fixture({}); await runVercelBuild(f);
    expect(process.exitCode).toBe(0); expect(f.createStampClient).not.toHaveBeenCalled();
    expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
  });
  it.each([[undefined, "production"], ["0", "production"], ["1", undefined], ["1", "staging"], ["1", "Production"]])(
    "rejects unrecognized build before I/O: VERCEL=%s, VERCEL_ENV=%s", async (vercel, environment) => {
      vi.stubEnv("VERCEL", vercel); vi.stubEnv("VERCEL_ENV", environment); const f = fixture(); await runVercelBuild(f);
      expect(process.exitCode).toBe(1); expect(f.createStampClient).not.toHaveBeenCalled(); expect(f.runCommand).not.toHaveBeenCalled();
    });
});

it.each(["preview", "development"])("%s translates every Prisma subprocess and refuses ambiguous URLs before spawn", async (environment) => {
  vi.stubEnv("VERCEL_ENV", environment);
  for (const query of ["sslmode=verify-full", "sslaccept=strict", "uselibpqcompat=false"]) {
    vi.stubEnv("DATABASE_URL", `postgresql://reader@localhost:5432/stamp_test?sslmode=require&${query.replace("sslmode=verify-full", "schema=public")}`);
    const f = fixture(); f.runCommand.mockResolvedValueOnce({ code: 0, stdout: 'CREATE TABLE "tls_probe" (id INTEGER);', stderr: "" });
    await runVercelBuild(f); expect(process.exitCode).toBe(0);
    const calls = f.runCommand.mock.calls as unknown as [string, string[], string][];
    expect(calls.map(([, args]) => args.slice(0, 2))).toEqual([["migrate", "diff"], ["migrate", "deploy"], ["migrate", "diff"], ["run", "build"]]);
    for (const [, args, url] of calls.filter(([, args]) => args[0] === "migrate")) {
      expect(args[0]).toBe("migrate"); expect(new URL(url).searchParams.get("sslaccept")).toBe("strict");
      expect(new URL(url).searchParams.get("sslmode")).toBe("require");
    }
  }
  for (const query of ["sslmode=disable", "sslmode=verify-ca", "sslaccept=invalid", "sslmode=require&sslmode=disable", "user=x&user=y"]) {
    const f = fixture(); vi.stubEnv("DATABASE_URL", `postgresql://reader@database.example/app?${query}`);
    await runVercelBuild(f); expect(process.exitCode).toBe(1); expect(f.runCommand).not.toHaveBeenCalled(); expect(f.renameLedger).not.toHaveBeenCalled();
  }
});
