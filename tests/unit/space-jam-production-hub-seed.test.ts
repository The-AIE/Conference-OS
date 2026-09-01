/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1798 — AI Space Jam Production Hub demo seed: source-contract checks
 * against scripts/seed-ai-space-jam.ts. The seed is operator-run and is
 * never executed here.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const SEED = join(ROOT, "scripts", "seed-ai-space-jam.ts");
const src = readFileSync(SEED, "utf8");

const hubStart = src.indexOf("INSERT — Production Hub");
const hubEnd = src.indexOf("INSERT — ticket types + discount codes");
const hubBlock =
  hubStart >= 0 && hubEnd > hubStart ? src.slice(hubStart, hubEnd) : "";

const extraStart = src.indexOf("const EXTRA_PRODUCTION_TASKS:");
const extraEnd = src.indexOf("];", extraStart);
const extraBlock =
  extraStart >= 0 && extraEnd > extraStart
    ? src.slice(extraStart, extraEnd + 2)
    : "";

describe("AI Space Jam Production Hub seed (#1798)", () => {
  it("seeds from the curated single-track Playbook via the seed Prisma client", () => {
    expect(src).toContain('const PRODUCTION_HUB_PLAYBOOK_ID = "playbook-single-track-200"');
    expect(src).toContain("ensureCuratedProjectTemplates");
    expect(src).toContain("ALL_CURATED_PROJECT_TEMPLATES");
    expect(src).toContain("buildAnchoredPlaybookPlan");
    expect(src).not.toContain("project-template-seed");
    expect(src).toContain("server-only");
  });

  it("wipes Production Hub rows in dependency order before recreating", () => {
    expect(src).toContain("async function clearEventProductionHub");
    expect(src).toContain("projectTaskNote.deleteMany");
    expect(src).toContain("projectTaskAttachment.deleteMany");
    expect(src).toContain("projectTask.deleteMany");
    expect(src).toContain("projectMilestone.deleteMany");
    expect(src).toContain("project.deleteMany");
    const noteIdx = src.indexOf("projectTaskNote.deleteMany");
    const projectIdx = src.indexOf("project.deleteMany");
    expect(noteIdx).toBeGreaterThan(0);
    expect(projectIdx).toBeGreaterThan(noteIdx);
    expect(hubBlock).toContain("await clearEventProductionHub(prisma, eventId)");
  });

  it("creates one ACTIVE Playbook project anchored to the event start", () => {
    expect(src).toContain('const PRODUCTION_HUB_PROJECT_NAME = "AI Space Jam 2027 Production Plan"');
    expect(hubBlock).toContain('status: "ACTIVE"');
    expect(hubBlock).toContain("templateId: templateRow.id");
    expect(hubBlock).toContain("playbookAppliedAnchorAt: appliedAnchor");
    expect(hubBlock).toContain("createdByClerkId: null");
    expect(hubBlock).toContain("assigneeClerkId: null");
  });

  it("marks at least one milestone DONE and leaves others OPEN", () => {
    expect(src).toContain('const PRODUCTION_HUB_DONE_MILESTONE = "Venue & ops"');
    expect(hubBlock).toContain('m.name === PRODUCTION_HUB_DONE_MILESTONE ? "DONE" : "OPEN"');
  });

  it("adds non-playbook follow-up tasks with a realistic status/priority spread", () => {
    expect(extraBlock.length).toBeGreaterThan(400);
    expect(extraBlock).toMatch(/status:\s*"DONE"/);
    expect(extraBlock).toMatch(/status:\s*"IN_PROGRESS"/);
    expect(extraBlock).toMatch(/status:\s*"BLOCKED"/);
    expect(extraBlock).toMatch(/status:\s*"TODO"/);
    expect(extraBlock).toMatch(/priority:\s*"HIGH"/);
    expect(extraBlock).toMatch(/priority:\s*"MEDIUM"/);
    expect(extraBlock).toMatch(/priority:\s*"LOW"/);
    expect(extraBlock).toMatch(/milestone:\s*null/);
    expect(extraBlock).toMatch(/blockedReason:/);
    expect(hubBlock).toContain("playbookGenerated: false");
    expect(hubBlock).toContain("playbookGenerated: true");
  });

  it("omits task notes and fake attachment URLs — no seed-safe Clerk author exists", () => {
    expect(hubBlock).not.toContain("projectTaskNote.create");
    expect(src).not.toContain("PRODUCTION_HUB_NOTE_AUTHOR");
    expect(hubBlock).not.toContain("authorClerkId");
    expect(hubBlock).not.toContain("projectTaskAttachment.create");
    expect(extraBlock).not.toMatch(/notes:\s*\[/);
  });

  it("does not invent Clerk user ids for assignees or authors", () => {
    expect(hubBlock).not.toMatch(/user_[A-Za-z0-9]+/);
    expect(hubBlock).not.toMatch(/assigneeClerkId:\s*"/);
    expect(hubBlock).not.toMatch(/createdByClerkId:\s*"/);
  });
});
