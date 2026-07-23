/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from "vitest";
import {
  applyReportFilters,
  comparableReportFilters,
  normalizeReportRequest,
  parseReportRequest,
  subsetReportColumns,
} from "@/lib/reports/request";
import { getReportMeta } from "@/lib/reports/catalog";

describe("report request validation", () => {
  it("rejects unknown reports, parameters, duplicate values, and columns", () => {
    expect(normalizeReportRequest({ reportKey: "database-dump" })).toEqual({
      ok: false,
      error: "Unknown report",
    });
    expect(
      parseReportRequest({ report: "attendees", includeSecrets: "true" })
    ).toEqual({
      ok: false,
      error: "Report contains an unknown parameter",
    });
    expect(
      parseReportRequest({ report: ["attendees", "vendors"] })
    ).toEqual({
      ok: false,
      error: "Report parameters must be supplied once",
    });
    expect(
      normalizeReportRequest({
        reportKey: "attendees",
        columns: ["email", "stripePaymentId"],
      })
    ).toEqual({
      ok: false,
      error: "Report contains an unknown column",
    });
  });

  it("rejects forged filters and values", () => {
    expect(
      normalizeReportRequest({
        reportKey: "vendors",
        filters: { eventId: "another-event" },
      })
    ).toEqual({
      ok: false,
      error: "Report contains an unknown filter",
    });
    expect(
      normalizeReportRequest({
        reportKey: "attendees",
        filters: { status: "DELETED" },
      })
    ).toEqual({
      ok: false,
      error: "Report contains an invalid filter value",
    });
  });

  it("normalizes only catalog-owned columns and filter values", () => {
    expect(
      parseReportRequest({
        report: "attendees",
        cols: "email,firstName,email",
        status: "CONFIRMED",
        checkedIn: "Yes",
      })
    ).toEqual({
      ok: true,
      value: {
        reportKey: "attendees",
        columns: ["email", "firstName"],
        filters: { status: "CONFIRMED", checkedIn: "Yes" },
      },
    });
  });

  it("validates date filters and keeps them out of row-cell comparisons", () => {
    expect(
      normalizeReportRequest({
        reportKey: "marketing-attribution",
        filters: { from: "2026-07-01", to: "2026-07-31" },
      }),
    ).toEqual({
      ok: true,
      value: {
        reportKey: "marketing-attribution",
        filters: { from: "2026-07-01", to: "2026-07-31" },
      },
    });
    expect(
      normalizeReportRequest({
        reportKey: "marketing-attribution",
        filters: { from: "07/01/2026" },
      }),
    ).toEqual({ ok: false, error: "Report contains an invalid date filter" });
    expect(
      normalizeReportRequest({
        reportKey: "marketing-attribution",
        filters: { from: "2026-08-01", to: "2026-07-31" },
      }),
    ).toEqual({ ok: false, error: "Report date range is invalid" });

    const meta = getReportMeta("marketing-attribution")!;
    expect(meta.filters.find((filter) => filter.key === "touch")).toMatchObject({
      defaultValue: "First touch",
      omitAllOption: true,
    });
    expect(
      comparableReportFilters(meta, {
        touch: "First touch",
        from: "2026-07-01",
      }),
    ).toEqual({ touch: "First touch" });
  });

  it("accepts catalog-declared savedSegmentId shape and excludes it from row cells", () => {
    const meta = getReportMeta("attendees")!;
    expect(meta.filters.find((filter) => filter.key === "savedSegmentId")).toMatchObject({
      type: "segment",
      label: "Saved segment",
    });

    expect(
      normalizeReportRequest({
        reportKey: "attendees",
        filters: { savedSegmentId: "clxxxxxxxxxxxxxxxx" },
      })
    ).toEqual({
      ok: true,
      value: {
        reportKey: "attendees",
        filters: { savedSegmentId: "clxxxxxxxxxxxxxxxx" },
      },
    });

    expect(
      normalizeReportRequest({
        reportKey: "attendees",
        filters: { savedSegmentId: "../etc/passwd" },
      })
    ).toEqual({
      ok: false,
      error: "Report contains an invalid segment filter",
    });

    expect(
      comparableReportFilters(meta, {
        status: "CONFIRMED",
        savedSegmentId: "clxxxxxxxxxxxxxxxx",
      })
    ).toEqual({ status: "CONFIRMED" });
  });

  it("does not accept savedSegmentId on reports that omit the filter", () => {
    expect(
      normalizeReportRequest({
        reportKey: "ticket-sales",
        filters: { savedSegmentId: "clxxxxxxxxxxxxxxxx" },
      })
    ).toEqual({
      ok: false,
      error: "Report contains an unknown filter",
    });
  });
});

describe("report row projection", () => {
  const rows = [
    { __rowId: "1", status: "CONFIRMED", checkedIn: "Yes" },
    { __rowId: "2", status: "PENDING", checkedIn: "No" },
  ];

  it("applies the validated filter intersection", () => {
    expect(
      applyReportFilters(rows, { status: "CONFIRMED", checkedIn: "Yes" })
    ).toEqual([rows[0]]);
  });

  it("keeps catalog order when selecting a safe column subset", () => {
    const columns = getReportMeta("attendees")?.columns ?? [];
    expect(
      subsetReportColumns(columns, ["email", "firstName"]).map(
        (column) => column.key
      )
    ).toEqual(["firstName", "email"]);
  });
});
