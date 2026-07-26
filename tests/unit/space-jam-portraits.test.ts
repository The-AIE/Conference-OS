/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Deterministic completeness + planner tests for AI Space Jam speaker
 * portraits (#717). No database required.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  EVENT_SLUG,
  PRODUCTION_HOST_MARKER,
  SPACE_JAM_SPEAKER_CAST,
  assertNotProductionDatabase,
  checkSpeakerPortraitCompleteness,
  isDiceBearBotttsUrl,
  isForbiddenProductionHost,
  planPortraitSync,
  portraitFilePath,
  portraitPublicPath,
  portraitSlug,
  speakerPortraitUrl,
  summarizePortraitSyncPlan,
} from "../../scripts/sync-ai-space-jam-portraits";
import briefs from "../../scripts/space-jam-portrait-briefs.json";

const REPO_ROOT = path.resolve(__dirname, "../..");
const PROD_URL = `postgresql://user:pass@${PRODUCTION_HOST_MARKER}-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require`;
const DEV_URL =
  "postgresql://user:pass@ep-dev-branch-xxxxx.us-east-1.aws.neon.tech/neondb?sslmode=require";

describe("AI Space Jam speaker portrait cast (#717)", () => {
  it("lists exactly 16 speakers with stable name→slug mapping", () => {
    expect(SPACE_JAM_SPEAKER_CAST).toHaveLength(16);
    const slugs = new Set(SPACE_JAM_SPEAKER_CAST.map((s) => s.slug));
    expect(slugs.size).toBe(16);
    for (const speaker of SPACE_JAM_SPEAKER_CAST) {
      expect(portraitSlug(speaker.name)).toBe(speaker.slug);
      expect(speakerPortraitUrl(speaker.name)).toBe(
        portraitPublicPath(speaker.slug),
      );
      expect(speakerPortraitUrl(speaker.name)).toMatch(
        /^\/avatars\/space-jam\/[a-z0-9-]+\.webp$/,
      );
    }
  });

  it("every cast portrait file is committed under public/avatars/space-jam", () => {
    for (const speaker of SPACE_JAM_SPEAKER_CAST) {
      const file = portraitFilePath(speaker.slug, REPO_ROOT);
      expect(existsSync(file), `missing ${file}`).toBe(true);
    }
  });

  it("aligns with space-jam-portrait-briefs.json speaker role entries", () => {
    const briefSpeakers = briefs.cast
      .filter((c) => c.role === "speaker")
      .map((c) => ({ name: c.name, slug: c.slug }));
    expect(briefSpeakers).toHaveLength(16);

    const report = checkSpeakerPortraitCompleteness({
      seedSource: readFileSync(
        path.join(REPO_ROOT, "scripts/seed-ai-space-jam.ts"),
        "utf8",
      ),
      fileExists: (slug) => existsSync(portraitFilePath(slug, REPO_ROOT)),
      briefSpeakers,
    });

    expect(report.ok, JSON.stringify(report, null, 2)).toBe(true);
    expect(report.castCount).toBe(16);
    expect(report.missingFiles).toEqual([]);
    expect(report.slugNameMismatches).toEqual([]);
    expect(report.seedMissingSlugs).toEqual([]);
    expect(report.briefMismatches).toEqual([]);
  });

  it("does not map unknown names to local portraits", () => {
    expect(speakerPortraitUrl("Random Person")).toBeNull();
    expect(speakerPortraitUrl(null)).toBeNull();
    expect(speakerPortraitUrl("")).toBeNull();
  });
});

describe("DiceBear bottts detection", () => {
  it("detects DiceBear bottts URLs and ignores local/other assets", () => {
    expect(
      isDiceBearBotttsUrl(
        "https://api.dicebear.com/9.x/bottts/png?seed=Dr.%20Nebula%20Vex",
      ),
    ).toBe(true);
    expect(
      isDiceBearBotttsUrl(
        "https://api.dicebear.com/9.x/shapes/png?seed=Helios",
      ),
    ).toBe(false);
    expect(isDiceBearBotttsUrl("/avatars/space-jam/dr-nebula-vex.webp")).toBe(
      false,
    );
    expect(isDiceBearBotttsUrl(null)).toBe(false);
  });
});

