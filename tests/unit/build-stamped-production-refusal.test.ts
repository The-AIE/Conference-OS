/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runVercelBuild } from "../../scripts/build.mjs";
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
  const disconnect = vi.fn().mockResolvedValue(undefined);
  const createStampClient = vi.fn().mockResolvedValue({
    disposableDatabaseStamp: { findFirst: query },
    $queryRaw: rawQuery,
    $disconnect: disconnect,
  });
  const runCommand = vi.fn().mockResolvedValue({ code: 0, stdout: "", stderr: "" });
  const renameLedger = vi.mocked(connectAndApplyLedgerRenames).mockClear();
  return { query, rawQuery, disconnect, createStampClient, runCommand, renameLedger };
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

  it("uses the Prisma model when a raw query would resolve an unstamped search_path", async () => {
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
    Object.assign(new Error("permission denied"), { code: "42501" }),
    new Error("relation does not exist"),
  ])("warns and continues for other database-read failures: %s", async (error) => {
    const f = fixture();
    f.query.mockRejectedValue(error);
    await runVercelBuild(f);
    expect(process.exitCode).toBe(0);
    expect(f.disconnect).toHaveBeenCalledOnce();
    expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
    expect(console.warn).toHaveBeenCalledWith(
      "[disposable-stamp] Warning: database-read failure; disposable stamp could not be read. Continuing with the schema-diff check.",
    );
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain("stamp_password");
  });

  it("warns and continues if client creation fails", async () => {
    const f = fixture();
    f.createStampClient.mockRejectedValue(new Error(databaseUrl));
    await runVercelBuild(f);
    expect(process.exitCode).toBe(0);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("database-read failure"));
    expect(f.runCommand).toHaveBeenCalledWith(expect.any(String), ["run", "build"], databaseUrl);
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
