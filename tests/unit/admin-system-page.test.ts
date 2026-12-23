/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuthorized: vi.fn(),
  resolveDeploymentSnapshot: vi.fn(),
}));

vi.mock("@/lib/authz", () => ({
  requireAuthorized: mocks.requireAuthorized,
}));

vi.mock("@/lib/status", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    resolveDeploymentSnapshot: mocks.resolveDeploymentSnapshot,
  };
});

import { sourceCommit } from "../fixtures/status-commit";

import AdminSystemPage from "../../src/app/(admin)/organizer/admin/system/page";

describe("Site Admin System page (#1125)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuthorized.mockResolvedValue({
      userId: "admin-1",
      role: "admin",
    });
    mocks.resolveDeploymentSnapshot.mockReturnValue({
      version: "abcdef0",
      commitSha: "abcdef0123456789deadbeef",
      environment: "production",
      gitRef: "release",
    });
  });

  it("requires organizer:admin before reading deployment identity", async () => {
    const markup = renderToStaticMarkup(await AdminSystemPage());

    expect(mocks.requireAuthorized).toHaveBeenCalledWith("organizer:admin");
    expect(mocks.requireAuthorized.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.resolveDeploymentSnapshot.mock.invocationCallOrder[0]
    );
    expect(markup).toContain("System");
    expect(markup).toContain("This deployment");
    expect(markup).toContain("abcdef0");
    expect(markup).toContain("abcdef0123456789deadbeef");
    expect(markup).toContain("production");
    expect(markup).toContain("release");
    expect(markup).toContain("/organizer/admin");
    // Explicit non-goal: no update trigger or upstream comparison language as UI affordance.
    expect(markup).not.toMatch(/update now|check for updates|commits behind/i);
  });

  it("renders self-hosted identity from the real shared model", async () => {
    const actual = await vi.importActual<typeof import("@/lib/status")>("@/lib/status");
    mocks.resolveDeploymentSnapshot.mockReturnValue(
      actual.resolveDeploymentSnapshot({ SOURCE_COMMIT: sourceCommit })
    );
    const markup = renderToStaticMarkup(await AdminSystemPage());
    expect(markup).toContain(`data-system-field="commit-sha">${sourceCommit}</span>`);
    expect(markup).toContain('data-system-field="version">1234567</span>');
    expect(markup).toContain("Short git SHA from VERCEL_GIT_COMMIT_SHA or SOURCE_COMMIT.");
    expect(markup).toContain("Version resolution uses VERCEL_GIT_COMMIT_SHA when set, otherwise SOURCE_COMMIT. Only a full 40-character hexadecimal commit is accepted; invalid or missing values fall back to the process package version. The commit is operator-supplied metadata, not proof that the running files match it. To compare against the blessed release and apply it, open");
  });

  it("fails closed without reading snapshot when unauthorized", async () => {
    mocks.requireAuthorized.mockRejectedValue(new Error("Unauthorized"));

    await expect(AdminSystemPage()).rejects.toThrow("Unauthorized");
    expect(mocks.resolveDeploymentSnapshot).not.toHaveBeenCalled();
  });

  it("shows Not available placeholders when snapshot fields are empty", async () => {
    mocks.resolveDeploymentSnapshot.mockReturnValue({
      version: null,
      commitSha: null,
      environment: "local",
      gitRef: null,
    });

    const markup = renderToStaticMarkup(await AdminSystemPage());
    expect(markup).toContain("Not available");
    expect(markup).toContain("local");
  });
});

describe("site admin landing surfaces System (#1125)", () => {
  it("links System under Available now", async () => {
    const source = await readFile(
      "src/app/(admin)/organizer/admin/page.tsx",
      "utf8"
    );
    expect(source).toContain('href="/organizer/admin/system"');
    expect(source).toContain("System");
  });
});
