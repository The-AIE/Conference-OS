/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/**
 * Definition of the All Things AI Executive Summit (April 21, 2027) event
 * row, kept separate from the writer script so unit tests can check it
 * without a database.
 *
 * Facts come only from the All Things AI site facts (allthingsai.org
 * shared/site-facts.json, conference2027.summit): the summit is April 21,
 * 2027 in Raleigh, the day after All Things AI 2027, a separate event with
 * screened participation. Venue and agenda are not published, so the venue
 * row says so and no sessions, tracks, or ticket types are created.
 */

export const SUMMIT_EVENT_SLUG = "all-things-ai-executive-summit-2027";

/** Placeholder venue: Raleigh is published, the building is not. */
export const SUMMIT_VENUE = Object.freeze({
  name: "Venue to be announced",
  address: "",
  city: "Raleigh",
  state: "NC",
  country: "US",
});

/**
 * Event fields. Screened participation, so nothing is purchasable: status
 * PUBLISHED (announced and listed as upcoming) with ticket sales closed, no
 * ticket types, CFP and scholarships closed. Interest is collected through
 * the event's save-the-date signup (/events/<slug>/save-the-date), which
 * stores emails on Event.earlyAccessEmails for the organizers to screen.
 *
 * Only the calendar day is published; the 12:00Z–22:00Z instants (8am–6pm
 * in Raleigh) follow the convention of the 2027 conference row. They fall on
 * April 21 both as the UTC day the site renders (hero, directory card,
 * save-the-date, .ics) and in America/New_York, so no reading can disagree.
 */
export const SUMMIT_EVENT = Object.freeze({
  name: "All Things AI Executive Summit",
  slug: SUMMIT_EVENT_SLUG,
  description:
    "An AI business summit for executives, the day after All Things AI 2027. A separate event with screened participation.",
  startDate: new Date("2027-04-21T12:00:00.000Z"),
  endDate: new Date("2027-04-21T22:00:00.000Z"),
  timezone: "America/New_York",
  status: "PUBLISHED",
  eventType: "CONFERENCE",
  eventFormat: "IN_PERSON",
  visibility: "PUBLIC",
  websiteUrl: "https://allthingsai.org/executive-summit",
  xHandle: "@AllThingsAI_",
  linkedinUrl: "https://linkedin.com/company/allthingsai",
  // Screened participation: never open a native sale (owner money gate).
  ticketSaleOpen: false,
  externalTicketUrl: null,
  cfpOpen: false,
  scholarshipOpen: false,
  sessionSignupsEnabled: false,
  // No published agenda to ground the chat assistant in — keep it off.
  agentEnabled: false,
});

/**
 * Which event fields differ between the target row and the definition.
 * Returns [{ field, from, to }]. Dates compare by instant.
 */
export function diffSummitEvent(existing, desired = SUMMIT_EVENT) {
  const changes = [];
  for (const [field, to] of Object.entries(desired)) {
    const from = existing ? existing[field] : undefined;
    const same =
      to instanceof Date && from instanceof Date
        ? to.getTime() === from.getTime()
        : from === to;
    if (!same) changes.push({ field, from: from ?? null, to });
  }
  return changes;
}

function show(value) {
  if (value instanceof Date) return value.toISOString();
  return JSON.stringify(value);
}

/**
 * Create (or, with apply+sync, re-sync) the summit event on `prisma`.
 * Looks the event up BEFORE any write: an existing event is never touched —
 * not even the placeholder venue — unless `apply && sync`. Returns what it did:
 * "created" | "would-create" | "unchanged" | "diff-only" | "synced".
 *
 * @param {any} prisma PrismaClient (or a test double with event/venue delegates)
 * @param {{ apply: boolean, sync?: boolean, targetLabel?: string, log?: (line: string) => void }} opts
 * @returns {Promise<"created" | "would-create" | "unchanged" | "diff-only" | "synced">}
 */
export async function syncSummitEvent(prisma, opts) {
  const { apply, sync = false, targetLabel = "target", log = () => {} } = opts;
  const dryRun = !apply;
  log(
    `📋 ${SUMMIT_EVENT.name} (${SUMMIT_EVENT_SLUG}) → ${targetLabel}${dryRun ? " [dry run]" : ""}\n`
  );

  // Event first: a rerun against an existing event must not write anything
  // (not even the venue) unless --apply --sync is applying changes.
  const existing = await prisma.event.findUnique({ where: { slug: SUMMIT_EVENT_SLUG } });

  if (!existing) {
    const venue = await resolveVenue(prisma, log, { write: apply });
    log(`+  Event "${SUMMIT_EVENT.name}"${dryRun ? " (would create)" : ""}`);
    for (const [field, value] of Object.entries(SUMMIT_EVENT)) {
      log(`     ${field}: ${show(value)}`);
    }
    if (apply) {
      const created = await prisma.event.create({
        data: { ...SUMMIT_EVENT, venueId: venue.id },
        select: { id: true },
      });
      log(`\n✅ Created event id ${created.id}`);
      return "created";
    }
    log("\n✅ Dry run — nothing written.");
    return "would-create";
  }

  log(`✓  Event exists (id ${existing.id}, status ${existing.status})`);
  const changes = diffSummitEvent(existing);
  const needsVenue = !existing.venueId;
  if (changes.length === 0 && !needsVenue) {
    log("\n✅ Already matches the definition — nothing to do.");
    return "unchanged";
  }
  const writing = apply && sync;
  log(`   Differences from the definition${writing ? "" : " (not applied)"}:`);
  for (const c of changes) {
    log(`     ${c.field}: ${show(c.from)} → ${show(c.to)}`);
  }
  if (needsVenue) {
    log(`     venueId: null → "${SUMMIT_VENUE.name}, ${SUMMIT_VENUE.city}"`);
  }
  if (!writing) {
    log(
      "\n✅ Nothing written. Re-run with --apply --sync to make the event match the definition."
    );
    return "diff-only";
  }
  const data = Object.fromEntries(changes.map((c) => [c.field, c.to]));
  if (needsVenue) {
    const venue = await resolveVenue(prisma, log, { write: true });
    data.venueId = venue.id;
  }
  await prisma.event.update({ where: { id: existing.id }, data });
  log(`\n✅ Synced ${Object.keys(data).length} field(s).`);
  return "synced";
}

/**
 * Find the placeholder venue by (name, city); create it only when `write`.
 * Returns { id } (null id on a dry run when it does not exist yet).
 */
async function resolveVenue(prisma, log, { write }) {
  const found = await prisma.venue.findFirst({
    where: { name: SUMMIT_VENUE.name, city: SUMMIT_VENUE.city },
    select: { id: true },
  });
  const label = `"${SUMMIT_VENUE.name}, ${SUMMIT_VENUE.city}"`;
  if (found) {
    log(`✓  Venue ${label} exists (id ${found.id})`);
    return found;
  }
  if (!write) {
    log(`+  Venue ${label} (would create)`);
    return { id: null };
  }
  const created = await prisma.venue.create({ data: { ...SUMMIT_VENUE }, select: { id: true } });
  log(`+  Venue ${label} created (id ${created.id})`);
  return created;
}
