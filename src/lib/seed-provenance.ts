/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Row-level seed provenance for organizer UI and the publish gate (#1425).
 *
 * A non-null `seedBatch` means the row was created by a seed/fixture
 * writer. Null is unmarked — provenance unknown — and is never treated
 * as seeded. This module is the single implementation of "which rows
 * count as seeded for this event"; do not copy the six-model query.
 *
 * Does not import `scripts/list-seeded.ts` (CLI entrypoint, not part of
 * the `src/` build). The list filter here is `{ seedBatch: { not: null } }`
 * — a string-equality against null cannot match SQL NULL, and unmarked
 * rows are dropped again in JS if a client leaked one.
 */

export const SEEDED_ROW_MODELS = [
  "Event",
  "Session",
  "SessionSpeaker",
  "TicketType",
  "Sponsor",
  "FaqItem",
] as const;

export type SeededRowModel = (typeof SEEDED_ROW_MODELS)[number];

export type SeededEventRow = {
  model: SeededRowModel;
  id: string;
  seedBatch: string;
  label: string;
};

/** Prisma where that selects only non-null seedBatch. Never matches NULL. */
export const SEEDED_BATCH_WHERE = { seedBatch: { not: null } } as const;

/**
 * True for any non-null seedBatch, including "". Only null/undefined are
 * unmarked. A safety gate must never treat an ambiguous stamp (empty string)
 * as "definitely not seeded" — that direction of mistake is the one that
 * matters (#1540-style: "cannot evaluate" is never "is correct"). No
 * first-party writer produces "" (`makeSeedBatch` throws on anything that
 * doesn't match the canonical `id:timestamp:entropy` shape), so this only
 * changes behavior for a stamp some other future writer got wrong.
 */
export function isSeededProvenance(
  seedBatch: string | null | undefined
): seedBatch is string {
  return typeof seedBatch === "string";
}

/** Short organizer-UI label, or null when the row is unmarked. */
export function seededBadgeLabel(
  seedBatch: string | null | undefined
): string | null {
  return isSeededProvenance(seedBatch) ? "Seeded" : null;
}

export const SEEDED_PUBLISH_BLOCKED_PREFIX =
  "Cannot publish: this event contains seeded rows.";

export const SEEDED_PUBLISH_CHECK_FAILED_PREFIX =
  "Cannot publish: failed to check for seeded rows.";

export function isSeededPublishBlockedMessage(message: string): boolean {
  return message.startsWith(SEEDED_PUBLISH_BLOCKED_PREFIX);
}

export type SeedProvenanceDb = {
  event: {
    findUnique: (args: unknown) => Promise<{
      id: string;
      name: string;
      slug: string;
      seedBatch: string | null;
    } | null>;
  };
  session: {
    findMany: (args: unknown) => Promise<
      Array<{ id: string; title: string; seedBatch: string | null }>
    >;
  };
  sessionSpeaker: {
    findMany: (args: unknown) => Promise<
      Array<{ id: string; name: string; seedBatch: string | null }>
    >;
  };
  ticketType: {
    findMany: (args: unknown) => Promise<
      Array<{ id: string; name: string; seedBatch: string | null }>
    >;
  };
  sponsor: {
    findMany: (args: unknown) => Promise<
      Array<{ id: string; companyName: string; seedBatch: string | null }>
    >;
  };
  faqItem: {
    findMany: (args: unknown) => Promise<
      Array<{ id: string; question: string; seedBatch: string | null }>
    >;
  };
};

function pushIfSeeded(
  rows: SeededEventRow[],
  model: SeededRowModel,
  row: { id: string; seedBatch: string | null },
  label: string
): void {
  if (!isSeededProvenance(row.seedBatch)) return;
  rows.push({
    model,
    id: row.id,
    seedBatch: row.seedBatch,
    label,
  });
}

/**
 * Every non-null-seedBatch row on this event: the Event itself plus
 * Session, SessionSpeaker, TicketType, Sponsor, and FaqItem.
 */
export async function findSeededRowsForEvent(
  db: SeedProvenanceDb,
  eventId: string
): Promise<SeededEventRow[]> {
  const [event, sessions, speakers, tickets, sponsors, faqs] = await Promise.all([
    db.event.findUnique({
      where: { id: eventId },
      select: { id: true, name: true, slug: true, seedBatch: true },
    }),
    db.session.findMany({
      where: { ...SEEDED_BATCH_WHERE, eventId },
      select: { id: true, title: true, seedBatch: true },
    }),
    db.sessionSpeaker.findMany({
      where: { ...SEEDED_BATCH_WHERE, session: { eventId } },
      select: { id: true, name: true, seedBatch: true },
    }),
    db.ticketType.findMany({
      where: { ...SEEDED_BATCH_WHERE, eventId },
      select: { id: true, name: true, seedBatch: true },
    }),
    db.sponsor.findMany({
      where: { ...SEEDED_BATCH_WHERE, events: { some: { eventId } } },
      select: { id: true, companyName: true, seedBatch: true },
    }),
    db.faqItem.findMany({
      where: { ...SEEDED_BATCH_WHERE, eventId },
      select: { id: true, question: true, seedBatch: true },
    }),
  ]);

  const rows: SeededEventRow[] = [];
  if (event) {
    pushIfSeeded(rows, "Event", event, `${event.slug} (${event.name})`);
  }
  for (const session of sessions) {
    pushIfSeeded(rows, "Session", session, session.title);
  }
  for (const speaker of speakers) {
    pushIfSeeded(rows, "SessionSpeaker", speaker, speaker.name);
  }
  for (const ticket of tickets) {
    pushIfSeeded(rows, "TicketType", ticket, ticket.name);
  }
  for (const sponsor of sponsors) {
    pushIfSeeded(rows, "Sponsor", sponsor, sponsor.companyName);
  }
  for (const faq of faqs) {
    pushIfSeeded(rows, "FaqItem", faq, faq.question);
  }
  return rows;
}

export function formatSeededPublishBlockMessage(rows: SeededEventRow[]): string {
  const lines = rows.map(
    (row) => `  - ${row.model} "${row.label}" [${row.id}] (${row.seedBatch})`
  );
  return [
    SEEDED_PUBLISH_BLOCKED_PREFIX,
    "Review them in the organizer UI (they are marked Seeded), or pass publishWithSeededRows to override.",
    ...lines,
  ].join("\n");
}

/**
 * Publish gate: refuse unless there are zero seeded rows, or the caller
 * passed `publishWithSeededRows: true` (strict equality — never inferred).
 * If the seeded-row query throws, refuse (fail closed). Never treat a
 * failed check as "no seeded rows".
 */
export async function assertEventMayPublish(
  db: SeedProvenanceDb,
  eventId: string,
  options?: { publishWithSeededRows?: boolean }
): Promise<SeededEventRow[]> {
  let rows: SeededEventRow[];
  try {
    rows = await findSeededRowsForEvent(db, eventId);
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : "unknown error";
    throw new Error(`${SEEDED_PUBLISH_CHECK_FAILED_PREFIX} ${detail}`);
  }
  if (rows.length > 0 && options?.publishWithSeededRows !== true) {
    throw new Error(formatSeededPublishBlockMessage(rows));
  }
  return rows;
}
