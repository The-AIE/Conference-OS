/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { McpAuthContext } from "../mcp-acl";
import {
  createSessionSpeaker,
  deleteSessionSpeaker,
  SessionSpeakerServiceError,
  type AuditWriter,
  type SpeakerSource,
} from "../session-speaker-service";
import { auditLogCreateData, makeDef, type ToolDescriptor } from "./_shared";
import { receiptChanges, committedWrite, type PersistedAudit, type ReceiptChange } from "./receipt";
import { safeAuditWrite } from "../services/audited-write";

/**
 * Keep create_speaker and unlink_speaker_from_session as speaker-tier wrappers over
 * src/lib/session-speaker-service.ts. Errors retain stable not_found, invalid_input, conflict, or
 * internal_error codes.
 */

const SPEAKER_COLUMNS = ["sessionId", "name", "title", "company", "imageUrl", "linkedinUrl", "bio", "displayOrder", "clerkUserId"];
const FIELD_KEYS = ["name", "title", "company", "imageUrl", "linkedinUrl", "bio"] as const;

function invalid(detail: string): never {
  throw new SessionSpeakerServiceError("invalid_input", detail);
}

function requiredId(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== "string" || !value.trim()) invalid(`${key} is required.`);
  if (value.length > 200) invalid(`${key} is too long.`);
  return value.trim();
}

function dryRunFlag(params: Record<string, unknown>): boolean {
  const value = params.dryRun;
  if (value === undefined || value === null) return false;
  if (typeof value !== "boolean") invalid("dryRun must be true or false.");
  return value;
}

function scopedEventId(eventId: string | null): string {
  // authorizeToolCall resolves this for speaker-tier tools; never trust null.
  if (!eventId) invalid("eventId is required when using a system-wide key.");
  return eventId;
}

type Capture = { audit?: PersistedAudit; changed?: ReceiptChange[] };
function auditWriter(ctx: McpAuthContext, action: string, receipt: Capture): AuditWriter {
  return async (tx, entityId, diff, changed) => {
    receipt.audit = await safeAuditWrite(() => tx.auditLog.create({
      data: auditLogCreateData(ctx, action, "session_speaker", entityId, diff),
    }));
    receipt.changed = receiptChanges(changed, SPEAKER_COLUMNS);
  };
}

export async function createSpeakerTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null,
) {
  const evId = scopedEventId(eventId);
  const sessionId = requiredId(params, "sessionId");
  const dryRun = dryRunFlag(params);
  const hasSubmission = params.cfpSubmissionId !== undefined && params.cfpSubmissionId !== null;
  const hasFields = FIELD_KEYS.some((key) => params[key] !== undefined && params[key] !== null);
  if (hasSubmission && hasFields) {
    invalid("Provide either cfpSubmissionId or the speaker fields, not both.");
  }
  if (!hasSubmission && !hasFields) {
    invalid("Provide cfpSubmissionId or a name.");
  }
  const source: SpeakerSource = hasSubmission
    ? { kind: "cfp", submissionId: requiredId(params, "cfpSubmissionId") }
    : {
        kind: "fields",
        name: params.name,
        title: params.title,
        company: params.company,
        imageUrl: params.imageUrl,
        linkedinUrl: params.linkedinUrl,
        bio: params.bio,
      };
  const receipt: Capture = {};
  const business = await createSessionSpeaker({
    eventId: evId,
    sessionId,
    source,
    dryRun,
    audit: auditWriter(ctx, "MCP_CREATE_SESSION_SPEAKER", receipt),
  });
  // The requested speaker owns the sole audit, even when the primary lineup row was created first.
  return !business.dryRun && business.created ? committedWrite(business, receipt.audit!, receipt.changed!) : business;
}

export async function unlinkSpeakerFromSessionTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null,
) {
  const evId = scopedEventId(eventId);
  const sessionSpeakerId = requiredId(params, "sessionSpeakerId");
  const dryRun = dryRunFlag(params);
  const receipt: Capture = {};
  const business = await deleteSessionSpeaker({
    eventId: evId,
    sessionSpeakerId,
    dryRun,
    audit: auditWriter(ctx, "MCP_DELETE_SESSION_SPEAKER", receipt),
  });
  return !business.dryRun && business.deleted ? committedWrite(business, receipt.audit!, receipt.changed!) : business;
}

const EVENT_ID = {
  type: "string",
  description:
    "The event ID. Required when using a system-wide key; an event-scoped key inherits its own event.",
};

export const MCP_SESSION_SPEAKER_TOOLS: ToolDescriptor[] = [
  {
    tier: "speaker",
    write: true,
    handler: createSpeakerTool,
    def: makeDef(
      "create_speaker",
      "Add a speaker to a session's lineup (a panelist or co-presenter, or the first speaker row). Give exactly one source: cfpSubmissionId (an ACCEPTED or CONFIRMED submission in this event, not attached to a different session; its name, job title, organization, bio, photo, and LinkedIn are copied) or explicit fields (name required). If the session already lists the same person (names compared ignoring case, spacing, and one middle initial), that row is returned unchanged with created: false. The new row goes last in the lineup. When a session gets its first row and its primary speaker is someone else, the primary's row is added first so public pages keep showing them. Never links an account to the person it adds. dryRun validates and returns wouldCreate without writing. Requires Speaker Administrator. Audits MCP_CREATE_SESSION_SPEAKER.",
      {
        type: "object",
        properties: {
          eventId: EVENT_ID,
          sessionId: { type: "string", description: "The session to add the speaker to." },
          cfpSubmissionId: {
            type: "string",
            description: "Copy the speaker from this accepted CFP submission. Do not send speaker fields with it.",
          },
          name: { type: "string", description: "Speaker's full name. Required when cfpSubmissionId is not given." },
          title: { type: "string", description: "Job title, up to 200 characters." },
          company: { type: "string", description: "Company or organization, up to 200 characters." },
          imageUrl: { type: "string", description: "Headshot URL (http or https image)." },
          linkedinUrl: { type: "string", description: "LinkedIn profile URL." },
          bio: { type: "string", description: "Short biography, up to 5000 characters." },
          dryRun: { type: "boolean", description: "Validate only and return wouldCreate. Default false." },
        },
        required: ["sessionId"],
      },
      "Creates one SessionSpeaker row (two when it also adds the primary's row to start a lineup) in one transaction under the Session lock, so concurrent duplicates and duplicate display orders cannot happen. Returns {id, sessionId, name, title, company, imageUrl, linkedinUrl, bio, displayOrder, clerkUserId, created, primaryCreated}. Errors start with not_found, invalid_input, conflict, or internal_error. Writes one AuditLog row in the same transaction; an audit failure rolls the change back.",
      "speaker",
      true
    ),
  },
  {
    tier: "speaker",
    write: true,
    handler: unlinkSpeakerFromSessionTool,
    def: makeDef(
      "unlink_speaker_from_session",
      "Remove one speaker row from a session's lineup by sessionSpeakerId. An already-removed row returns deleted: false. Refuses a row linked to an account (unlink it in the session editor first) and refuses the primary speaker's row while others remain (change the primary in the session editor first). Never deletes the session or a CFP submission. dryRun validates and returns wouldDelete without writing. Requires Speaker Administrator. Audits MCP_DELETE_SESSION_SPEAKER.",
      {
        type: "object",
        properties: {
          eventId: EVENT_ID,
          sessionSpeakerId: { type: "string", description: "The SessionSpeaker row to remove." },
          dryRun: { type: "boolean", description: "Validate only and return wouldDelete. Default false." },
        },
        required: ["sessionSpeakerId"],
      },
      "Deletes one SessionSpeaker row in one transaction under the Session lock. Returns {deleted, sessionSpeakerId}. Errors start with not_found, invalid_input, conflict, or internal_error. Writes one AuditLog row (with the deleted row's fields) in the same transaction; an audit failure rolls the delete back.",
      "speaker",
      true
    ),
  },
];
