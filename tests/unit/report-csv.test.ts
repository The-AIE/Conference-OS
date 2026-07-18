/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  csvFilename,
  escapeCsvField,
  toCsv,
} from "@/lib/reports/csv";
import type { ReportResult } from "@/lib/reports/types";

describe("safe CSV export", () => {
  it("neutralizes spreadsheet formulas while preserving numeric cells", () => {
    expect(escapeCsvField("=HYPERLINK(\"https://evil.test\")")).toBe(
      `"'=HYPERLINK(""https://evil.test"")"`
    );
    expect(escapeCsvField(" +SUM(1,2)")).toBe(`"' +SUM(1,2)"`);
    expect(escapeCsvField("-10")).toBe("'-10");
    expect(escapeCsvField(-10)).toBe("-10");
  });

  it("emits a UTF-8 BOM and RFC-4180 rows", () => {
    const result: ReportResult = {
      key: "attendees",
      title: "Attendees",
      columns: [
        { key: "name", label: "Name" },
        { key: "organization", label: "Organization" },
      ],
      rows: [
        {
          __rowId: "registration-1",
          name: "Doe, Jane",
          organization: "A \"quoted\" org",
        },
      ],
      rowCount: 1,
      truncated: false,
      limit: 5_000,
      summary: [],
      generatedAt: "2026-07-18T00:00:00.000Z",
    };

    expect(toCsv(result)).toBe(
      '\uFEFFName,Organization\r\n"Doe, Jane","A ""quoted"" org"'
    );
  });

  it("sanitizes every filename component", () => {
    expect(csvFilename("../../Attendees", "../My Event 2027")).toBe(
      "my-event-2027-attendees.csv"
    );
    expect(csvFilename("***", "///")).toBe("event-report.csv");
  });
});
