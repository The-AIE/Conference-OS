/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { InstallUpdateStatus } from "../../src/lib/install-updates";

vi.mock("../../src/app/(admin)/organizer/admin/updates/actions", () => ({
  loadInstallUpdateStatus: vi.fn(),
  requestInstallUpdate: vi.fn(),
}));

vi.mock("@/lib/client-errors", () => ({
  captureClientError: vi.fn(),
}));

import UpdatesClient from "../../src/app/(admin)/organizer/admin/updates/updates-client";

function status(
  overrides: Partial<InstallUpdateStatus> &
    Pick<InstallUpdateStatus, "state">,
): InstallUpdateStatus {
  return {
    installKey: "conference-os-ata",
    installSlug: "ata",
    pinBranch: "ata/release",
    vercelProject: "conference-os-ata",
    running: {
      sha: "aaa",
      shortSha: "aaaaaaa",
      date: "2026-08-01T00:00:00Z",
      ref: "ata/release",
    },
    available: {
      sha: "bbb",
      shortSha: "bbbbbbb",
      date: "2026-08-13T00:00:00Z",
      ref: "release",
    },
    skew: { behindByCommits: 3, ageMs: 12 * 86_400_000, ageLabel: "12 days" },
    deploy: { uid: null, state: null, url: null, createdAt: null, sha: null },
    changelog: [
      {
        sha: "bbb",
        shortSha: "bbbbbbb",
        message: "newest blessed",
        date: "2026-08-13T00:00:00Z",
        author: "dev",
      },
    ],
    canPromote: overrides.state === "update_available" && !overrides.schemaChangeBlocked,
    promoteBlockedReason:
      overrides.state === "up_to_date"
        ? "This install is already on the blessed release."
        : null,
    schemaChangeBlocked: false,
    statusUnknown: false,
    failureMessage: null,
    config: { githubConfigured: true, vercelConfigured: true },
    ...overrides,
  };
}

describe("Updates client states (#1096)", () => {
  it("already up to date: no Update available copy, button says Up to date", () => {
    const markup = renderToStaticMarkup(
      createElement(UpdatesClient, {
        initialStatus: status({
          state: "up_to_date",
          canPromote: false,
          skew: { behindByCommits: 0, ageMs: 0, ageLabel: null },
          available: {
            sha: "aaa",
            shortSha: "aaaaaaa",
            date: "2026-08-01T00:00:00Z",
            ref: "release",
          },
        }),
      }),
    );
    expect(markup).toContain("Up to date");
    expect(markup).toContain('data-updates-state="up_to_date"');
    expect(markup).not.toContain("Update available");
    expect(markup).toContain('data-can-promote="false"');
  });

  it("update available: shows skew age and an enabled Update button", () => {
    const markup = renderToStaticMarkup(
      createElement(UpdatesClient, {
        initialStatus: status({ state: "update_available" }),
      }),
    );
    expect(markup).toContain("Update available");
    expect(markup).toContain("12 days");
    expect(markup).toContain("newest blessed");
    expect(markup).toContain('data-can-promote="true"');
  });

  it("building: says previous version still serving and in progress", () => {
    const markup = renderToStaticMarkup(
      createElement(UpdatesClient, {
        initialStatus: status({
          state: "building",
          canPromote: false,
          promoteBlockedReason: "An update is already in progress.",
        }),
      }),
    );
    expect(markup).toContain("Update in progress");
    expect(markup).toContain("previous version");
    expect(markup).toContain("leave this page");
  });

  it("schema-change blocked: says apply manually and does not enable Update", () => {
    const markup = renderToStaticMarkup(
      createElement(UpdatesClient, {
        initialStatus: status({
          state: "update_available",
          canPromote: false,
          schemaChangeBlocked: true,
          promoteBlockedReason:
            "This update includes a database change and must be applied manually. The one-button Update path only applies code-only releases.",
        }),
      }),
    );
    expect(markup).toContain("database change");
    expect(markup).toContain("applied manually");
    expect(markup).toContain('data-can-promote="false"');
    expect(markup).not.toContain("Update available");
  });

  it("failed: alerts that the old version is still serving", () => {
    const markup = renderToStaticMarkup(
      createElement(UpdatesClient, {
        initialStatus: status({
          state: "failed",
          canPromote: false,
          failureMessage:
            "The update did not go live (ERROR). The previous version is still serving.",
        }),
      }),
    );
    expect(markup).toContain("did not go live");
    expect(markup).toContain("still serving");
    expect(markup).toContain('role="alert"');
  });
});
