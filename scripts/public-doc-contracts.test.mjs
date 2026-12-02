/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const read = (path) => readFileSync(resolve(repoRoot, path), "utf8");

test("public documentation keeps historical identifiers honest and reachable", () => {
  const readme = read("docs/README.md");
  const risks = read("docs/RISKS.md");
  const milestones = read("docs/MILESTONES.md");
  const backlog = read("docs/BACKLOG.md");

  assert.match(readme, /^## Issue numbers in this tree$/m);
  assert.match(readme, /pre-publication private tracker/);
  assert.match(risks, /README\.md#issue-numbers-in-this-tree/);

  for (const definition of [
    "S-5",
    "F-4",
    "F-46",
    ...Array.from({ length: 14 }, (_, index) => `R-${index + 1}`),
  ]) {
    assert.match(backlog, new RegExp(`\\| ${definition.replace("-", "\\-")} \\|`));
  }

  for (const title of [
    "M0 — Launch foundation",
    "M1 — Luma path",
    "M2 — Core OS",
    "M3 — Later / nice-to-have",
  ]) {
    assert.match(milestones, new RegExp(title));
  }
});

test("planning, status, authorship, and case-study pages name their maintained records", () => {
  const readme = read("docs/README.md");
  const status = read("docs/STATUS.md");
  const authorship = read("AUTHORSHIP.md");
  const triage = read("docs/runbooks/backlog-triage.md");
  const marketingSpec = read("docs/marketing-site-and-profiles-spec.md");
  const platformReviews = read("docs/research/platform-reviews.md");

  assert.match(readme, /BUILDING-CONFERENCEOS-CASE-STUDY\.md/);
  assert.match(readme, /protected production hosts/);
  assert.equal((readme.match(/prisma migrate deploy/g) ?? []).length, 1);

  assert.match(status, /status-report/);
  assert.match(status, /status-refresh\.yml/);
  assert.match(status, /committed policy page/);

  assert.match(authorship, /github\.com\/The-AIE\/Conference-OS\/commits\/main/);
  assert.match(authorship, /github\.com\/The-AIE\/Conference-OS\/pulls/);
  assert.match(authorship, /does not claim that this public record proves every listed decision contemporaneously/);

  assert.doesNotMatch(triage, /append-only|Never delete backlog rows|never dropped/i);
  assert.doesNotMatch(marketingSpec, /BACKLOG\.md is the living tracker/);
  assert.doesNotMatch(platformReviews, /extracted into `\.\.\/BACKLOG\.md`/);
});
