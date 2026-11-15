/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from "vitest";
import {
  VOLUNTEER_AXE_VERSION,
  expectColorContrastClean,
  type ContrastEvidence,
} from "../e2e/helpers/volunteer-contrast";

function contrastRule(nodeCount: number): ContrastEvidence["scan"]["passes"][number] {
  return {
    id: "color-contrast",
    impact: "serious",
    description: "Elements must meet minimum color contrast ratio thresholds",
    help: "Elements must meet minimum color contrast ratio thresholds",
    nodeCount,
    targets: [["button"]],
    nodes: [],
  };
}

function evidence(input: {
  checkedNodes?: number;
  incompleteNodes?: number;
  incomplete?: ContrastEvidence["scan"]["incomplete"];
  serious?: ContrastEvidence["serious"];
} = {}): ContrastEvidence {
  const checkedNodes = input.checkedNodes ?? 2;
  return {
    label: "fixture",
    axeVersion: VOLUNTEER_AXE_VERSION,
    checkedNodes,
    incompleteNodes: input.incompleteNodes ?? 0,
    serious: input.serious ?? [],
    colors: [],
    scan: {
      violations: [],
      incomplete: input.incomplete ?? [],
      passes: [contrastRule(checkedNodes)],
    },
  };
}

describe("expectColorContrastClean", () => {
  it("fails a mixed scan that checked nodes and still has incomplete contrast", () => {
    const mixed = evidence({
      checkedNodes: 3,
      incompleteNodes: 1,
      incomplete: [contrastRule(1)],
    });
    expect(mixed.serious).toEqual([]);
    expect(mixed.checkedNodes).toBeGreaterThan(0);
    expect(() => expectColorContrastClean(mixed)).toThrow();
  });

  it("fails when the scan has incomplete nodes even if the summary count is zero", () => {
    const hidden = evidence({
      incompleteNodes: 0,
      incomplete: [contrastRule(1)],
    });
    expect(() => expectColorContrastClean(hidden)).toThrow();
  });

  it("passes a complete scan with checked nodes and no serious violations", () => {
    expect(() => expectColorContrastClean(evidence())).not.toThrow();
  });

  it("still fails a scan that checked zero nodes", () => {
    expect(() => expectColorContrastClean(evidence({ checkedNodes: 0 }))).toThrow();
  });
});
