/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolvePrismaDatasourceUrl } from "@/lib/db";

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
