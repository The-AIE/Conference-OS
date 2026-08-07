/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Phase 3: plan and apply EventBrite attendee imports.
 *
 * Planning is pure (given ticket types + existing regs). Applying is
 * injected via `RegistrationWriter` so unit tests never need a database.
 */

import {
  buildExistingRegistrationIndex,
  decideDedupe,
  recordCreatedInIndex,
  type ExistingRegistrationIndexRow,
} from "./dedupe";
import {
  normalizeAttendees,
  resolveQuestionId,
  resolveTicketTypeId,
} from "./normalize";
import type {
  EventbriteAttendee,
  EventbriteOrder,
  ImportAction,
  ImportSummary,
  NormalizedEventbriteAttendee,
} from "./types";

export interface TicketTypeLookupRow {
  id: string;
  name: string;
  eventbriteTicketClassId: string | null;
}

export interface QuestionLookupRow {
  id: string;
  label: string;
}

export interface PlanImportInput {
  attendees: EventbriteAttendee[];
  ordersById?: Map<string, EventbriteOrder>;
  existingRegistrations: ReadonlyArray<ExistingRegistrationIndexRow>;
  ticketTypes: ReadonlyArray<TicketTypeLookupRow>;
  /** When no ticket type maps, use this fallback id (optional). */
  fallbackTicketTypeId?: string | null;
  /** Skip cancelled/refunded attendees (default true). */
  skipCancelled?: boolean;
}

export interface PlannedImport {
  actions: ImportAction[];
  skippedMissingEmail: number;
}

/**
 * Build create/skip/error actions without writing anything.
 */
export function planImport(input: PlanImportInput): PlannedImport {
  const skipCancelled = input.skipCancelled !== false;
  const { normalized, skippedMissingEmail } = normalizeAttendees(
    input.attendees,
    input.ordersById,
  );
  const index = buildExistingRegistrationIndex(input.existingRegistrations);
  const actions: ImportAction[] = [];

  for (const attendee of normalized) {
    if (skipCancelled && (attendee.cancelled || attendee.refunded)) {
      actions.push({
        kind: "skip",
        attendee,
        reason: attendee.cancelled
          ? "cancelled on EventBrite"
          : "refunded on EventBrite",
      });
      continue;
    }

    const dedupe = decideDedupe(attendee, index);
    if (dedupe.skip) {
      actions.push({
        kind: "skip",
        attendee,
        reason: `duplicate:${dedupe.reason}`,
        existingRegistrationId: dedupe.existingRegistrationId,
      });
      continue;
    }

    let ticketTypeId = resolveTicketTypeId(attendee, input.ticketTypes);
    if (!ticketTypeId && input.fallbackTicketTypeId) {
      ticketTypeId = input.fallbackTicketTypeId;
    }
    if (!ticketTypeId) {
      actions.push({
        kind: "error",
        attendee,
        reason:
          "no TicketType mapped for ticket_class_id/name " +
          `(id=${attendee.eventbriteTicketClassId ?? "null"}, ` +
          `name=${attendee.ticketClassName ?? "null"}). ` +
          "Phase 4 bulk TicketType import is a separate issue — create/map " +
          "TicketType.eventbriteTicketClassId first, or pass a fallback.",
      });
      continue;
    }

    actions.push({
      kind: "create",
      attendee,
      ticketTypeId,
    });

    // Batch-internal: treat planned creates as present so duplicate emails
    // in the same payload only create once.
    recordCreatedInIndex(
      index,
      attendee,
      `planned:${attendee.eventbriteAttendeeId}`,
    );
  }

  return { actions, skippedMissingEmail };
}

export function summarizeActions(
  actions: ImportAction[],
  dryRun: boolean,
): ImportSummary {
  let created = 0;
  let skipped = 0;
  let errors = 0;
  for (const action of actions) {
    if (action.kind === "create") created += 1;
    else if (action.kind === "skip") skipped += 1;
    else errors += 1;
  }
  return { created, skipped, errors, dryRun, actions };
}

