/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * list-seeded — show every row whose seedBatch is non-null (#1364).
 *
 * This is the query half of row-level seed provenance. Event.demoMode is
 * event-wide and already has purge-demo-data.ts; this lists the seeded
 * *rows* that can live inside a real event.
 *
 * Null `seedBatch` is unmarked — provenance unknown — not "real". Those
 * rows are never listed as seeded. When `--event` is set, their counts
 * are reported separately as unmarked so they are not silently kept.
 *
 * Read-only. A dry-run is the only mode — there is nothing to apply.
 * Production hosts are allowed: inspecting "what here is fake?" is
 * exactly when this tool is most useful.
 *
 * Usage:
 *   npm run list:seeded
 *   npm run list:seeded -- --event all-things-ai-2027
 *   npm run list:seeded -- --event all-things-ai-2027 --batch <id>
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import {
  argvFlagValue,
  seedBatchListWhere,
  UNMARKED_PROVENANCE,
} from "./seed-batch";

let _prisma: ReturnType<typeof createPrismaClient> | undefined;
const db = () => (_prisma ??= createPrismaClient());

/** Hostname only — never the credentials — so this is safe to print and log. */
export function describeTarget(databaseUrl: string | undefined): string {
  if (!databaseUrl) return "(DATABASE_URL not set)";
  try {
    return new URL(databaseUrl).hostname;
  } catch {
    return "(unparseable DATABASE_URL)";
  }
}

export type ListSeededArgs = {
  eventSlug?: string;
  batchId?: string;
};

export function parseListSeededArgs(argv: readonly string[]): ListSeededArgs {
  return {
    eventSlug: argvFlagValue(argv, "--event"),
    batchId: argvFlagValue(argv, "--batch"),
  };
}

export type SeededRow = {
  model: "Event" | "Session" | "SessionSpeaker" | "TicketType" | "Sponsor" | "FaqItem";
  id: string;
  seedBatch: string;
  label: string;
  eventSlug: string | null;
};

export type ListSeededDb = {
  event: {
    findUnique: (args: unknown) => Promise<{ id: string; slug: string } | null>;
    findMany: (args: unknown) => Promise<
      Array<{ id: string; slug: string; name: string; seedBatch: string | null }>
    >;
  };
  session: {
    findMany: (args: unknown) => Promise<
      Array<{
        id: string;
        title: string;
        seedBatch: string | null;
        event: { slug: string };
      }>
    >;
  };
  sessionSpeaker: {
    findMany: (args: unknown) => Promise<
      Array<{
        id: string;
        name: string;
        seedBatch: string | null;
        session: { event: { slug: string } };
      }>
    >;
  };
  ticketType: {
    findMany: (args: unknown) => Promise<
      Array<{
        id: string;
        name: string;
        seedBatch: string | null;
        event: { slug: string };
      }>
    >;
  };
  sponsor: {
    findMany: (args: unknown) => Promise<
      Array<{
        id: string;
        companyName: string;
        seedBatch: string | null;
        events: Array<{ event: { slug: string } }>;
      }>
    >;
  };
  faqItem: {
    findMany: (args: unknown) => Promise<
      Array<{
        id: string;
        question: string;
        seedBatch: string | null;
        event: { slug: string };
      }>
    >;
  };
};

function eventScope(eventId: string | undefined) {
  return eventId ? { eventId } : {};
}

/** Nested EventSponsor select: when listing one event, only that association. */
function sponsorEventsSelect(eventSlug: string | undefined) {
  const select = { event: { select: { slug: true } } } as const;
  if (!eventSlug) return { select };
  return { where: { event: { slug: eventSlug } }, select };
}

function sponsorEventSlug(
  events: Array<{ event: { slug: string } }>,
  requestedSlug: string | undefined
): string | null {
  if (requestedSlug) {
    return (
      events.find((assoc) => assoc.event.slug === requestedSlug)?.event.slug ??
      null
    );
  }
  return events[0]?.event.slug ?? null;
}

export async function collectSeededRows(
  client: ListSeededDb,
  options: { eventId?: string; eventSlug?: string; batchId?: string }
): Promise<SeededRow[]> {
  const batchWhere = seedBatchListWhere(options.batchId);
  const eventId = options.eventId;
  const slug = options.eventSlug;

  const [events, sessions, speakers, tickets, sponsors, faqs] = await Promise.all([
    client.event.findMany({
      where: {
        ...batchWhere,
        ...(slug ? { slug } : {}),
      },
      select: { id: true, slug: true, name: true, seedBatch: true },
      orderBy: { slug: "asc" },
    }),
    client.session.findMany({
      where: {
        ...batchWhere,
        ...eventScope(eventId),
      },
      select: {
        id: true,
        title: true,
        seedBatch: true,
        event: { select: { slug: true } },
      },
      orderBy: { title: "asc" },
    }),
    client.sessionSpeaker.findMany({
      where: {
        ...batchWhere,
        ...(eventId ? { session: { eventId } } : {}),
      },
      select: {
        id: true,
        name: true,
        seedBatch: true,
        session: { select: { event: { select: { slug: true } } } },
      },
      orderBy: { name: "asc" },
    }),
    client.ticketType.findMany({
      where: {
        ...batchWhere,
        ...eventScope(eventId),
      },
      select: {
        id: true,
        name: true,
        seedBatch: true,
        event: { select: { slug: true } },
      },
      orderBy: { name: "asc" },
    }),
    client.sponsor.findMany({
      where: {
        ...batchWhere,
        ...(slug ? { events: { some: { event: { slug } } } } : {}),
      },
      select: {
        id: true,
        companyName: true,
        seedBatch: true,
        events: sponsorEventsSelect(slug),
      },
      orderBy: { companyName: "asc" },
    }),
    client.faqItem.findMany({
      where: {
        ...batchWhere,
        ...eventScope(eventId),
      },
      select: {
        id: true,
        question: true,
        seedBatch: true,
        event: { select: { slug: true } },
      },
      orderBy: { displayOrder: "asc" },
    }),
  ]);

  const rows: SeededRow[] = [];
  for (const e of events) {
    if (!e.seedBatch) continue;
    rows.push({
      model: "Event",
      id: e.id,
      seedBatch: e.seedBatch,
      label: `${e.slug} (${e.name})`,
      eventSlug: e.slug,
    });
  }
  for (const s of sessions) {
    if (!s.seedBatch) continue;
    rows.push({
      model: "Session",
      id: s.id,
      seedBatch: s.seedBatch,
      label: s.title,
      eventSlug: s.event.slug,
    });
  }
  for (const s of speakers) {
    if (!s.seedBatch) continue;
    rows.push({
      model: "SessionSpeaker",
      id: s.id,
      seedBatch: s.seedBatch,
      label: s.name,
      eventSlug: s.session.event.slug,
    });
  }
  for (const t of tickets) {
    if (!t.seedBatch) continue;
    rows.push({
      model: "TicketType",
      id: t.id,
      seedBatch: t.seedBatch,
      label: t.name,
      eventSlug: t.event.slug,
    });
  }
  for (const s of sponsors) {
    if (!s.seedBatch) continue;
    rows.push({
      model: "Sponsor",
      id: s.id,
      seedBatch: s.seedBatch,
      label: s.companyName,
      eventSlug: sponsorEventSlug(s.events, slug),
    });
  }
  for (const f of faqs) {
    if (!f.seedBatch) continue;
    rows.push({
      model: "FaqItem",
      id: f.id,
      seedBatch: f.seedBatch,
      label: f.question,
      eventSlug: f.event.slug,
    });
  }
  return rows;
}

export type UnmarkedCount = {
  model: SeededRow["model"];
  count: number;
};

/**
 * Count NULL seedBatch rows in one event. Null is unmarked — provenance
 * unknown — not "real", and these rows are never listed as seeded.
 *
 * Only meaningful with an event scope: globally, every pre-column and
 * live-written row is unmarked, which is too large to list.
 */
export async function collectUnmarkedCounts(
  client: ListSeededDb,
  options: { eventId: string; eventSlug: string }
): Promise<UnmarkedCount[]> {
  const { eventId, eventSlug } = options;
  const unmarkedWhere = { seedBatch: null as null };

  const [events, sessions, speakers, tickets, sponsors, faqs] = await Promise.all([
    client.event.findMany({
      where: { ...unmarkedWhere, slug: eventSlug },
      select: { id: true, slug: true, name: true, seedBatch: true },
    }),
    client.session.findMany({
      where: { ...unmarkedWhere, eventId },
      select: {
        id: true,
        title: true,
        seedBatch: true,
        event: { select: { slug: true } },
      },
    }),
    client.sessionSpeaker.findMany({
      where: { ...unmarkedWhere, session: { eventId } },
      select: {
        id: true,
        name: true,
        seedBatch: true,
        session: { select: { event: { select: { slug: true } } } },
      },
    }),
    client.ticketType.findMany({
      where: { ...unmarkedWhere, eventId },
      select: {
        id: true,
        name: true,
        seedBatch: true,
        event: { select: { slug: true } },
      },
    }),
    client.sponsor.findMany({
      where: {
        ...unmarkedWhere,
        events: { some: { event: { slug: eventSlug } } },
      },
      select: {
        id: true,
        companyName: true,
        seedBatch: true,
        events: sponsorEventsSelect(eventSlug),
      },
    }),
    client.faqItem.findMany({
      where: { ...unmarkedWhere, eventId },
      select: {
        id: true,
        question: true,
        seedBatch: true,
        event: { select: { slug: true } },
      },
    }),
  ]);

  const countIfNull = (rows: Array<{ seedBatch: string | null }>) =>
    rows.filter((r) => r.seedBatch == null).length;

  return [
    { model: "Event", count: countIfNull(events) },
    { model: "Session", count: countIfNull(sessions) },
    { model: "SessionSpeaker", count: countIfNull(speakers) },
    { model: "TicketType", count: countIfNull(tickets) },
    { model: "Sponsor", count: countIfNull(sponsors) },
    { model: "FaqItem", count: countIfNull(faqs) },
  ];
}

export function formatUnmarkedCounts(counts: UnmarkedCount[]): string[] {
  const lines: string[] = [];
  const total = counts.reduce((sum, c) => sum + c.count, 0);
  lines.push(
    `  Unmarked — ${UNMARKED_PROVENANCE} (NULL seedBatch, ${total} row${total === 1 ? "" : "s"}):`
  );
  for (const row of counts) {
    lines.push(`    - ${row.model}: ${row.count}`);
  }
  lines.push(
    "  Unmarked rows are not treated as real and are not listed as seeded."
  );
  return lines;
}

export function formatSeededListing(rows: SeededRow[]): string[] {
  const lines: string[] = [];
  const byBatch = new Map<string, SeededRow[]>();
  for (const row of rows) {
    const list = byBatch.get(row.seedBatch) ?? [];
    list.push(row);
    byBatch.set(row.seedBatch, list);
  }
  const batches = [...byBatch.keys()].sort();
  if (batches.length === 0) {
    lines.push("  No seeded rows found.");
    return lines;
  }
  lines.push(`  Seeded batches (${batches.length}):`);
  for (const batch of batches) {
    const group = byBatch.get(batch) ?? [];
    lines.push(`    ${batch}  (${group.length} row${group.length === 1 ? "" : "s"})`);
    for (const row of group) {
      const scope = row.eventSlug ? ` @ ${row.eventSlug}` : "";
      lines.push(`      - ${row.model}  ${row.label}${scope}  [${row.id}]`);
    }
  }
  return lines;
}

async function main() {
  const args = parseListSeededArgs(process.argv.slice(2));
  const databaseUrl = process.env.DATABASE_URL;

  console.log("");
  console.log("  ConferenceOS — list seeded rows");
  console.log("  ───────────────────────────────");
  console.log(`  target database : ${describeTarget(databaseUrl)}`);
  console.log(`  event           : ${args.eventSlug ?? "(all)"}`);
  console.log(`  batch           : ${args.batchId ?? "(all non-null)"}`);
  console.log("");

  let eventId: string | undefined;
  if (args.eventSlug) {
    const event = await db().event.findUnique({
      where: { slug: args.eventSlug },
      select: { id: true, slug: true },
    });
    if (!event) {
      console.error(`  Event not found: ${args.eventSlug}\n`);
      process.exitCode = 1;
      return;
    }
    eventId = event.id;
  }

  const client = db() as unknown as ListSeededDb;
  const rows = await collectSeededRows(client, {
    eventId,
    eventSlug: args.eventSlug,
    batchId: args.batchId,
  });
  for (const line of formatSeededListing(rows)) {
    console.log(line);
  }
  console.log("");
  if (eventId && args.eventSlug) {
    const unmarked = await collectUnmarkedCounts(client, {
      eventId,
      eventSlug: args.eventSlug,
    });
    for (const line of formatUnmarkedCounts(unmarked)) {
      console.log(line);
    }
    console.log("");
  } else {
    console.log(
      `  Unmarked (NULL seedBatch) rows are ${UNMARKED_PROVENANCE}, not "real".`
    );
    console.log(
      "  Pass --event to see unmarked counts for one event. They are not listed as seeded."
    );
    console.log("");
  }
}

const invoked = process.argv[1] ?? "";
if (/list-seeded\.(ts|js|mjs|cjs)$/.test(invoked)) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await _prisma?.$disconnect();
    });
}
