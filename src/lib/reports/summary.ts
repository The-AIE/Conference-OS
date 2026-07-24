/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { ReportRow, ReportSummaryStat } from "./types";

const usd = (cents: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(cents / 100);

const usdPrecise = (cents: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);

const count = (rows: ReportRow[], key: string, value: string) =>
  rows.filter((row) => row[key] === value).length;

const sum = (rows: ReportRow[], key: string) =>
  rows.reduce(
    (total, row) => total + (typeof row[key] === "number" ? row[key] : 0),
    0
  );

/** Summaries are calculated after filtering so their labels match the table. */
export function summarizeReportRows(
  reportKey: string,
  rows: ReportRow[]
): ReportSummaryStat[] {
  switch (reportKey) {
    case "attendees":
      return [
        { label: "Matching registrations", value: rows.length },
        {
          label: "Confirmed / checked in",
          value: rows.filter(
            (row) =>
              row.status === "CONFIRMED" || row.status === "CHECKED_IN"
          ).length,
        },
        { label: "Checked in", value: count(rows, "checkedIn", "Yes") },
        { label: "Vendors", value: count(rows, "__isVendor", "Yes") },
      ];
    case "ticket-sales":
      return [
        { label: "Ticket types", value: rows.length },
        { label: "Tickets sold", value: sum(rows, "sold") },
        {
          label: "Gross face value",
          value: usd(sum(rows, "__grossFaceValueCents")),
        },
      ];
    case "revenue-realization": {
      const detailRows = rows.filter((row) => row.stream !== "Total");
      const totalRow = rows.find((row) => row.stream === "Total");
      return [
        { label: "Inventory lines", value: detailRows.length },
        {
          label: "Potential",
          value: usd(
            typeof totalRow?.__potentialCents === "number"
              ? totalRow.__potentialCents
              : sum(detailRows, "__potentialCents")
          ),
        },
        {
          label: "Committed",
          value: usd(
            typeof totalRow?.__committedCents === "number"
              ? totalRow.__committedCents
              : sum(detailRows, "__committedCents")
          ),
        },
        {
          label: "Collected",
          value: usd(
            typeof totalRow?.__collectedCents === "number"
              ? totalRow.__collectedCents
              : sum(detailRows, "__collectedCents")
          ),
        },
      ];
    }
    case "revenue-summary": {
      const net = rows.find((row) => row.section === "Net");
      return [
        { label: "Rows", value: rows.length },
        {
          label: "Face value (gross)",
          value: usd(
            typeof net?.__faceValueCents === "number"
              ? net.__faceValueCents
              : sum(
                  rows.filter((row) => row.section === "Gross"),
                  "__faceValueCents"
                )
          ),
        },
        {
          label: "Net collected",
          value: usd(
            typeof net?.__collectedCents === "number"
              ? net.__collectedCents
              : sum(rows, "__collectedCents")
          ),
        },
        {
          label: "Forgone (lower bound)",
          value: usd(
            typeof net?.__forgoneCents === "number"
              ? net.__forgoneCents
              : sum(rows, "__forgoneCents")
          ),
        },
      ];
    }
    case "registration-velocity": {
      const last = rows[rows.length - 1];
      const capacity =
        typeof last?.__capacity === "number"
          ? last.__capacity
          : typeof last?.capacity === "number"
            ? last.capacity
            : 0;
      return [
        { label: "Periods", value: rows.length },
        {
          label: "Registrations (sum)",
          value: sum(rows, "registrations"),
        },
        {
          label: "Cumulative",
          value:
            typeof last?.__cumulative === "number"
              ? last.__cumulative
              : sum(rows, "registrations"),
        },
        { label: "Capacity", value: capacity },
        {
          label: "Projected sellout",
          value:
            typeof last?.projectedSellout === "string"
              ? last.projectedSellout
              : "—",
        },
      ];
    }
    case "marketing-attribution":
      return [
        { label: "Attribution groups", value: rows.length },
        { label: "Sold registrations", value: sum(rows, "registrations") },
        {
          label: "Recorded ticket revenue",
          value: usdPrecise(sum(rows, "__revenueCents")),
        },
      ];
    case "invoices":
      return [
        { label: "Matching invoices", value: rows.length },
        { label: "Paid", value: count(rows, "status", "PAID") },
        { label: "Outstanding", value: count(rows, "status", "OUTSTANDING") },
        { label: "Total value", value: usd(sum(rows, "__amountCents")) },
      ];
    case "sponsors":
      return [
        { label: "Matching sponsors", value: rows.length },
        {
          label: "Committed value",
          value: usd(sum(rows, "__committedValueCents")),
        },
        { label: "Paid", value: count(rows, "paid", "Yes") },
        {
          label: "Outstanding",
          value: usd(
            rows.reduce(
              (total, row) =>
                total +
                (row.paid !== "Yes" &&
                typeof row.__committedValueCents === "number"
                  ? row.__committedValueCents
                  : 0),
              0
            )
          ),
        },
      ];
    case "sponsor-commitments": {
      const totalCommitted = sum(rows, "__committedCents");
      const totalCollected = sum(rows, "__paidToDateCents");
      const collectionRate =
        totalCommitted > 0
          ? `${Math.round((totalCollected / totalCommitted) * 100)}%`
          : "—";
      return [
        { label: "Matching sponsors", value: rows.length },
        { label: "Total committed", value: usd(totalCommitted) },
        { label: "Total collected", value: usd(totalCollected) },
        { label: "Collection rate", value: collectionRate },
        { label: "Balance outstanding", value: usd(sum(rows, "__balanceCents")) },
      ];
    }
    case "sponsor-benefit-fulfillment":
      return [
        { label: "Matching benefit rows", value: rows.length },
        { label: "Delivered", value: count(rows, "delivered", "Yes") },
        { label: "Outstanding", value: count(rows, "delivered", "No") },
      ];
    case "speakers":
      return [
        {
          label: "Speakers",
          value: new Set(
            rows.map((row) => String(row.speaker).trim().toLowerCase())
          ).size,
        },
        { label: "Speaking slots", value: rows.length },
        { label: "Published", value: count(rows, "published", "Yes") },
      ];
    case "cfp-funnel":
      return [
        { label: "Matching rows", value: rows.length },
        {
          label: "Total submissions (sum)",
          value: sum(rows, "total"),
        },
        {
          label: "Reviewers not started",
          value: count(rows, "started", "No"),
        },
      ];
    case "speaker-readiness":
      return [
        { label: "Speakers", value: rows.length },
        { label: "Ready", value: count(rows, "ready", "Yes") },
        {
          label: "With gaps",
          value: rows.filter((row) => row.ready !== "Yes").length,
        },
      ];
    case "session-popularity":
      return [
        { label: "Sessions", value: rows.length },
        { label: "Total interest", value: sum(rows, "interest") },
        { label: "Over capacity", value: count(rows, "overCapacity", "Yes") },
      ];
    case "session-feedback-scorecards":
      return [
        { label: "Sessions", value: rows.length },
        { label: "Total reviews", value: sum(rows, "reviews") },
        {
          label: "Sessions with reviews",
          value: rows.filter(
            (row) => typeof row.reviews === "number" && row.reviews > 0
          ).length,
        },
      ];
    case "scholarships":
      return [
        { label: "Matching applications", value: rows.length },
        { label: "Approved", value: count(rows, "status", "APPROVED") },
        { label: "Pending", value: count(rows, "status", "PENDING") },
      ];
    case "volunteers":
      return [
        { label: "Matching volunteers / staff", value: rows.length },
        { label: "Checked in", value: count(rows, "checkedIn", "Yes") },
      ];
    case "vendors":
      return [
        { label: "Matching vendor registrations", value: rows.length },
        {
          label: "Companies",
          value: new Set(
            rows
              .map((row) => String(row.company).trim().toLowerCase())
              .filter(Boolean)
          ).size,
        },
        { label: "Checked in", value: count(rows, "checkedIn", "Yes") },
      ];
    case "headcount": {
      const registered = sum(rows, "registered");
      const checkedIn = sum(rows, "checkedIn");
      const rate =
        registered > 0 ? Math.round((checkedIn / registered) * 100) : 0;
      return [
        { label: "Matching registered", value: registered },
        { label: "Checked in", value: checkedIn },
        { label: "Check-in rate", value: `${rate}%` },
        {
          label: "Vendors registered",
          value: rows
            .filter((row) => row.kind === "Vendor")
            .reduce(
              (total, row) =>
                total +
                (typeof row.registered === "number" ? row.registered : 0),
              0
            ),
        },
      ];
    }
    case "broadcast-performance":
      return [
        { label: "Broadcasts", value: rows.length },
        { label: "Email delivered", value: sum(rows, "emailSent") },
        { label: "SMS delivered", value: sum(rows, "smsSent") },
        { label: "Failed total", value: sum(rows, "failedTotal") },
        { label: "Opens (tracked)", value: sum(rows, "emailOpened") },
        { label: "Clicks (tracked)", value: sum(rows, "emailClicked") },
      ];
    case "opt-in-health": {
      // Prefer event_updates rows for the headline logistics read.
      const logistics = rows.filter(
        (row) =>
          typeof row.category === "string" &&
          row.category.toLowerCase().includes("event")
      );
      const focus = logistics.length > 0 ? logistics : rows;
      const smsFocus = focus.filter(
        (row) =>
          typeof row.channel === "string" &&
          row.channel.toLowerCase().includes("sms")
      );
      const smsRow = smsFocus[0];
      return [
        { label: "Channel × category cells", value: rows.length },
        {
          label: "Attendees (unique)",
          value:
            typeof rows[0]?.attendees === "number" ? rows[0].attendees : 0,
        },
        {
          label: "SMS event-updates reachable",
          value:
            typeof smsRow?.reachable === "number" ? smsRow.reachable : "—",
        },
        {
          label: "SMS event-updates opt-in rate",
          value:
            typeof smsRow?.optInRate === "string" ? smsRow.optInRate : "—",
        },
      ];
    }
    case "no-shows": {
      const registered = sum(rows, "registered");
      const noShows = sum(rows, "noShows");
      const rate =
        registered > 0 ? Math.round((noShows / registered) * 100) : 0;
      return [
        { label: "Matching registered", value: registered },
        { label: "No-shows", value: noShows },
        { label: "No-show rate", value: `${rate}%` },
      ];
    }
    case "check-in-flow":
      return [
        { label: "Time buckets", value: rows.length },
        { label: "Total check-ins", value: sum(rows, "checkIns") },
      ];
    case "special-needs-roster":
      return [
        { label: "Matching answers", value: rows.length },
        { label: "Dietary", value: count(rows, "category", "Dietary") },
        {
          label: "Accessibility",
          value: count(rows, "category", "Accessibility"),
        },
        { label: "T-shirt", value: count(rows, "category", "T-shirt") },
      ];
    default:
      return [{ label: "Matching rows", value: rows.length }];
  }
}