export interface RegistrationWriteInput {
  eventId: string;
  ticketTypeId: string;
  attendee: NormalizedEventbriteAttendee;
  /** Always null for historical EventBrite imports without Clerk accounts. */
  clerkUserId: string | null;
  questionIdsByLabel: Map<string, string>;
}

export interface RegistrationWriter {
  createRegistration(input: RegistrationWriteInput): Promise<{ id: string }>;
}

/**
 * Apply planned create actions. When dryRun is true, no writer calls.
 */
export async function applyImport(options: {
  eventId: string;
  actions: ImportAction[];
  questions: ReadonlyArray<QuestionLookupRow>;
  dryRun: boolean;
  writer: RegistrationWriter;
  /** Optional: resolve an existing Clerk user id by email. Default: always null. */
  resolveClerkUserId?: (email: string) => Promise<string | null>;
}): Promise<ImportSummary> {
  const { eventId, actions, dryRun, writer } = options;
  const questionIdsByLabel = new Map<string, string>();
  for (const q of options.questions) {
    questionIdsByLabel.set(q.label.trim().toLowerCase(), q.id);
  }

  // Pre-resolve labels that appear in create actions but are missing as questions
  // — writer is responsible for create-or-skip of answers by id.
  for (const action of actions) {
    if (action.kind !== "create") continue;
    for (const ans of action.attendee.answers) {
      const existing = resolveQuestionId(ans.questionLabel, options.questions);
      if (existing) {
        questionIdsByLabel.set(ans.questionLabel.trim().toLowerCase(), existing);
      }
    }
  }

  let created = 0;
  let skipped = 0;
  let errors = 0;
  const applied: ImportAction[] = [];

  for (const action of actions) {
    if (action.kind === "skip") {
      skipped += 1;
      applied.push(action);
      continue;
    }
    if (action.kind === "error") {
      errors += 1;
      applied.push(action);
      continue;
    }

    if (dryRun) {
      created += 1;
      applied.push(action);
      continue;
    }

    try {
      const clerkUserId = options.resolveClerkUserId
        ? await options.resolveClerkUserId(action.attendee.email)
        : null;
      await writer.createRegistration({
        eventId,
        ticketTypeId: action.ticketTypeId!,
        attendee: action.attendee,
        clerkUserId,
        questionIdsByLabel,
      });
      created += 1;
      applied.push(action);
    } catch (err) {
      errors += 1;
      applied.push({
        kind: "error",
        attendee: action.attendee,
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    created,
    skipped,
    errors,
    dryRun,
    actions: applied,
  };
}

/** Parse CLI flags for dry-run / live posture. Safe default = dry-run. */
export function resolveDryRunMode(argv: readonly string[]): {
  dryRun: boolean;
  explicit: "dry-run" | "live" | "default-dry-run";
} {
  const hasLive = argv.includes("--live");
  const hasDryRun = argv.includes("--dry-run");
  if (hasLive && hasDryRun) {
    throw new Error("Pass only one of --live or --dry-run");
  }
  if (hasLive) return { dryRun: false, explicit: "live" };
  if (hasDryRun) return { dryRun: true, explicit: "dry-run" };
  // Safe default: never write unless the operator opts into --live.
  return { dryRun: true, explicit: "default-dry-run" };
}

export function formatImportSummary(summary: ImportSummary): string {
  const mode = summary.dryRun ? "DRY-RUN" : "LIVE";
  const lines = [
    `[${mode}] EventBrite import summary`,
    `  create:  ${summary.created}`,
    `  skip:    ${summary.skipped}`,
    `  error:   ${summary.errors}`,
  ];
  for (const action of summary.actions) {
    const id = action.attendee.eventbriteAttendeeId;
    const email = action.attendee.email;
    if (action.kind === "create") {
      lines.push(`  + ${id} ${email} ticketType=${action.ticketTypeId}`);
    } else if (action.kind === "skip") {
      lines.push(`  ~ ${id} ${email} (${action.reason ?? "skip"})`);
    } else {
      lines.push(`  ! ${id} ${email} (${action.reason ?? "error"})`);
    }
  }
  return lines.join("\n");
}
