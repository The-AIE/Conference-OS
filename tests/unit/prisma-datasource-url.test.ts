/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolvePrismaDatasourceUrl, toPgPoolConfig } from "@/lib/db";

describe("resolvePrismaDatasourceUrl", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns undefined for missing input", () => {
    // The `raw` param defaults to process.env.DATABASE_URL, so passing
    // `undefined` explicitly still falls through to that default — this
    // test must control the env var itself, not rely on it being unset
    // in whichever environment happens to run it.
    vi.stubEnv("DATABASE_URL", "");
    expect(resolvePrismaDatasourceUrl(undefined)).toBeUndefined();
  });

  it("adds pgbouncer + connection_limit on Neon pooler hosts", () => {
    const raw =
      "postgresql://user:pass@ep-example-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require";
    const resolved = resolvePrismaDatasourceUrl(raw)!;
    const url = new URL(resolved);
    expect(url.searchParams.get("pgbouncer")).toBe("true");
    expect(url.searchParams.get("connection_limit")).toBe("1");
    expect(url.searchParams.get("sslmode")).toBe("require");
  });

  it("preserves explicit connection_limit", () => {
    const raw =
      "postgresql://user:pass@ep-example-pooler.us-east-1.aws.neon.tech/neondb?connection_limit=5";
    const resolved = resolvePrismaDatasourceUrl(raw)!;
    const url = new URL(resolved);
    expect(url.searchParams.get("connection_limit")).toBe("5");
    expect(url.searchParams.get("pgbouncer")).toBe("true");
  });

  it("does not force connection_limit on non-Neon local Postgres", () => {
    const raw = "postgresql://postgres:postgres@localhost:5432/conference";
    const resolved = resolvePrismaDatasourceUrl(raw)!;
    const url = new URL(resolved);
    expect(url.searchParams.get("connection_limit")).toBeNull();
    expect(url.searchParams.get("pgbouncer")).toBeNull();
  });
});

/**
 * Prisma 7 runs on the `pg` driver rather than its own engine, so the
 * `pgbouncer` / `connection_limit` query params the resolver adds are no
 * longer read by anything on the connection string. They have to be handed to
 * the pool as options instead — these tests pin that translation, because
 * losing it silently uncaps connections against the Neon pooler.
 */
describe("toPgPoolConfig", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns undefined for missing input", () => {
    // Same trap as resolvePrismaDatasourceUrl above: `resolved` defaults to
    // resolvePrismaDatasourceUrl(), which reads DATABASE_URL, so passing
    // `undefined` explicitly still falls through to the env. The test has to
    // clear it — otherwise this passes locally and fails anywhere a database
    // is configured, such as the Neon rehearsal job.
    vi.stubEnv("DATABASE_URL", "");
    expect(toPgPoolConfig(undefined)).toBeUndefined();
  });

  it("maps connection_limit to the pool's max and strips Prisma-only params", () => {
    const resolved = resolvePrismaDatasourceUrl(
      "postgresql://user:pass@ep-example-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require"
    )!;
    const cfg = toPgPoolConfig(resolved)!;
    expect(cfg.max).toBe(1);
    expect(cfg.connectionString).not.toContain("connection_limit");
    expect(cfg.connectionString).not.toContain("pgbouncer");
    // Params libpq actually reads must survive.
    expect(cfg.connectionString).toContain("sslmode=require");
  });

  it("carries an explicit connection_limit through to max", () => {
    const resolved = resolvePrismaDatasourceUrl(
      "postgresql://user:pass@ep-example-pooler.us-east-1.aws.neon.tech/neondb?connection_limit=5"
    )!;
    expect(toPgPoolConfig(resolved)!.max).toBe(5);
  });

  it("leaves max unset for local Postgres, so pg uses its own default", () => {
    const resolved = resolvePrismaDatasourceUrl(
      "postgresql://postgres:postgres@localhost:5432/conference"
    )!;
    const cfg = toPgPoolConfig(resolved)!;
    expect(cfg.max).toBeUndefined();
    expect(cfg.connectionString).toContain("localhost:5432");
  });

  it("always bounds the wait for a connection", () => {
    // pg-pool with no connectionTimeoutMillis pushes onto the pending queue
    // with no timer at all — a request waits forever. Prisma 6 bounded this at
    // 10s (P2024) / 5s (P1002); the pg adapter defaults to nothing.
    const resolved = resolvePrismaDatasourceUrl(
      "postgresql://user:pass@ep-example-pooler.us-east-1.aws.neon.tech/neondb"
    )!;
    expect(toPgPoolConfig(resolved)!.connectionTimeoutMillis).toBe(5_000);
    // Also present on the malformed-URL fallback path.
    expect(toPgPoolConfig("not a url")!.connectionTimeoutMillis).toBe(5_000);
  });

  describe("fails closed on an unusable connection_limit", () => {
    // Regression: every one of these previously omitted `max`, so pg fell back
    // to its default of 10 — ten times the intended per-Lambda budget against
    // the Neon pooler. The failure direction has to be a tighter cap, never a
    // looser one, because the symptom is exhaustion under load rather than any
    // error a build or test would surface.
    const base =
      "postgresql://user:pass@ep-example-pooler.us-east-1.aws.neon.tech/neondb";

    it.each([
      ["empty", "connection_limit="],
      ["zero", "connection_limit=0"],
      ["negative", "connection_limit=-1"],
      ["non-numeric", "connection_limit=nope"],
      ["whitespace", "connection_limit=%20"],
      ["exponent form", "connection_limit=1e3"],
      ["decimal", "connection_limit=2.7"],
      // URLSearchParams.get() returns only the first occurrence, so a bad
      // first value silently uncapped the pool.
      ["bad first duplicate", "connection_limit=nope&connection_limit=1"],
      ["disagreeing duplicates", "connection_limit=1&connection_limit=9"],
    ])("caps at 1 when connection_limit is %s", (_label, query) => {
      expect(toPgPoolConfig(`${base}?${query}`)!.max).toBe(1);
    });

    it("still honours agreeing duplicates", () => {
      expect(toPgPoolConfig(`${base}?connection_limit=3&connection_limit=3`)!.max).toBe(3);
    });
  });
});
