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
  /**
   * Clerk user id for the registration (#1144 ephemeral create-or-link).
   * Required for live writes — Registration.clerkUserId is non-null in
   * Production; never leave undefined/null on a live create path.
   */
  clerkUserId: string;
  questionIdsByLabel: Map<string, string>;
}

export interface RegistrationWriter {
  createRegistration(input: RegistrationWriteInput): Promise<{ id: string }>;
}

/** Attendee fields needed to provision / plan a Clerk user. */
export type ClerkResolveAttendee = Pick<
  NormalizedEventbriteAttendee,
  "email" | "firstName" | "lastName"
>;

export type ClerkResolveResult = {
  clerkUserId: string | null;
  /** Optional plan/live outcome for summary lines (linked/created/would-*). */
  outcome?: string;
};

/**
 * Apply planned create actions. When dryRun is true, no writer calls and no
 * Clerk write API — optional `planClerkUser` may read Clerk to report
 * create vs link.
 */
export async function applyImport(options: {
  eventId: string;
  actions: ImportAction[];
  questions: ReadonlyArray<QuestionLookupRow>;
  dryRun: boolean;
  writer: RegistrationWriter;
  /**
   * Live only: resolve clerkUserId via create-or-link before DB write.
   * Must return a non-null clerkUserId; throw to mark the row as error.
   * Never called when dryRun is true.
   */
  resolveClerkUser?: (
    attendee: ClerkResolveAttendee,
  ) => Promise<ClerkResolveResult>;
  /**
   * Dry-run only: read-only plan (create vs link). Never createUser.
   * Not called on the live path.
   */
  planClerkUser?: (
    attendee: ClerkResolveAttendee,
  ) => Promise<ClerkResolveResult>;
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
      let clerkNote: string | undefined;
      if (options.planClerkUser) {
        try {
          const plan = await options.planClerkUser({
            email: action.attendee.email,
            firstName: action.attendee.firstName,
            lastName: action.attendee.lastName,
          });
          clerkNote = plan.outcome
            ? `clerk=${plan.outcome}`
            : plan.clerkUserId
              ? `clerk=would-link:${plan.clerkUserId}`
              : "clerk=would-create";
        } catch (err) {
          clerkNote = `clerk=plan-error:${err instanceof Error ? err.message : String(err)}`;
        }
      }
      created += 1;
      applied.push(
        clerkNote
          ? { ...action, reason: action.reason ?? clerkNote }
          : action,
      );
      continue;
    }

    try {
      if (!options.resolveClerkUser) {
        throw new Error(
          "resolveClerkUser is required for live EventBrite import (#1144)",
        );
      }
      const resolved = await options.resolveClerkUser({
        email: action.attendee.email,
        firstName: action.attendee.firstName,
        lastName: action.attendee.lastName,
      });
      if (!resolved.clerkUserId) {
        throw new Error(
          `Clerk create-or-link returned no user id for ${action.attendee.email}`,
        );
      }
      // Clerk (and EventBrite HTTP earlier in the CLI) is network I/O —
      // it stays outside the per-attendee DB transaction the writer opens.
      await writer.createRegistration({
        eventId,
        ticketTypeId: action.ticketTypeId!,
        attendee: action.attendee,
        clerkUserId: resolved.clerkUserId,
        questionIdsByLabel,
      });
      created += 1;
      applied.push({
        ...action,
        reason: resolved.outcome
          ? `clerk=${resolved.outcome}`
          : action.reason,
      });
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
      const clerk =
        action.reason && action.reason.startsWith("clerk=")
          ? ` ${action.reason}`
          : "";
      lines.push(
        `  + ${id} ${email} ticketType=${action.ticketTypeId}${clerk}`,
      );
    } else if (action.kind === "skip") {
      lines.push(`  ~ ${id} ${email} (${action.reason ?? "skip"})`);
    } else {
      lines.push(`  ! ${id} ${email} (${action.reason ?? "error"})`);
    }
  }
  return lines.join("\n");
}
