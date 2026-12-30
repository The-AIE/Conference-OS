/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from "@prisma/client";
import { readSponsorPassBudget } from "@/lib/partner-pass-budget";
import { questionAppliesToTicket, validateRegistrationAnswers, type PublicRegistrationQuestion } from "@/lib/registration-questions";
import { loadSponsorEntitlements } from "@/lib/sponsor-entitlements";

export const CLAIM_UNAVAILABLE = "This complimentary pass is unavailable. Contact your sponsor.";

// Use the same validation as redemption. Test one node at a time because
// its ancestors are checked separately against their own conditions.
function acceptsChoice(question: PublicRegistrationQuestion, ticketTypeId: string, value: string) {
  const result = validateRegistrationAnswers(
    [{ ...question, required: true, conditionalQuestionId: null, conditionalEquals: null }],
    ticketTypeId,
    { [question.id]: question.type === "MULTISELECT" ? [value] : value },
  );
  // A configured label must survive storage unchanged. Trimming a choice
  // can silently register the attendee for a different workshop.
  if (!result.ok || result.values.length !== 1) return false;
  const stored = result.values[0].value;
  return Array.isArray(stored) ? stored.length === 1 && stored[0] === value : stored === value;
}

/** Both issuance and redemption need an active, applicable choice question.
 * The caller supplies active questions scoped to this event, on its transaction client.
 * A mandatory choice whose conditional dependency cannot be shown is unavailable.
 */
export function isSponsorTrainingChoice(
  question: PublicRegistrationQuestion | undefined,
  ticketTypeId: string,
  questions: ReadonlyMap<string, PublicRegistrationQuestion>,
) {
  if (!question || !questionAppliesToTicket(question, ticketTypeId) ||
      (question.type !== "SELECT" && question.type !== "MULTISELECT") ||
      !question.options.some(option => acceptsChoice(question, ticketTypeId, option))) return false;

  const visited = new Set([question.id]);
  let current = question;
  while (current.conditionalQuestionId) {
    const parent = questions.get(current.conditionalQuestionId);
    if (!parent || visited.has(parent.id) || !questionAppliesToTicket(parent, ticketTypeId)) return false;
    // Test the exact answer that would reveal this child against the same
    // rules used at claim. Walk the parent's own condition separately below.
    const expected = current.conditionalEquals;
    if (!expected?.trim()) return false;
    // Visibility compares the exact string. Number() also accepts e.g. 0x10
    // and +7, which an HTML number input cannot supply as its value.
    if (parent.type === "NUMBER" && !/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(expected)) return false;
    // Validation trims these answers, but visibility requires the raw value
    // emitted by the control. Never trim an option into a different choice.
    if (parent.type === "SELECT" && !parent.options.includes(expected)) return false;
    if (parent.type === "CHECKBOX" && expected !== "true" && expected !== "false") return false;
    if (parent.type === "DATE" && (!/^\d{4}-\d{2}-\d{2}$/.test(expected) || expected.length !== 10 || expected.startsWith("0000-"))) return false;
    // Single-line controls strip line breaks. Textareas normalize CR to LF.
    if ((parent.type === "TEXT" || parent.type === "URL") && /[\r\n]/.test(expected)) return false;
    if (parent.type === "TEXTAREA" && expected.includes("\r")) return false;
    const result = validateRegistrationAnswers(
      [{ ...parent, conditionalQuestionId: null, conditionalEquals: null }],
      ticketTypeId,
      { [parent.id]: parent.type === "MULTISELECT" ? [expected] : expected },
    );
    if (!result.ok || result.values.length !== 1) return false;
    // The raw answer reveals the child. Its stored value must still do so
    // when the same conditions are evaluated from the saved registration.
    const stored = result.values[0].value;
    if (Array.isArray(stored) ? !stored.includes(expected) : stored !== expected) return false;
    visited.add(parent.id);
    current = parent;
  }
  return true;
}

/** The form is advisory. Always repeat on the inventory transaction client at redemption. */
export async function sponsorClaimRequirements(
  db: Prisma.TransactionClient,
  scope: { eventId: string; eventSponsorId: string; ticketTypeId: string },
  questions: PublicRegistrationQuestion[],
) {
  const { eventId, eventSponsorId, ticketTypeId } = scope;
  const resolved = await loadSponsorEntitlements(db, { eventId, eventSponsorId });
  if (!resolved) return null;
  // The shared partner budget applies even before ticket rules are activated.
  const budget = await readSponsorPassBudget(db, eventSponsorId);
  if (budget.eventId !== eventId || budget.linkStatus === "invalid" ||
      (budget.linkStatus === "linked" && budget.used > budget.allotment)) return null;
  if (!resolved.tickets.configured) return { questions, trainingId: null };

  const grant = resolved.tickets.byTicketType.find(row => row.ticketTypeId === ticketTypeId);
  if (!grant || grant.limit < 1) return null;
  // A pass already occupies a slot. Converting SENT to CLAIMED consumes no
  // second slot. Count redemptions independently after a per-type reduction.
  const claimed = await db.sponsorCompTicket.count({
    where: { eventId, eventSponsorId, ticketTypeId, status: "CLAIMED" },
  });
  if (claimed >= grant.limit) return null;

  const trainingId = grant.requiredTrainingQuestionId;
  if (trainingId === null) return { questions, trainingId };
  const choice = questions.find(q => q.id === trainingId);
  if (!isSponsorTrainingChoice(choice, ticketTypeId, new Map(questions.map(q => [q.id, q])))) return null;
  return {
    trainingId,
    questions: questions.map(q => q.id === trainingId ? {
      ...q, required: true, options: q.options.filter(option => acceptsChoice(q, ticketTypeId, option)),
    } : q),
  };
}
