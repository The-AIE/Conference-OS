/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { disposableStampTarget } from "@/lib/disposable-database-stamp";
import { PRODUCTION_DATABASE_HOST_MARKER } from "@/lib/protected-database-hosts";
import { main as field } from "../../scripts/backfill-field-encryption";
import { main as slack } from "../../scripts/backfill-slack-webhook-encryption";
import { main as site } from "../../scripts/backfill-site-integration-settings";
import { main as dedupe } from "../../scripts/dedupe-virtual-registration-session-email";
import { main as rateLimit } from "../../scripts/verify-rate-limit-key.mjs";
import { runIngestCli } from "@/lib/ingest-external-images";

const mocks = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("@/lib/prisma-factory", () => ({ createPrismaClient: mocks.create }));
const REMOTE = "postgresql://localhost/db".replace("localhost", "ep-example-nonprod.us-east-1.aws.neon.tech");
const PROTECTED = `postgresql://${PRODUCTION_DATABASE_HOST_MARKER()}.us-east-1.aws.neon.tech/db`;
const PROCEED = "Proceeding: this database is stamped disposable (check with `npm run db:stamp-disposable -- --status`).";

const REFUSALS: Record<string, string> = {
  field: "\n🛑 Refusing backfill: DATABASE_URL is not proven disposable.\n" +
    "   Use a matching disposable stamp, or set BACKFILL_FORCE=1\n" +
    "   only after an explicit ops decision (key match verified).\n" +
    "   See docs/runbooks/pii-field-encryption-backfill.md\n",
  slack: "\n🛑 Refusing backfill: DATABASE_URL is not proven disposable.\n" +
    "   Use a matching disposable stamp, or set BACKFILL_FORCE=1\n" +
    "   only after an explicit ops decision (key match verified).\n",
  site: "\n🛑 Refusing backfill: DATABASE_URL is not proven disposable.\n" +
    "   Use a matching disposable stamp, or set BACKFILL_FORCE=1\n" +
    "   only after an explicit ops decision (key match + backup verified).\n",
  dedupe: "\n🛑 Refusing dedupe: DATABASE_URL is not proven disposable.\n" +
    "   Use a matching disposable stamp, or set DEDUP_FORCE=1\n" +
    "   only after Mark-authorized Production data mutation (#578).\n",
  ingest: "Refusing --live: DATABASE_URL is not proven disposable.\n" +
    "This is an owner-gated operational step. Re-run with --allow-protected-db\n" +
    "only after an explicit owner authorization.\n",
  "rate-limit": "Refusing to run: DATABASE_URL is not proven disposable.",
};

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", REMOTE);
  vi.stubEnv("RATE_LIMIT_VERIFY_NONPROD", "1");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("NEXT_PUBLIC_APP_ENV", "preview");
  vi.stubEnv("BACKFILL_FORCE", "");
  vi.stubEnv("DEDUP_FORCE", "");
  vi.stubEnv("SECRETS_ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit 1"); });
  mocks.create.mockReset();
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

function database(target: string | null, unreadable = false) {
  const reads: string[] = [];
  const findUnique = vi.fn(async () => {
    if (unreadable) throw new Error("missing stamp table");
    return target === null ? null : { target };
  });
  const client = new Proxy({
    disposableDatabaseStamp: { findUnique },
    $disconnect: vi.fn(async () => {}),
    $queryRaw: vi.fn(async (_query, ...values: unknown[]) => {
      reads.push("rate-limit");
      if (values.length === 0) return [{ n: 0 }];
      if (String(values[0]).includes(String.fromCharCode(0))) throw new Error("NUL");
      return [{ count: 1 }];
    }),
    $executeRaw: vi.fn(async () => 1),
    $queryRawUnsafe: vi.fn(async () => { reads.push("field"); return []; }),
  }, { get(obj, key) {
    if (key in obj) return obj[key as keyof typeof obj];
    return {
      update: async () => { throw new Error("unexpected write"); },
      findMany: async () => { reads.push(String(key)); return []; },
      findFirst: async () => { reads.push(String(key)); return { id: "existing" }; },
    };
  } });
  mocks.create.mockReturnValue(client);
  return { client, reads, findUnique };
}

