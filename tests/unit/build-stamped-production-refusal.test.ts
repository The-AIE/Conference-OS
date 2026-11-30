/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runVercelBuild } from "../../scripts/build.mjs";
import { createDefaultStampClient } from "../../scripts/build-disposable-stamp.mjs";
import { connectAndApplyLedgerRenames } from "../../scripts/migration-ledger-renames.mjs";
import type * as LedgerRenames from "../../scripts/migration-ledger-renames.mjs";
vi.mock("../../scripts/migration-ledger-renames.mjs", async (importOriginal) => ({
  ...await importOriginal<typeof LedgerRenames>(),
  connectAndApplyLedgerRenames: vi.fn().mockResolvedValue([]),
}));
const databaseUrl = "postgresql://stamp_user:stamp_password@localhost:5432/stamp_test";
const originalExitCode = process.exitCode;
function fixture(rows: object[] = []) {
  const query = vi.fn().mockResolvedValue(rows[0] ?? null);
  const rawQuery = vi.fn().mockResolvedValue([]);
  const connect = vi.fn().mockResolvedValue(undefined);
  const disconnect = vi.fn().mockResolvedValue(undefined);
  const createStampClient = vi.fn().mockResolvedValue({
    disposableDatabaseStamp: { findFirst: query },
    $queryRaw: rawQuery,
    $connect: connect,
    $disconnect: disconnect,
  });
  const runCommand = vi.fn().mockResolvedValue({ code: 0, stdout: "", stderr: "" });
  const renameLedger = vi.mocked(connectAndApplyLedgerRenames).mockClear();
  return { query, rawQuery, connect, disconnect, createStampClient, runCommand, renameLedger };
}
beforeEach(() => {
  process.exitCode = 0;
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("DATABASE_URL", databaseUrl);
  vi.stubEnv("EXPECTED_DATABASE_HOST", "localhost");
  vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
  vi.stubEnv("CLERK_SECRET_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("PROTECTED_DATABASE_HOSTS", "");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  process.exitCode = originalExitCode;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
describe("production disposable-stamp build refusal", () => {
  it.each(["current target", "copied from another database", ""])(
    "exits non-zero before Next.js for a stamp with target %j",
    async (target) => {
      const f = fixture([{ target }]);
      await runVercelBuild(f);
      expect(process.exitCode).toBe(1);
      expect(f.createStampClient).toHaveBeenCalledWith(databaseUrl);
      expect(f.query).toHaveBeenCalledOnce();
      expect(f.disconnect).toHaveBeenCalledOnce();
      expect(f.runCommand).not.toHaveBeenCalled();
      expect(f.renameLedger).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining(
        "production database is stamped disposable",
      ));
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining(
        "DATABASE_URL=<target-database-url> npm run db:stamp-disposable -- --remove",
      ));
      const output = JSON.stringify(vi.mocked(console.error).mock.calls);
      expect(output).not.toContain(databaseUrl);
      expect(output).not.toContain("stamp_password");
      expect(console.warn).not.toHaveBeenCalled();
    },
  );
  it("reads the stamp table without filtering by connection target or row content", async () => {
    const f = fixture();
    await runVercelBuild(f);
    expect(f.query).toHaveBeenCalledWith({ select: { id: true } });
    expect(process.exitCode).toBe(0);
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
    expect(console.log).toHaveBeenCalledWith("[disposable-stamp] Production database has no disposable stamp.");
  });
  it("uses the Prisma model instead of the available raw-query client method", async () => {
    const f = fixture([{ id: "stamp" }]);
    await runVercelBuild(f);
    expect(process.exitCode).toBe(1);
    expect(f.rawQuery).not.toHaveBeenCalled();
    expect(f.query).toHaveBeenCalledOnce();
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(f.runCommand).not.toHaveBeenCalled();
  });
  it.each([
    { code: "42P01" },
    { code: "P2010", meta: { code: "42P01" } },
    { code: "P2021", meta: { driverAdapterError: { cause: { originalCode: "42P01" } } } },
    { code: "P2021" },
    { code: "P2010", meta: { driverAdapterError: { cause: { kind: "TableDoesNotExist" } } } },
  ])("silently continues when PostgreSQL reports a missing table: %j", async (error) => {
    const f = fixture();
    f.query.mockRejectedValue(Object.assign(new Error("relation does not exist"), error));
    await runVercelBuild(f);
    expect(process.exitCode).toBe(0);
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).not.toContain("[disposable-stamp]");
  });
  it.each([
    Object.assign(new Error(`connection failed: ${databaseUrl}`), { code: "ECONNREFUSED" }),
    Object.assign(new Error("Can't reach database server at ssl-db.example:5432"), { code: "P1001" }),
    Object.assign(new Error("permission denied"), { code: "42501" }),
    new Error("relation does not exist"),
  ])("warns and continues for other database-read failures: %s", async (error) => {
    vi.useFakeTimers();
    const f = fixture();
    f.query.mockRejectedValue(error);
    const build = runVercelBuild(f);
    await vi.runAllTimersAsync();
    await build;
    expect(process.exitCode).toBe(0);
    expect(f.disconnect).toHaveBeenCalledTimes("code" in error && error.code === "P1001" ? 4 : 1);
    expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
    expect(console.warn).toHaveBeenCalledWith(
      "[disposable-stamp] Warning: database-read failure; disposable stamp could not be read. Continuing with the schema-diff check.",
    );
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("stamp_password");
  });
  it.each([
    Object.assign(new Error("adapter failure"), { code: "P1011" }),
    Object.assign(new Error("adapter failure"), { cause: { kind: "TlsConnectionError" } }),
    Object.assign(new Error("self-signed certificate"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" }),
    Object.assign(new Error("socket failure"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" }),
    Object.assign(new Error("disconnected before secure TLS connection was established"), {
      code: "ECONNRESET",
    }),
    Object.assign(new Error("adapter failure"), {
      code: "P1001",
      meta: {
        driverAdapterError: {
          cause: { kind: "TlsError", originalMessage: "certificate rejected" },
        },
      },
    }),
  ])("fails closed without leaking a TLS stamp-read error: %s", async (error) => {
    const f = fixture();
    f.query.mockRejectedValue(error);
    await runVercelBuild(f);
    expect(process.exitCode).toBe(1);
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(f.runCommand).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("database-read failure"));
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(
      "TLS failed while reading the disposable stamp",
    ));
    const output = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(output).not.toContain(error.message);
    expect(output).not.toContain("certificate rejected");
  });
  it("fails closed as a TLS error when DATABASE_URL TLS policy is ambiguous", async () => {
    const ambiguousUrl =
      "postgresql://stamp_user:stamp_password@localhost:5432/stamp_test?host=database.example";
    vi.stubEnv("DATABASE_URL", ambiguousUrl);
    vi.stubEnv("EXPECTED_DATABASE_HOST", "database.example");
    const f = fixture();
    const loadPrismaClient = vi.fn().mockResolvedValue({ createPrismaClient: vi.fn() });
    f.createStampClient.mockImplementation((url) => createDefaultStampClient(url, {
      loadPrismaClient,
    }));
    await runVercelBuild(f);
    expect(process.exitCode).toBe(1);
    expect(f.runCommand).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("database-read failure"));
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(
      "TLS failed while reading the disposable stamp",
    ));
    const output = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(output).not.toContain(ambiguousUrl);
    expect(output).not.toContain("stamp_password");
  });
  it.each([true, false])("honors the transport TLS phase after Prisma maps a reset: %s", async (handshakeReset) => {
    const f = fixture();
    const client = await f.createStampClient();
    Object.assign(client, { $stampTlsHandshakeFailed: () => handshakeReset });
    f.query.mockRejectedValue(Object.assign(new Error("adapter failure"), {
      meta: { driverAdapterError: { cause: { kind: "ConnectionClosed" } } },
    }));
    await runVercelBuild(f);
    expect(process.exitCode).toBe(handshakeReset ? 1 : 0);
    if (handshakeReset) {
      expect(f.runCommand).not.toHaveBeenCalled();
      expect(f.renameLedger).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith(
        "[disposable-stamp] Refusing build because TLS failed while reading the disposable stamp. Verify the production database URL and certificate settings, then redeploy.",
      );
    } else {
      expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
      expect(console.warn).toHaveBeenCalledWith(
        "[disposable-stamp] Warning: database-read failure; disposable stamp could not be read. Continuing with the schema-diff check.",
      );
    }
  });
  it("retries a transient stamp read and refuses when the retry finds a stamp", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.query
      .mockRejectedValueOnce(Object.assign(new Error("cold database"), { code: "P1001" }))
      .mockResolvedValueOnce({ id: "stamp" });
    const build = runVercelBuild(f);
    await vi.runAllTimersAsync();
    await build;
    expect(f.query).toHaveBeenCalledTimes(2);
    expect(process.exitCode).toBe(1);
    expect(f.runCommand).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(
      "retrying disposable-stamp check",
    ));
  });
  it("warns and continues only after persistent transient read failures exhaust retries", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.query.mockRejectedValue(
      Object.assign(new Error("cold database"), { code: "P1001" }),
    );
    const build = runVercelBuild(f);
    await vi.runAllTimersAsync();
    await build;
    expect(f.query).toHaveBeenCalledTimes(4);
    expect(process.exitCode).toBe(0);
    expect(f.runCommand).toHaveBeenCalledWith(
      expect.any(String),
      ["run", "build"],
      databaseUrl,
    );
    expect(console.warn).toHaveBeenCalledWith(
      "[disposable-stamp] Warning: database-read failure; disposable stamp could not be read. Continuing with the schema-diff check.",
    );
  });
  it.each(["connect", "query"] as const)("bounds a never-resolving %s and continues after cleanup", async (operation) => {
    vi.useFakeTimers();
    const f = fixture();
    f[operation].mockImplementation(() => new Promise(() => {}));
    let finished = false;
    const build = runVercelBuild(f).then(() => { finished = true; });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(finished).toBe(false);
    expect(f.runCommand).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(finished).toBe(true);
    await build;
    expect(process.exitCode).toBe(0);
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("database-read failure"));
    expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("disposes a client whose factory resolves after the overall deadline", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const client = await f.createStampClient();
    let resolveClient!: (value: typeof client) => void;
    f.createStampClient.mockImplementation(() => new Promise((resolve) => { resolveClient = resolve; }));
    let finished = false;
    const build = runVercelBuild(f).then(() => { finished = true; });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(finished).toBe(true);
    await build;
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("database-read failure"));
    expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
    resolveClient(client);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(f.connect).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("does not start a query when connect resolves after its deadline", async () => {
    vi.useFakeTimers();
    const f = fixture();
    let resolveConnect!: () => void;
    f.connect.mockImplementation(() => new Promise<void>((resolve) => { resolveConnect = resolve; }));
    const build = runVercelBuild(f);
    await vi.advanceTimersByTimeAsync(15_000);
    await build;
    resolveConnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(f.query).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each([false, true])("bounds stuck cleanup without suppressing refusal (stamped=%s)", async (stamped) => {
    vi.useFakeTimers();
    const f = fixture(stamped ? [{}] : []);
    f.disconnect.mockImplementation(() => new Promise(() => {}));
    let finished = false;
    const build = runVercelBuild(f).then(() => { finished = true; });
    await vi.advanceTimersByTimeAsync(16_000);
    expect(finished).toBe(true);
    await build;
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(process.exitCode).toBe(stamped ? 1 : 0);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("database-client cleanup failure"));
    if (stamped) expect(f.runCommand).not.toHaveBeenCalled();
    else expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("warns and continues if client creation fails", async () => {
    const f = fixture();
    f.createStampClient.mockRejectedValue(new Error(databaseUrl));
    await runVercelBuild(f);
    expect(process.exitCode).toBe(0);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("database-read failure"));
    expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
  });
  it("fails closed when DATABASE_URL target defaults are ambiguous", async () => {
    const f = fixture();
    vi.stubEnv("DATABASE_URL", "postgresql://authority@localhost?user=app");
    const loadPrismaClient = vi.fn();
    f.createStampClient.mockImplementation((url) => createDefaultStampClient(url, { loadPrismaClient }));
    await runVercelBuild(f);
    expect(process.exitCode).toBe(1);
    expect(f.runCommand).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("database-read failure"));
    expect(console.error).toHaveBeenCalledWith("DATABASE_URL target is ambiguous. Use an explicit database path and consistent URL target fields without environment fallbacks. Refusing to connect.");
    expect(loadPrismaClient).not.toHaveBeenCalled();
    expect(f.renameLedger).not.toHaveBeenCalled();
  });
  it("fails closed with a clear message when the default Prisma client cannot load", async () => {
    const f = fixture();
    f.createStampClient.mockImplementation((url) => createDefaultStampClient(url, {
      loadPrismaClient: vi.fn().mockRejectedValue(new Error("tsx missing")),
    }));
    await runVercelBuild(f);
    expect(process.exitCode).toBe(1);
    expect(f.runCommand).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("database-read failure"));
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(
      "disposable-stamp client could not be loaded",
    ));
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("tsx missing");
  });
  it.each([false, true])("cleanup failure cannot suppress a stamp refusal (stamped=%s)", async (stamped) => {
    const f = fixture(stamped ? [{}] : []);
    f.disconnect.mockRejectedValue(new Error(databaseUrl));
    await runVercelBuild(f);
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(process.exitCode).toBe(stamped ? 1 : 0);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("database-client cleanup failure"));
    if (stamped) expect(f.runCommand).not.toHaveBeenCalled();
    else expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
  });
  it.each(["preview", "development"])("does not open a stamp client for %s", async (environment) => {
    vi.stubEnv("VERCEL_ENV", environment);
    const f = fixture([{}]);
    await runVercelBuild(f);
    expect(process.exitCode).toBe(0);
    expect(f.createStampClient).not.toHaveBeenCalled();
    expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
  });
  it.each([
    [undefined, "production"], ["0", "production"], ["1", undefined],
    ["1", "staging"], ["1", "Production"],
  ])("rejects an unrecognized build before I/O: VERCEL=%s, VERCEL_ENV=%s", async (vercel, environment) => {
    vi.stubEnv("VERCEL", vercel);
    vi.stubEnv("VERCEL_ENV", environment);
    const f = fixture([{}]);
    await runVercelBuild(f);
    expect(process.exitCode).toBe(1);
    expect(f.createStampClient).not.toHaveBeenCalled();
    expect(f.runCommand).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("only inside a recognized Vercel build"));
  });
  it.each([undefined, "not a URL"])("validates DATABASE_URL before opening a client: %s", async (url) => {
    vi.stubEnv("DATABASE_URL", url);
    const f = fixture();
    await runVercelBuild(f);
    expect(process.exitCode).toBe(1);
    expect(f.createStampClient).not.toHaveBeenCalled();
    expect(f.runCommand).not.toHaveBeenCalled();
  });
  it("still refuses a schema-diff failure after a stamp read failure", async () => {
    const f = fixture();
    f.query.mockRejectedValue(new Error("unreadable stamp"));
    f.runCommand.mockRejectedValue(new Error("schema diff failed"));
    await runVercelBuild(f);
    expect(process.exitCode).toBe(1);
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(f.runCommand).not.toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
    expect(console.error).toHaveBeenCalledWith("schema diff failed");
  });
});
