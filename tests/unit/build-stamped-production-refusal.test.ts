/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runVercelBuild } from "../../scripts/build.mjs";
import { createDefaultStampClient } from "../../scripts/build-disposable-stamp-guard.mjs";
import { connectAndApplyLedgerRenames } from "../../scripts/migration-ledger-renames.mjs";
import type * as LedgerRenames from "../../scripts/migration-ledger-renames.mjs";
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
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining(code));
  expect(console.warn).not.toHaveBeenCalled();
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(databaseUrl);
}
describe("production disposable-stamp build refusal", () => {
  it.each([
    ["unstamped", null, 0], ["stamped", { id: "stamp", target: "copied target" }, 1],
  ])("successful read: %s", async (_name, row, exit) => {
    const f = fixture(row as object | null); await runVercelBuild(f);
    expect(process.exitCode).toBe(exit); expect(f.disconnect).toHaveBeenCalledOnce();
    expect(f.query).toHaveBeenCalledWith({ select: { id: true } }); expect(f.rawQuery).not.toHaveBeenCalled();
    if (exit) refused(f, "STAMPED_DATABASE_REFUSAL");
    else expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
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
  ])("permits missing stamp table only with a proven empty catalog: %j", async (error) => {
    for (const empty of [true, false, undefined]) {
      process.exitCode = 0;
      const f = fixture(); f.query.mockRejectedValue(error); f.rawQuery.mockResolvedValue([{ empty }]);
      await runVercelBuild(f);
      expect(f.rawQuery).toHaveBeenCalledOnce();
      // pg_class includes inaccessible tables; information_schema would hide them.
      const sql = f.rawQuery.mock.calls[0][0].join("");
      expect(sql).toContain("pg_catalog.pg_class"); expect(sql).toContain("pg_catalog.pg_namespace");
      expect(sql).toContain("'r', 'p', 'f'");
      if (empty === true) expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
      else refused(f, "STAMP_TABLE_MISSING");
    }
  });
  it("refuses a failed freshness check", async () => {
    const f = fixture(); f.query.mockRejectedValue({ code: "42P01" }); f.rawQuery.mockRejectedValue({ code: "42501" });
    await runVercelBuild(f); refused(f, "STAMP_PERMISSION_DENIED");
  });
  it.each(["connect", "query", "rawQuery", "createStampClient"] as const)("bounds never-resolving %s and refuses", async (operation) => {
    vi.useFakeTimers(); const f = fixture();
    if (operation === "rawQuery") f.query.mockRejectedValue({ code: "42P01" });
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
