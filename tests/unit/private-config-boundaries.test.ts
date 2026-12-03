/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from "vitest";
import { identifiers } from "../fixtures/operator-identifiers.mjs";
vi.mock("@prisma/client", () => ({ PrismaClient: class {} }));
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.resetModules(); });
it.each([undefined, "{", JSON.stringify(identifiers)].flatMap(raw => ["production", "development"].map(mode => ({ raw, mode }))))("production DB imports defer inventory validation ($mode)", async ({ raw, mode }) => {
  vi.stubEnv("NODE_ENV", mode); vi.stubEnv("VERCEL_ENV", mode);
  vi.stubEnv("DATABASE_URL", "postgresql://localhost/example");
  vi.stubEnv("CONFERENCEOS_DATABASE_IDENTIFIERS", raw);
  await expect(import("@/lib/db")).resolves.toHaveProperty("prisma");
  await expect(import("@/lib/eventbrite/guard")).resolves.toHaveProperty("isForbiddenProductionHost");
  const { isProductionDatabaseHost } = await import("@/lib/database-url");
  const guarded = () => isProductionDatabaseHost(`postgresql://${identifiers.canonicalProductionEndpoint}.neon.tech/example`);
  if (raw === JSON.stringify(identifiers)) expect(guarded()).toBe(true);
  else expect(guarded).toThrow(/CONFERENCEOS_DATABASE_IDENTIFIERS/);
});
it.each([undefined, "{", JSON.stringify({ ...identifiers, demoPreviewProject: null })])("identity ignores unrelated inventory (%s)", async (raw) => {
  vi.stubEnv("CONFERENCEOS_DATABASE_IDENTIFIERS", raw);
  const { resolveThisInstall, loadInstallMap } = await import("@/lib/install-updates/install-target");
  expect(resolveThisInstall({ CONFERENCEOS_INSTALL: "canonical" })?.slug).toBe("canonical");
  expect(loadInstallMap().installs).toBe(loadInstallMap().installs);
  const map = (await import("@/lib/operator-install-map")).default;
  expect(() => map.installs["conference-os-demo"].neon.preview.projectId).toThrow(/CONFERENCEOS_DATABASE_IDENTIFIERS/);
  if (raw?.startsWith("{\"")) expect(map.installs["conference-os-vercel"].neon.production.projectId).toBe(identifiers.canonicalProductionProject);
});
it('loopback startup still refuses conflicting drivers and hidden remote selectors', async () => {
  vi.stubEnv('CONFERENCEOS_DATABASE_IDENTIFIERS', undefined);
  const { assertDatabaseUrlSafety } = await import('@/lib/database-url');
  for (const query of ['host=127.0.0.1', 'options=endpoint%3Dep-example-prod']) {
    expect(() => assertDatabaseUrlSafety({ DATABASE_URL: `postgresql://localhost/example?${query}`, VERCEL_ENV: 'preview' })).toThrow();
  }
  vi.stubEnv('PROTECTED_DATABASE_HOSTS', ' localhost ');
  expect(() => assertDatabaseUrlSafety({ DATABASE_URL: 'postgresql://localhost/example', VERCEL_ENV: 'preview' })).toThrow();
  vi.stubEnv('CONFERENCEOS_DATABASE_IDENTIFIERS', JSON.stringify(identifiers));
  expect(() => assertDatabaseUrlSafety({ DATABASE_URL: 'postgresql://localhost/example', VERCEL_ENV: 'preview' })).toThrow(/Production/);
});