describe("planPortraitSync", () => {
  const dice =
    "https://api.dicebear.com/9.x/bottts/png?seed=Dr.%20Nebula%20Vex";
  const local = "/avatars/space-jam/dr-nebula-vex.webp";

  it("plans Session, SessionSpeaker, and CfpSubmission updates for cast names", () => {
    const plan = planPortraitSync(
      "evt_1",
      EVENT_SLUG,
      [
        {
          id: "sess_1",
          speakerName: "Dr. Nebula Vex",
          speakerPhoto: dice,
          speakers: [
            {
              id: "ss_1",
              name: "Dr. Nebula Vex",
              imageUrl: dice,
            },
            {
              id: "ss_2",
              name: "Lyra Kest",
              imageUrl:
                "https://api.dicebear.com/9.x/bottts/png?seed=Lyra%20Kest",
            },
          ],
        },
      ],
      [
        {
          id: "cfp_1",
          firstName: "Dr. Nebula",
          lastName: "Vex",
          photoUrl: dice,
        },
      ],
    );

    const summary = summarizePortraitSyncPlan(plan);
    expect(summary.sessionUpdates).toBe(1);
    expect(summary.sessionSpeakerUpdates).toBe(2);
    expect(summary.cfpUpdates).toBe(1);
    expect(summary.total).toBe(4);
    expect(plan.updates.every((u) => u.to.startsWith("/avatars/space-jam/"))).toBe(
      true,
    );
    expect(plan.updates.find((u) => u.id === "sess_1")?.to).toBe(local);
  });

  it("is idempotent when portraits are already local", () => {
    const plan = planPortraitSync(
      "evt_1",
      EVENT_SLUG,
      [
        {
          id: "sess_1",
          speakerName: "Dr. Nebula Vex",
          speakerPhoto: local,
          speakers: [
            { id: "ss_1", name: "Dr. Nebula Vex", imageUrl: local },
          ],
        },
      ],
      [
        {
          id: "cfp_1",
          firstName: "Dr. Nebula",
          lastName: "Vex",
          photoUrl: local,
        },
      ],
    );
    expect(plan.updates).toHaveLength(0);
    expect(plan.alreadyCurrent).toBe(3);
  });

  it("leaves non-cast DiceBear rows unmatched rather than rewriting them", () => {
    const plan = planPortraitSync(
      "evt_1",
      EVENT_SLUG,
      [
        {
          id: "sess_x",
          speakerName: "Mystery Guest",
          speakerPhoto:
            "https://api.dicebear.com/9.x/bottts/png?seed=Mystery%20Guest",
          speakers: [],
        },
      ],
      [],
    );
    expect(plan.updates).toHaveLength(0);
    expect(plan.unmatchedDiceBearSessions).toHaveLength(1);
  });
});

describe("portrait sync prod-host guard", () => {
  it("refuses protected Production host without PORTRAIT_SYNC_FORCE=1", () => {
    expect(isForbiddenProductionHost(PROD_URL, undefined)).toBe(true);
    expect(isForbiddenProductionHost(PROD_URL, "1")).toBe(false);
    expect(isForbiddenProductionHost(DEV_URL, undefined)).toBe(false);
  });

  it("assertNotProductionDatabase exits(1) on prod host", () => {
    const exit = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    assertNotProductionDatabase(PROD_URL, undefined, exit);
    expect(exit).toHaveBeenCalledWith(1);
    err.mockRestore();
  });

  it("assertNotProductionDatabase does not exit on non-prod host", () => {
    const exit = vi.fn();
    assertNotProductionDatabase(DEV_URL, undefined, exit);
    expect(exit).not.toHaveBeenCalled();
  });
});
