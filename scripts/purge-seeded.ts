/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * purge-seeded — remove rows created by a named seed batch (#1364).
 *
 * Companion to list-seeded.ts. Event.demoMode already marks whole demo
 * events and scripts/purge-demo-data.ts already purges by it; this script
 * deletes *row-level* seed provenance inside an event, including a real
 * event that is not demoMode.
 *
 * NULL seedBatch is unmarked — provenance unknown — NOT "real". Only
 * non-null seedBatch rows are purge-eligible. Null rows are reported as
 * unmarked and are never deleted.
 *
 * Safety posture, strongest to weakest:
 *
 *   1. DRY RUN IS MANDATORY. The inventory (rows to delete, blocked
 *      events, RESTRICT-constrained rows) always runs and is always
 *      printed. Without `--apply` nothing is deleted.
 *   2. Event.deleteMany is DEFERRED. Event cascades into sessions,
 *      registrations, policies, and dozens of other children. A seeded
 *      event that later accumulated unmarked (NULL seedBatch) or real
 *      descendants would lose them silently. Matched Event rows are
 *      inventoried and reported as blocked; they are never deleted here.
 *      Event-level purge is follow-up #1454.
 *   3. Before deleting a seeded Session, descendants are inventoried.
 *      Unmarked SessionSpeaker rows, SessionSignup, or
 *      SessionAttendanceEvidence block that session (and refuse --apply
 *      for the whole batch so a dry-run finding cannot be ignored).
 *   4. TicketType rows referenced by Registration / TicketOrder, and
 *      Sponsor rows referenced by other EventSponsor joins or
 *      OffsiteEvent, are RESTRICT-constrained: reported, skipped, never
 *      deleted. This event's EventSponsor join is deleted first.
 *   5. The whole apply for a batch is one transaction. A constraint
 *      failure rolls back cleanly — no partial purge.
 *   6. Refuses every protected production host unless SEED_FORCE=1.
 *   7. Never deletes by slug, name, or date — only by `seedBatch` equal
 *      to the caller-supplied batch id. SQL NULL never equals a string,
 *      and the where-clause also asserts `seedBatch IS NOT NULL`.
 *   8. Aborts if the deletion set is empty but the caller asked to apply.
 *
 * Usage:
 *   npm run purge:seeded -- --event <slug> --batch <id>            # dry run
 *   npm run purge:seeded -- --event <slug> --batch <id> --apply    # delete
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import { isProductionDatabaseHost } from "./database-env-guard.mjs";
import {
  argvFlagValue,
  isApplyRequested,
  seedBatchEqualsWhere,
  UNMARKED_PROVENANCE,
} from "./seed-batch";
import {
  collectSeededRows,
  describeTarget,
  type ListSeededDb,
  type SeededRow,
} from "./list-seeded";

let _prisma: ReturnType<typeof createPrismaClient> | undefined;
const db = () => (_prisma ??= createPrismaClient());

/**
 * True when DATABASE_URL points at a production host (canonical protected
 * list via isProductionDatabaseHost) and SEED_FORCE is not exactly "1".
 * Pure — no side effects, so it is unit-testable.
 */
export function isForbiddenProductionHost(
  databaseUrl: string | undefined,
  seedForce: string | undefined
): boolean {
  return isProductionDatabaseHost(databaseUrl) && seedForce !== "1";
}

export type PurgeSeededArgs = {
  apply: boolean;
  eventSlug?: string;
  batchId?: string;
};

export function parsePurgeSeededArgs(argv: readonly string[]): PurgeSeededArgs {
  return {
    apply: isApplyRequested(argv),
    eventSlug: argvFlagValue(argv, "--event"),
    batchId: argvFlagValue(argv, "--batch"),
  };
}

export const PURGE_SEEDED_USAGE =
  "Usage: npx tsx scripts/purge-seeded.ts --event <slug> --batch <id> [--apply]";

export function validatePurgeSeededArgs(args: PurgeSeededArgs): string | null {
  if (!args.eventSlug || !args.batchId) return PURGE_SEEDED_USAGE;
  return null;
}

/**
 * The delete where-clause. Always keyed by the exact batch id AND
 * `seedBatch IS NOT NULL`. Never slug/name/date. Never null.
 */
export function purgeSeededWhere(batchId: string): {
  seedBatch: string;
  NOT: { seedBatch: null };
} {
  return seedBatchEqualsWhere(batchId);
}

type FindMany<T> = (args: unknown) => Promise<T[]>;
type DeleteMany = (args: unknown) => Promise<{ count: number }>;

export type PurgeSeededDb = ListSeededDb & {
  $transaction: <T>(fn: (tx: PurgeSeededDb) => Promise<T>) => Promise<T>;
  event: ListSeededDb["event"] & { deleteMany: DeleteMany };
  session: ListSeededDb["session"] & { deleteMany: DeleteMany };
  sessionSpeaker: ListSeededDb["sessionSpeaker"] & { deleteMany: DeleteMany };
  ticketType: ListSeededDb["ticketType"] & { deleteMany: DeleteMany };
  sponsor: ListSeededDb["sponsor"] & { deleteMany: DeleteMany };
  faqItem: ListSeededDb["faqItem"] & { deleteMany: DeleteMany };
  eventSponsor: {
    findMany: FindMany<{
      id: string;
      eventId: string;
      sponsorId: string;
      event: { slug: string };
    }>;
    deleteMany: DeleteMany;
  };
  registration: {
    findMany: FindMany<{ id: string; eventId?: string; ticketTypeId?: string }>;
  };
  eventPolicy: {
    findMany: FindMany<{ id: string; eventId?: string; title?: string }>;
  };
  ticketOrder: {
    findMany: FindMany<{ id: string; eventId?: string; ticketTypeId?: string }>;
  };
  sessionSignup: {
    findMany: FindMany<{ id: string; sessionId?: string; eventId?: string }>;
  };
  sessionAttendanceEvidence: {
    findMany: FindMany<{ id: string; sessionId?: string; eventId?: string }>;
  };
  offsiteEvent: {
    findMany: FindMany<{ id: string; sponsorId: string | null; title?: string }>;
  };
};

export type UnmarkedDescendant = {
  model: string;
  id: string;
  label: string;
  seedBatch: string | null;
};

export type BlockedEvent = {
  id: string;
  slug: string;
  reason: string;
  unmarkedDescendants: UnmarkedDescendant[];
};

export type BlockedSession = {
  id: string;
  title: string;
  unmarkedDescendants: UnmarkedDescendant[];
};

export type RestrictConstrainedRow = {
  model: "Sponsor" | "TicketType" | "EventSponsor";
  id: string;
  label: string;
  reason: string;
};

export type PurgeDeletedCounts = {
  Event: number;
  Session: number;
  SessionSpeaker: number;
  TicketType: number;
  Sponsor: number;
  FaqItem: number;
  EventSponsor: number;
};

export type PurgeSeededResult = {
  exitCode: number;
  applied: boolean;
  deleted: PurgeDeletedCounts;
  rows: SeededRow[];
  blockedEvents: BlockedEvent[];
  blockedSessions: BlockedSession[];
  restrictConstrained: RestrictConstrainedRow[];
  message: string;
};

const EMPTY_DELETED: PurgeDeletedCounts = {
  Event: 0,
  Session: 0,
  SessionSpeaker: 0,
  TicketType: 0,
  Sponsor: 0,
  FaqItem: 0,
  EventSponsor: 0,
};

function idsOf(rows: SeededRow[], model: SeededRow["model"]): string[] {
  return rows.filter((r) => r.model === model).map((r) => r.id);
}

function asUnmarked(
  model: string,
  id: string,
  label: string,
  seedBatch: string | null = null
): UnmarkedDescendant {
  return { model, id, label, seedBatch };
}

/**
 * Inventory descendants of a seeded event. Any seedBatch-bearing child
 * with NULL seedBatch, and any Registration / EventPolicy / TicketOrder /
 * SessionSignup / SessionAttendanceEvidence (tables with no seedBatch,
 * so they are unmarked by definition), block Event deletion.
 *
 * Event.deleteMany is deferred in this lane regardless; the inventory is
 * what the dry run must surface.
 */
export async function inventoryEventDescendants(
  client: PurgeSeededDb,
  event: { id: string; slug: string }
): Promise<UnmarkedDescendant[]> {
  const eventId = event.id;
  const [
    sessions,
    speakers,
    tickets,
    faqs,
    registrations,
    policies,
    orders,
    signups,
    evidence,
  ] = await Promise.all([
    client.session.findMany({
      where: { eventId },
      select: { id: true, title: true, seedBatch: true, event: { select: { slug: true } } },
    }),
    client.sessionSpeaker.findMany({
      where: { session: { eventId } },
      select: {
        id: true,
        name: true,
        seedBatch: true,
        session: { select: { event: { select: { slug: true } } } },
      },
    }),
    client.ticketType.findMany({
      where: { eventId },
      select: { id: true, name: true, seedBatch: true, event: { select: { slug: true } } },
    }),
    client.faqItem.findMany({
      where: { eventId },
      select: { id: true, question: true, seedBatch: true, event: { select: { slug: true } } },
    }),
    client.registration.findMany({
      where: { eventId },
      select: { id: true, eventId: true },
    }),
    client.eventPolicy.findMany({
      where: { eventId },
      select: { id: true, eventId: true, title: true },
    }),
    client.ticketOrder.findMany({
      where: { eventId },
      select: { id: true, eventId: true },
    }),
    client.sessionSignup.findMany({
      where: { eventId },
      select: { id: true, eventId: true },
    }),
    client.sessionAttendanceEvidence.findMany({
      where: { eventId },
      select: { id: true, eventId: true },
    }),
  ]);

  const unmarked: UnmarkedDescendant[] = [];
  for (const s of sessions) {
    if (s.seedBatch == null) unmarked.push(asUnmarked("Session", s.id, s.title, s.seedBatch));
  }
  for (const s of speakers) {
    if (s.seedBatch == null) unmarked.push(asUnmarked("SessionSpeaker", s.id, s.name, s.seedBatch));
  }
  for (const t of tickets) {
    if (t.seedBatch == null) unmarked.push(asUnmarked("TicketType", t.id, t.name, t.seedBatch));
  }
  for (const f of faqs) {
    if (f.seedBatch == null) unmarked.push(asUnmarked("FaqItem", f.id, f.question, f.seedBatch));
  }
  for (const r of registrations) {
    unmarked.push(asUnmarked("Registration", r.id, r.id));
  }
  for (const p of policies) {
    unmarked.push(asUnmarked("EventPolicy", p.id, p.title ?? p.id));
  }
  for (const o of orders) {
    unmarked.push(asUnmarked("TicketOrder", o.id, o.id));
  }
  for (const s of signups) {
    unmarked.push(asUnmarked("SessionSignup", s.id, s.id));
  }
  for (const e of evidence) {
    unmarked.push(asUnmarked("SessionAttendanceEvidence", e.id, e.id));
  }
  return unmarked;
}

/**
 * Inventory descendants of a seeded session that Session.deleteMany would
 * cascade. Unmarked speakers (NULL seedBatch) and real signups / attendance
 * refuse the session delete.
 */
export async function inventorySessionDescendants(
  client: PurgeSeededDb,
  session: { id: string; title: string }
): Promise<UnmarkedDescendant[]> {
  const sessionId = session.id;
  const [speakers, signups, evidence] = await Promise.all([
    client.sessionSpeaker.findMany({
      where: { sessionId },
      select: {
        id: true,
        name: true,
        seedBatch: true,
        session: { select: { event: { select: { slug: true } } } },
      },
    }),
    client.sessionSignup.findMany({
      where: { sessionId },
      select: { id: true, sessionId: true },
    }),
    client.sessionAttendanceEvidence.findMany({
      where: { sessionId },
      select: { id: true, sessionId: true },
    }),
  ]);
  const unmarked: UnmarkedDescendant[] = [];
  for (const s of speakers) {
    if (s.seedBatch == null) unmarked.push(asUnmarked("SessionSpeaker", s.id, s.name, s.seedBatch));
  }
  for (const s of signups) {
    unmarked.push(asUnmarked("SessionSignup", s.id, s.id));
  }
  for (const e of evidence) {
    unmarked.push(asUnmarked("SessionAttendanceEvidence", e.id, e.id));
  }
  return unmarked;
}

export function formatPurgeReport(result: PurgeSeededResult): string[] {
  const lines: string[] = [];
  const byModel = new Map<string, number>();
  for (const row of result.rows) {
    byModel.set(row.model, (byModel.get(row.model) ?? 0) + 1);
  }
  lines.push(`  Rows to delete by table (${result.rows.length} marked):`);
  if (result.rows.length === 0) {
    lines.push("    (none)");
  } else {
    for (const [model, n] of [...byModel.entries()].sort()) {
      const note = model === "Event" ? " (Event delete deferred — see blocked events)" : "";
      lines.push(`    - ${model}: ${n}${note}`);
    }
  }

  lines.push("");
  if (result.blockedEvents.length === 0) {
    lines.push("  Blocked events: (none)");
  } else {
    lines.push(`  Blocked events (${result.blockedEvents.length}):`);
    for (const ev of result.blockedEvents) {
      lines.push(`    - ${ev.slug} [${ev.id}]`);
      lines.push(`        ${ev.reason}`);
      if (ev.unmarkedDescendants.length === 0) {
        lines.push(`        inventoried descendants: none unmarked in scoped tables`);
      } else {
        lines.push(`        unmarked descendants (${ev.unmarkedDescendants.length}):`);
        for (const d of ev.unmarkedDescendants) {
          lines.push(
            `          - ${d.model} ${d.label} [${d.id}] — ${UNMARKED_PROVENANCE}`
          );
        }
      }
    }
  }

  lines.push("");
  if (result.blockedSessions.length === 0) {
    lines.push("  Blocked sessions: (none)");
  } else {
    lines.push(`  Blocked sessions (${result.blockedSessions.length}):`);
    for (const s of result.blockedSessions) {
      lines.push(`    - ${s.title} [${s.id}]`);
      for (const d of s.unmarkedDescendants) {
        lines.push(
          `        - ${d.model} ${d.label} [${d.id}] — ${UNMARKED_PROVENANCE}`
        );
      }
    }
  }

  lines.push("");
  if (result.restrictConstrained.length === 0) {
    lines.push("  RESTRICT-constrained rows: (none)");
  } else {
    lines.push(`  RESTRICT-constrained rows (${result.restrictConstrained.length}):`);
    for (const r of result.restrictConstrained) {
      lines.push(`    - ${r.model} ${r.label} [${r.id}]`);
      lines.push(`        ${r.reason}`);
    }
  }
  return lines;
}

async function buildSafetyPlan(
  client: PurgeSeededDb,
  rows: SeededRow[],
  eventId: string
): Promise<{
  blockedEvents: BlockedEvent[];
  blockedSessions: BlockedSession[];
  restrictConstrained: RestrictConstrainedRow[];
  eventSponsorJoinIds: string[];
  sponsorIdsSafeToDelete: string[];
  ticketIdsSafeToDelete: string[];
  sessionIdsSafeToDelete: string[];
}> {
  const eventRows = rows.filter((r) => r.model === "Event");
  const sessionRows = rows.filter((r) => r.model === "Session");
  const ticketIds = idsOf(rows, "TicketType");
  const sponsorIds = idsOf(rows, "Sponsor");

  const blockedEvents: BlockedEvent[] = [];
  for (const ev of eventRows) {
    const unmarked = await inventoryEventDescendants(client, {
      id: ev.id,
      slug: ev.eventSlug ?? ev.label,
    });
    blockedEvents.push({
      id: ev.id,
      slug: ev.eventSlug ?? ev.label,
      reason:
        "Event.deleteMany deferred: cascade would drop sessions/registrations/policies " +
        "and other children. Event-level purge is follow-up #1454. Unmarked descendants " +
        `(${UNMARKED_PROVENANCE}) listed below.`,
      unmarkedDescendants: unmarked,
    });
  }

  const blockedSessions: BlockedSession[] = [];
  const sessionIdsSafeToDelete: string[] = [];
  for (const s of sessionRows) {
    const unmarked = await inventorySessionDescendants(client, {
      id: s.id,
      title: s.label,
    });
    if (unmarked.length > 0) {
      blockedSessions.push({
        id: s.id,
        title: s.label,
        unmarkedDescendants: unmarked,
      });
    } else {
      sessionIdsSafeToDelete.push(s.id);
    }
  }

  const restrictConstrained: RestrictConstrainedRow[] = [];
  const ticketIdsSafeToDelete: string[] = [];
  if (ticketIds.length > 0) {
    const [regs, orders] = await Promise.all([
      client.registration.findMany({
        where: { ticketTypeId: { in: ticketIds } },
        select: { id: true, ticketTypeId: true },
      }),
      client.ticketOrder.findMany({
        where: { ticketTypeId: { in: ticketIds } },
        select: { id: true, ticketTypeId: true },
      }),
    ]);
    const blockedTicketIds = new Set<string>();
    for (const r of regs) {
      if (!r.ticketTypeId) continue;
      blockedTicketIds.add(r.ticketTypeId);
    }
    for (const o of orders) {
      if (!o.ticketTypeId) continue;
      blockedTicketIds.add(o.ticketTypeId);
    }
    for (const id of ticketIds) {
      if (blockedTicketIds.has(id)) {
        const row = rows.find((r) => r.model === "TicketType" && r.id === id);
        restrictConstrained.push({
          model: "TicketType",
          id,
          label: row?.label ?? id,
          reason:
            "ON DELETE RESTRICT: Registration or TicketOrder rows reference this ticket type. Skipped.",
        });
      } else {
        ticketIdsSafeToDelete.push(id);
      }
    }
  }

  const eventSponsorJoinIds: string[] = [];
  const sponsorIdsSafeToDelete: string[] = [];
  if (sponsorIds.length > 0) {
    const [joins, offsites] = await Promise.all([
      client.eventSponsor.findMany({
        where: { sponsorId: { in: sponsorIds } },
        select: {
          id: true,
          eventId: true,
          sponsorId: true,
          event: { select: { slug: true } },
        },
      }),
      client.offsiteEvent.findMany({
        where: { sponsorId: { in: sponsorIds } },
        select: { id: true, sponsorId: true, title: true },
      }),
    ]);
    const offsiteBySponsor = new Map<string, number>();
    for (const o of offsites) {
      if (!o.sponsorId) continue;
      offsiteBySponsor.set(o.sponsorId, (offsiteBySponsor.get(o.sponsorId) ?? 0) + 1);
    }
    const joinsBySponsor = new Map<string, typeof joins>();
    for (const j of joins) {
      const list = joinsBySponsor.get(j.sponsorId) ?? [];
      list.push(j);
      joinsBySponsor.set(j.sponsorId, list);
    }
    for (const id of sponsorIds) {
      const sponsorJoins = joinsBySponsor.get(id) ?? [];
      const thisEventJoins = sponsorJoins.filter((j) => j.eventId === eventId);
      const otherEventJoins = sponsorJoins.filter((j) => j.eventId !== eventId);
      for (const j of thisEventJoins) eventSponsorJoinIds.push(j.id);
      const row = rows.find((r) => r.model === "Sponsor" && r.id === id);
      const offsiteCount = offsiteBySponsor.get(id) ?? 0;
      if (otherEventJoins.length > 0 || offsiteCount > 0) {
        const otherSlugs = [...new Set(otherEventJoins.map((j) => j.event.slug))];
        restrictConstrained.push({
          model: "Sponsor",
          id,
          label: row?.label ?? id,
          reason:
            otherEventJoins.length > 0
              ? `ON DELETE RESTRICT: EventSponsor join on other events (${otherSlugs.join(", ")}). ` +
                "This event's EventSponsor join will be deleted; the global Sponsor is skipped."
              : "ON DELETE RESTRICT: OffsiteEvent references this sponsor. Global Sponsor skipped.",
        });
      } else {
        sponsorIdsSafeToDelete.push(id);
      }
    }
  }

  return {
    blockedEvents,
    blockedSessions,
    restrictConstrained,
    eventSponsorJoinIds,
    sponsorIdsSafeToDelete,
    ticketIdsSafeToDelete,
    sessionIdsSafeToDelete,
  };
}

export async function runPurgeSeeded(options: {
  apply: boolean;
  eventSlug: string;
  batchId: string;
  databaseUrl?: string;
  seedForce?: string;
  db: PurgeSeededDb;
}): Promise<PurgeSeededResult> {
  const empty = (): PurgeSeededResult => ({
    exitCode: 1,
    applied: false,
    deleted: { ...EMPTY_DELETED },
    rows: [],
    blockedEvents: [],
    blockedSessions: [],
    restrictConstrained: [],
    message: "",
  });

  if (options.apply && isForbiddenProductionHost(options.databaseUrl, options.seedForce)) {
    return {
      ...empty(),
      message:
        "REFUSED: --apply against a production host.\n" +
        "  Re-run without --apply to inspect it safely, point DATABASE_URL at a\n" +
        "  dev/staging branch, or set SEED_FORCE=1 to override (only when you\n" +
        "  genuinely intend to purge seeded rows from production).",
    };
  }

  const event = await options.db.event.findUnique({
    where: { slug: options.eventSlug },
    select: { id: true, slug: true },
  });
  if (!event) {
    return {
      ...empty(),
      message: `Event not found: ${options.eventSlug}`,
    };
  }

  const rows = await collectSeededRows(options.db, {
    eventId: event.id,
    eventSlug: event.slug,
    batchId: options.batchId,
  });

  const plan = await buildSafetyPlan(options.db, rows, event.id);

  if (rows.length === 0) {
    return {
      exitCode: options.apply ? 1 : 0,
      applied: false,
      deleted: { ...EMPTY_DELETED },
      rows,
      blockedEvents: plan.blockedEvents,
      blockedSessions: plan.blockedSessions,
      restrictConstrained: plan.restrictConstrained,
      message: options.apply
        ? "APPLY aborted: deletion set is empty. Nothing matched this event+batch."
        : "No seeded rows matched this event+batch. Nothing to purge.",
    };
  }

  const applyRefusedBecauseBlocked =
    plan.blockedEvents.some((e) => e.unmarkedDescendants.length > 0) ||
    plan.blockedSessions.length > 0;

  if (!options.apply) {
    const blockedNote = applyRefusedBecauseBlocked
      ? " APPLY would be refused: blocked events or sessions with unmarked descendants."
      : "";
    return {
      exitCode: 0,
      applied: false,
      deleted: { ...EMPTY_DELETED },
      rows,
      blockedEvents: plan.blockedEvents,
      blockedSessions: plan.blockedSessions,
      restrictConstrained: plan.restrictConstrained,
      message:
        "Dry run — nothing was deleted." +
        blockedNote +
        " Re-run with --apply to actually remove eligible rows.",
    };
  }

  if (applyRefusedBecauseBlocked) {
    return {
      exitCode: 1,
      applied: false,
      deleted: { ...EMPTY_DELETED },
      rows,
      blockedEvents: plan.blockedEvents,
      blockedSessions: plan.blockedSessions,
      restrictConstrained: plan.restrictConstrained,
      message:
        "APPLY refused: dry run shows blocked events and/or sessions with unmarked " +
        `(${UNMARKED_PROVENANCE}) descendants. Event.deleteMany is deferred. ` +
        "Nothing was deleted.",
    };
  }

  const where = purgeSeededWhere(options.batchId);
  const speakerIds = idsOf(rows, "SessionSpeaker");
  const faqIds = idsOf(rows, "FaqItem");
  const sessionIds = plan.sessionIdsSafeToDelete;
  const ticketIds = plan.ticketIdsSafeToDelete;
  const sponsorIds = plan.sponsorIdsSafeToDelete;
  const joinIds = plan.eventSponsorJoinIds;

  const deletableCount =
    speakerIds.length +
    faqIds.length +
    sessionIds.length +
    ticketIds.length +
    sponsorIds.length +
    joinIds.length;
  if (deletableCount === 0) {
    return {
      exitCode: 1,
      applied: false,
      deleted: { ...EMPTY_DELETED },
      rows,
      blockedEvents: plan.blockedEvents,
      blockedSessions: plan.blockedSessions,
      restrictConstrained: plan.restrictConstrained,
      message:
        "APPLY aborted: after safety filters (Event delete deferred, RESTRICT skips) " +
        "the deletion set is empty.",
    };
  }

  const deleted = await options.db.$transaction(async (tx) => {
    const speakers = speakerIds.length
      ? await tx.sessionSpeaker.deleteMany({
          where: { id: { in: speakerIds }, ...where },
        })
      : { count: 0 };
    const sessions = sessionIds.length
      ? await tx.session.deleteMany({
          where: { id: { in: sessionIds }, ...where },
        })
      : { count: 0 };
    const faqs = faqIds.length
      ? await tx.faqItem.deleteMany({
          where: { id: { in: faqIds }, ...where },
        })
      : { count: 0 };
    const tickets = ticketIds.length
      ? await tx.ticketType.deleteMany({
          where: { id: { in: ticketIds }, ...where },
        })
      : { count: 0 };
    const joins = joinIds.length
      ? await tx.eventSponsor.deleteMany({
          where: { id: { in: joinIds } },
        })
      : { count: 0 };
    const sponsors = sponsorIds.length
      ? await tx.sponsor.deleteMany({
          where: { id: { in: sponsorIds }, ...where },
        })
      : { count: 0 };
    return {
      Event: 0,
      Session: sessions.count,
      SessionSpeaker: speakers.count,
      TicketType: tickets.count,
      Sponsor: sponsors.count,
      FaqItem: faqs.count,
      EventSponsor: joins.count,
    };
  });

  return {
    exitCode: 0,
    applied: true,
    deleted,
    rows,
    blockedEvents: plan.blockedEvents,
    blockedSessions: plan.blockedSessions,
    restrictConstrained: plan.restrictConstrained,
    message: "Seeded rows purged (Event delete deferred).",
  };
}

async function main() {
  const args = parsePurgeSeededArgs(process.argv.slice(2));
  const databaseUrl = process.env.DATABASE_URL;

  console.log("");
  console.log("  ConferenceOS — purge seeded rows");
  console.log("  ────────────────────────────────");
  console.log(`  target database : ${describeTarget(databaseUrl)}`);
  console.log(
    `  mode            : ${args.apply ? "APPLY (will delete)" : "dry run (no changes) — mandatory inventory"}`
  );
  console.log(`  event           : ${args.eventSlug ?? "(missing --event)"}`);
  console.log(`  batch           : ${args.batchId ?? "(missing --batch)"}`);
  console.log("");

  const usage = validatePurgeSeededArgs(args);
  if (usage) {
    console.error(`  ${usage}\n`);
    process.exitCode = 1;
    return;
  }

  const result = await runPurgeSeeded({
    apply: args.apply,
    eventSlug: args.eventSlug!,
    batchId: args.batchId!,
    databaseUrl,
    seedForce: process.env.SEED_FORCE,
    db: db() as unknown as PurgeSeededDb,
  });

  for (const line of formatPurgeReport(result)) {
    console.log(line);
  }
  console.log("");

  if (result.message.startsWith("REFUSED") || result.exitCode === 1) {
    console.error(`  ${result.message}\n`);
    process.exitCode = result.exitCode;
    return;
  }

  if (result.applied) {
    console.log("  Deleted:");
    for (const [model, n] of Object.entries(result.deleted)) {
      console.log(`    - ${model}: ${n}`);
    }
    console.log("");
  }

  console.log(`  ${result.message}\n`);
  process.exitCode = result.exitCode;
}

const invoked = process.argv[1] ?? "";
if (/purge-seeded\.(ts|js|mjs|cjs)$/.test(invoked)) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await _prisma?.$disconnect();
    });
}
