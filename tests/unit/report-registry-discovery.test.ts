/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPORT_CATALOG, getReportMeta } from "@/lib/reports/catalog";
import { REPORT_RUNNERS } from "@/lib/reports/registry";

/**
 * Canonical catalog order at the time of the #253 de-hot. Changing this list
 * means a report was intentionally added/removed/reordered via its
 * definitions/*.report.ts `order` field — update the snapshot with the PR.
 */
const EXPECTED_REPORT_KEYS = [
  "attendees",
  "ticket-sales",
  "revenue-realization",
  "revenue-summary",
  "registration-velocity",
  "marketing-attribution",
  "paid-promo-roi",
  "registration-answers",
  "invoices",
  "sponsors",
  "sponsor-commitments",
  "sponsor-benefit-fulfillment",
  "cfp-funnel",
  "speakers",
  "speaker-readiness",
  "session-popularity",
  "session-feedback-scorecards",
  "scholarships",
  "volunteers",
  "headcount",
  "no-shows",
  "check-in-flow",
  "vendors",
  "special-needs-roster",
  "expenses",
  "sponsor-comps",
  "broadcast-performance",
  "opt-in-health",
  "broken-outbound-links",
] as const;

const REPO_ROOT = join(__dirname, "../..");
const GEN_SCRIPT = join(REPO_ROOT, "scripts/gen-report-registry.mjs");

describe("report registry discovery (#253)", () => {
  it("catalog keys match the pre-dehot snapshot (order preserved)", () => {
    expect(REPORT_CATALOG.map((report) => report.key)).toEqual([
      ...EXPECTED_REPORT_KEYS,
    ]);
  });

  it("every catalog key has a runner and getReportMeta resolves", () => {
    for (const key of EXPECTED_REPORT_KEYS) {
      expect(getReportMeta(key)?.key).toBe(key);
      expect(typeof REPORT_RUNNERS[key]).toBe("function");
    }
    expect(Object.keys(REPORT_RUNNERS).sort()).toEqual(
      [...EXPECTED_REPORT_KEYS].sort()
    );
  });

  it("gen:reports --check passes against the committed generated barrels", () => {
    const output = execFileSync("node", [GEN_SCRIPT, "--check"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(output).toContain("up to date");
  });

  it("adding a fixture report module is picked up by the generator", () => {
    const defDir = mkdtempSync(join(tmpdir(), "report-defs-"));
    const outDir = mkdtempSync(join(tmpdir(), "report-out-"));

    try {
      // Minimal pair: meta + runner. No real DB access — discovery only.
      writeFileSync(
        join(defDir, "fixture-alpha.report.ts"),
        `
import type { ReportRegistration } from "../definition";

const registration: ReportRegistration = {
  order: 999,
  meta: {
    key: "fixture-alpha",
    label: "Fixture Alpha",
    description: "Test-only report for discovery.",
    category: "Operations",
    columns: [{ key: "id", label: "Id" }],
    filters: [],
  },
};

export default registration;
`
      );
      writeFileSync(
        join(defDir, "fixture-alpha.runner.ts"),
        `
import type { ReportRunner } from "../runner-types";

const runner: ReportRunner = async () => ({ rows: [], truncated: false });
export default runner;
`
      );

      // Also include a second report to prove multi-file aggregation.
      writeFileSync(
        join(defDir, "fixture-beta.report.ts"),
        `
import type { ReportRegistration } from "../definition";

const registration: ReportRegistration = {
  order: 1,
  meta: {
    key: "fixture-beta",
    label: "Fixture Beta",
    description: "Lower order — should sort first.",
    category: "Operations",
    columns: [{ key: "name", label: "Name" }],
    filters: [],
  },
};

export default registration;
`
      );
      writeFileSync(
        join(defDir, "fixture-beta.runner.ts"),
        `
import type { ReportRunner } from "../runner-types";

const runner: ReportRunner = async () => ({ rows: [], truncated: false });
export default runner;
`
      );

      execFileSync("node", [GEN_SCRIPT], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        env: {
          ...process.env,
          REPORT_DEF_DIR: defDir,
          REPORT_OUT_DIR: outDir,
        },
      });

      const catalog = readFileSync(join(outDir, "catalog.ts"), "utf8");
      const runners = readFileSync(join(outDir, "runners.ts"), "utf8");

      expect(catalog).toContain("fixture-alpha.report");
      expect(catalog).toContain("fixture-beta.report");
      // order field drives sort at runtime; both registrations are listed.
      expect(catalog).toMatch(/fixture_alpha,/);
      expect(catalog).toMatch(/fixture_beta,/);

      expect(runners).toContain("fixture-alpha.runner");
      expect(runners).toContain("fixture-beta.runner");
      expect(runners).toContain("[fixture_alphaReport.meta.key]: fixture_alphaRunner");
      expect(runners).toContain("[fixture_betaReport.meta.key]: fixture_betaRunner");

      // --check agrees the just-written barrels are fresh.
      const check = execFileSync("node", [GEN_SCRIPT, "--check"], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        env: {
          ...process.env,
          REPORT_DEF_DIR: defDir,
          REPORT_OUT_DIR: outDir,
        },
      });
      expect(check).toContain("up to date");
    } finally {
      rmSync(defDir, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("gen script rejects a report without a matching runner", () => {
    const defDir = mkdtempSync(join(tmpdir(), "report-defs-orphan-"));
    const outDir = mkdtempSync(join(tmpdir(), "report-out-orphan-"));
    mkdirSync(outDir, { recursive: true });

    try {
      writeFileSync(
        join(defDir, "lonely.report.ts"),
        `
const registration = {
  order: 1,
  meta: {
    key: "lonely",
    label: "Lonely",
    description: "No runner",
    category: "Operations",
    columns: [],
    filters: [],
  },
};
export default registration;
`
      );

      expect(() =>
        execFileSync("node", [GEN_SCRIPT], {
          cwd: REPO_ROOT,
          encoding: "utf8",
          env: {
            ...process.env,
            REPORT_DEF_DIR: defDir,
            REPORT_OUT_DIR: outDir,
          },
        })
      ).toThrow(/Missing runner for report "lonely"/);
    } finally {
      rmSync(defDir, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
