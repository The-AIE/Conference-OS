/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { prisma } from "@/lib/db";
import { finalize, QUERY_LIMIT } from "../runner-utils";
import { REPORT_EXPORT_LIMIT } from "../types";
import type { ReportRunner } from "../runner-types";
import type { ReportRow } from "../types";

/** Local calendar YMD parts in the event timezone. */
function localYmd(
  date: Date,
  timezone: string
): { year: number; month: number; day: number; iso: string } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "01";
  const year = Number(get("year"));
  const month = Number(get("month"));
  const day = Number(get("day"));
  const iso = `${year.toString().padStart(4, "0")}-${month
    .toString()
    .padStart(2, "0")}-${day.toString().padStart(2, "0")}`;
  return { year, month, day, iso };
}

/** Monday-start week key for a local calendar date (ISO-like week of). */
function weekStartIso(year: number, month: number, day: number): string {
  // Use UTC noon to avoid DST edge when computing weekday from YMD.
  const utc = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  const weekday = utc.getUTCDay(); // 0=Sun … 6=Sat
  const daysFromMonday = (weekday + 6) % 7;
  const monday = new Date(utc);
  monday.setUTCDate(utc.getUTCDate() - daysFromMonday);
  const y = monday.getUTCFullYear();
  const m = monday.getUTCMonth() + 1;
  const d = monday.getUTCDate();
  return `${y.toString().padStart(4, "0")}-${m
    .toString()
    .padStart(2, "0")}-${d.toString().padStart(2, "0")}`;
}

function periodKey(
  date: Date,
  timezone: string,
  granularity: "Week" | "Day"
): string {
  const { year, month, day, iso } = localYmd(date, timezone);
  if (granularity === "Day") return iso;
  return weekStartIso(year, month, day);
}

function formatPeriod(key: string, granularity: "Week" | "Day"): string {
  if (granularity === "Day") return key;
  return `Week of ${key}`;
}

/**
 * Project sellout date from average velocity (regs per period) over active
 * periods. Returns a display string or "—" when not meaningful.
 */
export function projectSelloutLabel(input: {
  capacity: number;
  cumulative: number;
  /** Average registrations per period across periods that had activity. */
  avgPerPeriod: number;
  granularity: "Week" | "Day";
  /** ISO date of the last bucket (day or Monday week-start). */
  lastPeriodKey: string;
}): string {
  const { capacity, cumulative, avgPerPeriod, granularity, lastPeriodKey } =
    input;
  if (capacity <= 0) return "—";
  if (cumulative >= capacity) return "Sold out";
  if (avgPerPeriod <= 0) return "—";
  const remaining = capacity - cumulative;
  const periodsNeeded = Math.ceil(remaining / avgPerPeriod);
  // Cap projection so wild single-period spikes don't invent century dates.
  if (periodsNeeded > 520) return "—"; // ~10 years of weeks

  const [y, m, d] = lastPeriodKey.split("-").map(Number);
  const base = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const stepDays = granularity === "Day" ? 1 : 7;
  base.setUTCDate(base.getUTCDate() + periodsNeeded * stepDays);
  const py = base.getUTCFullYear();
  const pm = (base.getUTCMonth() + 1).toString().padStart(2, "0");
  const pd = base.getUTCDate().toString().padStart(2, "0");
  return `${py}-${pm}-${pd}`;
}

const runner: ReportRunner = async ({ eventId, timezone, filters }) => {
  const granularity: "Week" | "Day" =
    filters.granularity === "Day" ? "Day" : "Week";

  const [regs, ticketAgg] = await Promise.all([
    prisma.registration.findMany({
      where: {
        eventId,
        status: { not: "CANCELLED" },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: QUERY_LIMIT,
      select: { id: true, createdAt: true },
    }),
    prisma.ticketType.aggregate({
      where: { eventId },
      _sum: { quantity: true },
    }),
  ]);

  const capacity = Math.max(0, ticketAgg._sum.quantity ?? 0);

  // Bucket counts in chronological order of period keys.
  const counts = new Map<string, number>();
  for (const reg of regs) {
    const key = periodKey(reg.createdAt, timezone, granularity);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const sortedKeys = [...counts.keys()].sort();
  let cumulative = 0;
  let activePeriodSum = 0;
  let activePeriodCount = 0;

  const rows: ReportRow[] = sortedKeys.map((key) => {
    const n = counts.get(key) ?? 0;
    cumulative += n;
    if (n > 0) {
      activePeriodSum += n;
      activePeriodCount += 1;
    }
    const remaining = Math.max(0, capacity - cumulative);
    const percent =
      capacity > 0 ? Math.round((cumulative / capacity) * 100) : 0;
    return {
      __rowId: key,
      __registrations: n,
      __cumulative: cumulative,
      __capacity: capacity,
      period: formatPeriod(key, granularity),
      registrations: n,
      cumulative,
      capacity,
      remaining,
      percentCapacity: capacity > 0 ? `${percent}%` : "—",
      projectedSellout: "—",
    };
  });

  // Attach projection on the last row only (headline forecast).
  if (rows.length > 0) {
    const last = rows[rows.length - 1];
    const avg =
      activePeriodCount > 0 ? activePeriodSum / activePeriodCount : 0;
    last.projectedSellout = projectSelloutLabel({
      capacity,
      cumulative: typeof last.__cumulative === "number" ? last.__cumulative : 0,
      avgPerPeriod: avg,
      granularity,
      lastPeriodKey: String(last.__rowId),
    });
  }

  // Empty event: still show a capacity-aware zero row so the catalog is useful.
  if (rows.length === 0) {
    rows.push({
      __rowId: "empty",
      __registrations: 0,
      __cumulative: 0,
      __capacity: capacity,
      period: "—",
      registrations: 0,
      cumulative: 0,
      capacity,
      remaining: capacity,
      percentCapacity: capacity > 0 ? "0%" : "—",
      projectedSellout: "—",
    });
  }

  return finalize(rows, regs.length > REPORT_EXPORT_LIMIT);
};

export default runner;
