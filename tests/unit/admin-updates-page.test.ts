/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InstallUpdateStatus } from "../../src/lib/install-updates";

const mocks = vi.hoisted(() => ({
  requireAuthorized: vi.fn(),
  getInstallUpdateStatus: vi.fn(),
  UpdatesClient: vi.fn(
    (props: { initialStatus: InstallUpdateStatus }) =>
      createElement(
        "div",
        { "data-testid": "updates-client", "data-state": props.initialStatus.state },
        `state=${props.initialStatus.state} running=${props.initialStatus.running.shortSha} available=${props.initialStatus.available.shortSha} skew=${props.initialStatus.skew.ageLabel ?? ""}`,
      ),
  ),
}));

vi.mock("@/lib/authz", () => ({
  requireAuthorized: mocks.requireAuthorized,
}));

vi.mock("@/lib/install-updates", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    getInstallUpdateStatus: mocks.getInstallUpdateStatus,
  };
});

vi.mock(
  "../../src/app/(admin)/organizer/admin/updates/updates-client",
  () => ({
    default: (props: { initialStatus: InstallUpdateStatus }) =>
      mocks.UpdatesClient(props),
  }),
);

import AdminUpdatesPage from "../../src/app/(admin)/organizer/admin/updates/page";

function baseStatus(
  overrides: Partial<InstallUpdateStatus> = {},
): InstallUpdateStatus {
  return {
    state: "update_available",
    installKey: "conference-os-ata",
    installSlug: "ata",
    pinBranch: "ata/release",
    vercelProject: "conference-os-ata",
    running: {
      sha: "aaaaaaaa",
      shortSha: "aaaaaaa",
      date: "2026-08-01T00:00:00Z",
      ref: "ata/release",
    },
    available: {
      sha: "bbbbbbbb",
      shortSha: "bbbbbbb",
      date: "2026-08-13T00:00:00Z",
      ref: "release",
    },
    skew: { behindByCommits: 3, ageMs: 12 * 86_400_000, ageLabel: "12 days" },
    deploy: { uid: null, state: null, url: null, createdAt: null, sha: null },
    changelog: [],
    canPromote: true,
    promoteBlockedReason: null,
    schemaChangeBlocked: false,
    statusUnknown: false,
    failureMessage: null,
    config: { githubConfigured: true, vercelConfigured: true },
    ...overrides,
  };
}

describe("Site Admin Updates page (#1096)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuthorized.mockResolvedValue("admin-1");
    mocks.getInstallUpdateStatus.mockResolvedValue(baseStatus());
  });

  it("requires organizer:admin before reading install status", async () => {
    const markup = renderToStaticMarkup(await AdminUpdatesPage());
    expect(mocks.requireAuthorized).toHaveBeenCalledWith("organizer:admin");
    expect(mocks.requireAuthorized.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.getInstallUpdateStatus.mock.invocationCallOrder[0],
    );
    expect(markup).toContain("Updates");
    expect(markup).toContain("aaaaaaa");
    expect(markup).toContain("bbbbbbb");
    expect(markup).toContain("12 days");
    expect(markup).toContain("/organizer/admin");
  });

  it("fails closed without reading status when unauthorized", async () => {
    mocks.requireAuthorized.mockRejectedValue(new Error("Unauthorized"));
    await expect(AdminUpdatesPage()).rejects.toThrow("Unauthorized");
    expect(mocks.getInstallUpdateStatus).not.toHaveBeenCalled();
  });

  it("renders the already-up-to-date state (no false-positive available)", async () => {
    mocks.getInstallUpdateStatus.mockResolvedValue(
      baseStatus({
        state: "up_to_date",
        canPromote: false,
        promoteBlockedReason: "This install is already on the blessed release.",
        skew: { behindByCommits: 0, ageMs: 0, ageLabel: null },
        available: {
          sha: "aaaaaaaa",
          shortSha: "aaaaaaa",
          date: "2026-08-01T00:00:00Z",
          ref: "release",
        },
      }),
    );
    const markup = renderToStaticMarkup(await AdminUpdatesPage());
    expect(markup).toContain("state=up_to_date");
    expect(markup).not.toContain("state=update_available");
  });

  it("renders building so navigate-away SSR still shows in-progress", async () => {
    mocks.getInstallUpdateStatus.mockResolvedValue(
      baseStatus({
        state: "building",
        canPromote: false,
        promoteBlockedReason: "An update is already in progress.",
      }),
    );
    const markup = renderToStaticMarkup(await AdminUpdatesPage());
    expect(markup).toContain("state=building");
  });
});

describe("site admin landing surfaces Updates (#1096)", () => {
  it("links Updates under Available now", async () => {
    const source = await readFile(
      "src/app/(admin)/organizer/admin/page.tsx",
      "utf8",
    );
    expect(source).toContain('href="/organizer/admin/updates"');
    expect(source).toContain("Updates");
    expect(source).toContain("#1096");
  });
});