const entries = [
  ["rate-limit", () => rateLimit(mocks.create)],
  ["field", () => field(["--apply"])], ["slack", slack], ["site", site], ["dedupe", dedupe],
  ["ingest", () => runIngestCli(["--live", "--json"], {
    stdout: (text) => console.log(text), stderr: (text) => console.error(text),
  })],
] as const;

describe.each(entries)("%s disposable database entry point (#294)", (name, run) => {
  it.each(["missing", "mismatched", "unreadable"])("refuses a %s stamp before work", async (kind) => {
    const db = database(kind === "missing" ? null : "different target", kind === "unreadable");
    await run().catch((error: Error) => { expect(error.message).toBe("exit 1"); });
    expect(db.reads).toEqual([]);
    expect(console.error).toHaveBeenCalledWith(REFUSALS[name]);
    expect(console.log).not.toHaveBeenCalledWith(PROCEED);
  });

  it("proceeds with a matching stamp and reports the full reason", async () => {
    const db = database(disposableStampTarget(REMOTE));
    // No assets are returned, so this never contacts the upload provider.
    vi.stubEnv("UPLOADTHING_TOKEN", "test-only");
    await run();
    expect(db.reads.length).toBeGreaterThan(0);
    expect(db.findUnique).toHaveBeenCalledTimes(1);
    if (name === "ingest") {
      expect(console.error).toHaveBeenCalledWith(PROCEED + "\n");
      expect(() => JSON.parse(String(vi.mocked(console.log).mock.calls[0][0]))).not.toThrow();
    } else {
      expect(console.log).toHaveBeenCalledWith(PROCEED);
    }
    expect(db.client.$disconnect).toHaveBeenCalledTimes(1);
  });

  it.each([PROTECTED, REMOTE + "?hostaddr=203.0.113.1", REMOTE + "?host=other.example"])(
    "refuses protected or ambiguous %s without consulting a stamp", async (url) => {
      vi.stubEnv("DATABASE_URL", url);
      const db = database(disposableStampTarget(REMOTE));
      await run().catch((error: Error) => { expect(error.message).toBe("exit 1"); });
      expect(db.reads).toEqual([]);
      expect(db.findUnique).not.toHaveBeenCalled();
      expect(mocks.create).not.toHaveBeenCalled();
    },
  );
});

describe("rate-limit verifier retains independent refusals (#294)", () => {
  it.each([
    ["RATE_LIMIT_VERIFY_NONPROD", "0"],
    ["VERCEL_ENV", "production"],
    ["NEXT_PUBLIC_APP_ENV", "production"],
  ])("refuses %s=%s even with a matching stamp", async (key, value) => {
    vi.stubEnv(key, value);
    const db = database(disposableStampTarget(REMOTE));
    expect(await rateLimit(mocks.create)).toBe(1);
    expect(db.reads).toEqual([]);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("refuses Event data after stamp acceptance unless separately acknowledged", async () => {
    vi.stubEnv("RATE_LIMIT_VERIFY_SEEDED_DB", "");
    const db = database(disposableStampTarget(REMOTE));
    db.client.$queryRaw.mockResolvedValueOnce([{ n: 1 }]);
    expect(await rateLimit(mocks.create)).toBe(1);
    expect(db.client.$executeRaw).not.toHaveBeenCalled();
    expect(db.client.$disconnect).toHaveBeenCalledOnce();
    expect(console.error).toHaveBeenCalledWith(
      "Refusing to run: target database holds 1 Event rows, so it is not a scratch database.\n" +
      "If this really is a disposable nonprod clone, re-run with RATE_LIMIT_VERIFY_SEEDED_DB=1.",
    );
  });
});
