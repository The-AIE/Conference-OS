/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import { resolvePrismaDatasourceUrl } from "@/lib/db";

describe("resolvePrismaDatasourceUrl", () => {
  it("returns undefined for missing input", () => {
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
