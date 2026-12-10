/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { ERASURE_RECEIPT_COVERAGE, processReceipt } from "@/lib/data-subject-rights/receipts";

it("pins the complete erasure coverage statement and quotes it in the operations guide", () => {
  expect(typeof ERASURE_RECEIPT_COVERAGE).toBe("string");
  expect(createHash("sha256").update(ERASURE_RECEIPT_COVERAGE).digest("hex")).toBe("a61db23397a37719bf0e75f10967f1478976534229e21cf087252b3c3c88a5a0");
  const guide = readFileSync("docs/user/operations-admin-how-to.md", "utf8");
  const normalizedGuide = guide.replace(/\s+/g, " ");
  expect(guide).toContain(`> ${ERASURE_RECEIPT_COVERAGE}`);
  expect(normalizedGuide).toContain(
    "Rows anonymized by an earlier interrupted execution that are no longer discoverable are not listed or re-verified by the completing execution and are absent from its in-memory retained list.",
  );
  expect(normalizedGuide).toContain(
    "Rows anonymized in the completing execution's own passes remain in its retained list and are re-verified after their selectors are cleared.",
  );
});

it("includes the shared statement in every verified completion receipt", () => {
  vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
  try {
    for (const rowsUpdated of [0, 1]) {
      const receipt = processReceipt({ subjectEmail: "coverage@example.invalid", requestId: "request_coverage",
        status: "COMPLETED", pass: 1, verifiedAt: new Date(0).toISOString(), counts: { rowsUpdated } });
      expect(receipt).toHaveProperty("coverageStatement", ERASURE_RECEIPT_COVERAGE);
      expect(typeof receipt.coverageStatement).toBe("string");
    }
  } finally { vi.unstubAllEnvs(); }
});
