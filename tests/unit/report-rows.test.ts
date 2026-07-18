/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import { boundReportRows } from "@/lib/reports/rows";

describe("report row bounds", () => {
  it("caps materialized rows and reports truncation", () => {
    const rows = Array.from({ length: 4 }, (_, index) => ({
      __rowId: String(index),
      value: index,
    }));

    expect(boundReportRows(rows, 3)).toEqual({
      rows: rows.slice(0, 3),
      truncated: true,
    });
    expect(boundReportRows(rows, 4)).toEqual({
      rows,
      truncated: false,
    });
  });
});
