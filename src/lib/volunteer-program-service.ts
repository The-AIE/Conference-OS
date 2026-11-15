/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Volunteer interest program data kernel.
 *
 * Not a Server Action and not a remote export. There is no "use server"
 * directive. A later wrapper must perform requireEventMemberAction for
 * "event:manage" and pass the session-derived id. The actor argument here
 * is attribution only. A client-supplied id is not authorization, and this
 * module does not consult EventMember.
 *
 * Public application reads the program and current waiver inside one
 * serializable transaction (withSerializableRetry) and writes the profile,
 * PENDING benefit snapshots, and any required acceptance together. Waiver
 * text and its hash are copied from the server row. Historical waiver rows
 * are insert-only. Benefit fulfillment writes no Registration or TicketType.
 *
 * v1 benefit status is the current value, not a transition ledger. Resetting
 * FULFILLED to PENDING clears fulfilledAt and fulfilledById and leaves the
 * label and conditions snapshots unchanged.
 *
 * Acceptance rows are application-level evidence. This module does not
 * delete them, does not claim they are legally sufficient, and does not
 * claim the database rejects an administrator with direct SQL access.
 *
 * src/lib/errors.ts is unchanged. Its Prisma mapping collapses unique
 * violations into one database code, which cannot distinguish duplicate
 * public success from an unrelated constraint or an organizer email
 * collision. Those are result codes from volunteer-program-core.ts.
 */

import "server-only";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { withSerializableRetry } from "@/lib/prisma-retry";
import {
  PUBLIC_APPLICATION_ACCEPTED,
  VOLUNTEER_PROGRAM_LIMITS,
  disabledVolunteerProgramDraft,
  evaluateVolunteerApplication,
  parsePublicVolunteerApplication,
  parseStoredVolunteerProgram,
  parseVolunteerBenefitStatus,
  parseVolunteerProfilePatch,
  parseVolunteerProfileStatus,
  parseVolunteerProgramConfig,
  parseVolunteerRosterQuery,
  parseWaiverDraftText,
  resolveOrganizerInterests,
  toPublicVolunteerProgramDto,
  volunteerProgramFailure,
  volunteerRosterToCsv,
  type CurrentWaiverSnapshot,
  type ParsedRosterQuery,
  type PublicApplicationAccepted,
  type PublicVolunteerProgramDto,
  type StoredVolunteerProgram,
  type VolunteerBenefitGrantStatusValue,
  type VolunteerProfileStatusValue,
  type VolunteerProgramResult,
  type VolunteerRosterCsvRow,
} from "@/lib/volunteer-program-core";

export type {
  PublicVolunteerProgramDto,
  StoredVolunteerProgram,
  VolunteerProgramResult,
};

type Tx = Prisma.TransactionClient;

export type VolunteerProgramServiceOptions = {
  /**
   * Server clock for deadlines and attribution timestamps. Callers in
   * production omit it. It is not a field on the public form.
   */
  now?: Date;
};

/**
 * Identity id recorded on organizer writes. Not a permission check.
 * Wrappers derive this from the canonical session after event:manage.
 */
export type ServerOwnedActor = {
  id: string;
};

type EventDisplay = {
  id: string;
  name: string;
  slug: string;
  startDate: Date;
  endDate: Date;
};

type ProfileRow = {
  id: string;
  eventId: string;
  emailNormalized: string;
  email: string;
  name: string;
  phone: string | null;
  interests: string[];
  availability: string;
  skills: string;
  otherHelp: string;
  internalNotes: string;
  status: VolunteerProfileStatusValue;
  statusUpdatedAt: Date | null;
  statusUpdatedById: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type GrantRow = {
  id: string;
  profileId: string;
  benefitKey: string;
  labelSnapshot: string;
  conditionsSnapshot: string;
  status: VolunteerBenefitGrantStatusValue;
  fulfilledAt: Date | null;
  fulfilledById: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type VersionRow = {
  id: string;
  eventId: string;
  version: number;
  text: string;
  textSha256: string;
  createdById: string;
  createdAt: Date;
  approvedAt: Date | null;
  approvedById: string | null;
};

export type OrganizerWaiverVersion = {
  id: string;
  version: number;
  text: string;
  textSha256: string;
  createdById: string;
  createdAt: string;
  approvedAt: string | null;
  approvedById: string | null;
};

export type OrganizerVolunteerProgram = StoredVolunteerProgram & {
  persisted: boolean;
  versions: OrganizerWaiverVersion[];
};

export type OrganizerBenefitGrant = {
  id: string;
  benefitKey: string;
  labelSnapshot: string;
  conditionsSnapshot: string;
  status: VolunteerBenefitGrantStatusValue;
  fulfilledAt: string | null;
  fulfilledById: string | null;
};

export type OrganizerWaiverAcceptance = {
  id: string;
  waiverVersionId: string;
  version: number | null;
  textSnapshot: string;
  textSha256: string;
  typedName: string;
  acceptedAt: string;
};

export type OrganizerVolunteerProfile = {
  id: string;
  eventId: string;
  name: string;
  email: string;
  phone: string | null;
  interests: string[];
  availability: string;
  skills: string;
  otherHelp: string;
  internalNotes: string;
  status: VolunteerProfileStatusValue;
  statusUpdatedAt: string | null;
  statusUpdatedById: string | null;
  createdAt: string;
  updatedAt: string;
  grants: OrganizerBenefitGrant[];
  acceptances: OrganizerWaiverAcceptance[];
};

export type VolunteerRosterPage = {
  page: number;
  pageSize: number;
  total: number;
  profiles: Array<Omit<OrganizerVolunteerProfile, "internalNotes" | "grants" | "acceptances">>;
};

const EMAIL_IN_USE_MESSAGE =
  "That email is already used by another volunteer profile for this event.";

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function clock(options?: VolunteerProgramServiceOptions): Date {
  if (options?.now === undefined) return new Date();
  if (!(options.now instanceof Date) || Number.isNaN(options.now.getTime())) {
    throw new TypeError("Volunteer program clock must be a valid Date.");
  }
  return options.now;
}

function parseActor(
  actor: ServerOwnedActor,
): VolunteerProgramResult<{ id: string }> {
  const id = typeof actor?.id === "string" ? actor.id.trim() : "";
  if (!id || id.length > 200) {
    return volunteerProgramFailure(
      "invalid_request",
      "A server-owned actor id is required for attribution.",
    );
  }
  return { ok: true, value: { id } };
}

function parseRecordId(id: string, label: string): VolunteerProgramResult<string> {
  if (typeof id !== "string" || id.trim().length < 1 || id.length > 200) {
    return volunteerProgramFailure("invalid_request", `${label} is required.`);
  }
  return { ok: true, value: id };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function prismaCode(error: unknown): string | null {
  if (error instanceof Prisma.PrismaClientKnownRequestError) return error.code;
  if (isObject(error) && typeof error.code === "string") return error.code;
  return null;
}

function legacyTargetText(target: unknown): string {
  if (Array.isArray(target)) return target.map((part) => String(part)).join(" ");
  if (typeof target === "string") return target;
  return "";
}

/**
 * Prisma 7 PrismaPg leaves meta.target unset. The constraint is
 * meta.driverAdapterError.cause.constraint.index or .fields, and only a
 * UniqueConstraintViolation with that shape counts. A non-empty legacy
 * meta.target still wins, so a nested adapter value cannot reclassify it.
 */
function adapterConstraintText(meta: Record<string, unknown>): string {
  const driver = meta.driverAdapterError;
  if (!isObject(driver)) return "";
  const cause = driver.cause;
  if (!isObject(cause) || cause.kind !== "UniqueConstraintViolation") return "";
  const constraint = cause.constraint;
  if (!isObject(constraint)) return "";
  if (typeof constraint.index === "string" && constraint.index.length > 0) {
    return constraint.index;
  }
  if (!Array.isArray(constraint.fields)) return "";
  if (!constraint.fields.every((part) => typeof part === "string")) return "";
  return constraint.fields.join(" ");
}

function uniqueTargetText(error: unknown): string {
  if (!isObject(error) || !isObject(error.meta)) return "";
  const legacy = legacyTargetText(error.meta.target);
  if (legacy) return legacy;
  return adapterConstraintText(error.meta);
}

/**
 * True only for the profile (event, normalized email) unique constraint.
 * A missing target, or any other unique index, is not duplicate success.
 */
export function isVolunteerProfileEmailUniqueViolation(error: unknown): boolean {
  if (prismaCode(error) !== "P2002") return false;
  const target = uniqueTargetText(error).toLowerCase();
  if (!target || !target.includes("emailnormalized")) return false;
  if (target.includes("waiver") || target.includes("benefit") || target.includes("version")) {
    return false;
  }
  return true;
}

export function isBenefitGrantUniqueViolation(error: unknown): boolean {
  if (prismaCode(error) !== "P2002") return false;
  const target = uniqueTargetText(error).toLowerCase();
  return target.includes("benefitkey");
}

export function isWaiverVersionNumberUniqueViolation(error: unknown): boolean {
  if (prismaCode(error) !== "P2002") return false;
  const target = uniqueTargetText(error).toLowerCase();
  // (eventId, version) field list, or VolunteerWaiverVersion_eventId_version_key.
  // Acceptance uniqueness is profileId + waiverVersionId and must not match.
  if (!target.includes("eventid") || !target.includes("version")) return false;
  if (
    target.includes("waiverversionid") ||
    target.includes("email") ||
    target.includes("benefit")
  ) {
    return false;
  }
  return true;
}

function run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return withSerializableRetry(fn);
}

async function loadEvent(tx: Tx, eventId: string): Promise<EventDisplay | null> {
  return tx.event.findUnique({
    where: { id: eventId },
    select: { id: true, name: true, slug: true, startDate: true, endDate: true },
  });
}

async function loadStoredProgram(
  tx: Tx,
  eventId: string,
): Promise<VolunteerProgramResult<StoredVolunteerProgram | null>> {
  const row = await tx.volunteerProgram.findUnique({ where: { eventId } });
  if (!row) return { ok: true, value: null };
  return parseStoredVolunteerProgram({
    enabled: row.enabled,
    signupOpen: row.signupOpen,
    deadline: row.deadline,
    intro: row.intro,
    eligibility: row.eligibility,
    interests: row.interests,
    benefits: row.benefits,
    waiverRequired: row.waiverRequired,
    currentWaiverVersionId: row.currentWaiverVersionId,
  });
}

async function loadCurrentWaiver(
  tx: Tx,
  eventId: string,
  program: StoredVolunteerProgram | null,
): Promise<CurrentWaiverSnapshot | null> {
  if (!program?.currentWaiverVersionId) return null;
  const row = await tx.volunteerWaiverVersion.findFirst({
    where: { id: program.currentWaiverVersionId, eventId },
  });
  if (!row) return null;
  return {
    id: row.id,
    version: row.version,
    text: row.text,
    approved: row.approvedAt !== null,
  };
}

function versionDto(row: VersionRow): OrganizerWaiverVersion {
  return {
    id: row.id,
    version: row.version,
    text: row.text,
    textSha256: row.textSha256,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    approvedById: row.approvedById,
  };
}

async function listVersions(tx: Tx, eventId: string): Promise<VersionRow[]> {
  const rows = await tx.volunteerWaiverVersion.findMany({
    where: { eventId },
    orderBy: { version: "asc" },
  });
  return rows;
}

function grantDto(row: GrantRow): OrganizerBenefitGrant {
  return {
    id: row.id,
    benefitKey: row.benefitKey,
    labelSnapshot: row.labelSnapshot,
    conditionsSnapshot: row.conditionsSnapshot,
    status: row.status,
    fulfilledAt: row.fulfilledAt ? row.fulfilledAt.toISOString() : null,
    fulfilledById: row.fulfilledById,
  };
}

async function profileDetail(
  tx: Tx,
  profile: ProfileRow,
): Promise<OrganizerVolunteerProfile> {
  const [grants, acceptances, versions] = await Promise.all([
    tx.volunteerBenefitGrant.findMany({
      where: { profileId: profile.id },
      orderBy: { benefitKey: "asc" },
    }),
    tx.volunteerWaiverAcceptance.findMany({
      where: { profileId: profile.id, eventId: profile.eventId },
      orderBy: { acceptedAt: "asc" },
    }),
    listVersions(tx, profile.eventId),
  ]);
  const versionById = new Map(versions.map((version) => [version.id, version.version]));
  return {
    id: profile.id,
    eventId: profile.eventId,
    name: profile.name,
    email: profile.email,
    phone: profile.phone,
    interests: profile.interests,
    availability: profile.availability,
    skills: profile.skills,
    otherHelp: profile.otherHelp,
    internalNotes: profile.internalNotes,
    status: profile.status,
    statusUpdatedAt: profile.statusUpdatedAt ? profile.statusUpdatedAt.toISOString() : null,
    statusUpdatedById: profile.statusUpdatedById,
    createdAt: profile.createdAt.toISOString(),
    updatedAt: profile.updatedAt.toISOString(),
    grants: grants.map(grantDto),
    acceptances: acceptances.map((acceptance) => ({
      id: acceptance.id,
      waiverVersionId: acceptance.waiverVersionId,
      version: versionById.get(acceptance.waiverVersionId) ?? null,
      textSnapshot: acceptance.textSnapshot,
      textSha256: acceptance.textSha256,
      typedName: acceptance.typedName,
      acceptedAt: acceptance.acceptedAt.toISOString(),
    })),
  };
}

async function requireProfile(
  tx: Tx,
  eventId: string,
  profileId: string,
): Promise<VolunteerProgramResult<ProfileRow>> {
  const profile = await tx.volunteerProfile.findUnique({
    where: { id_eventId: { id: profileId, eventId } },
  });
  if (!profile) {
    return volunteerProgramFailure("not_found", "Volunteer profile not found for this event.");
  }
  return { ok: true, value: profile };
}

function rosterWhere(eventId: string, query: ParsedRosterQuery): Prisma.VolunteerProfileWhereInput {
  return {
    eventId,
    ...(query.status ? { status: query.status } : {}),
    ...(query.interestId ? { interests: { has: query.interestId } } : {}),
    ...(query.search
      ? {
          OR: [
            { name: { contains: query.search, mode: "insensitive" } },
            { email: { contains: query.search, mode: "insensitive" } },
          ],
        }
      : {}),
  };
}

const ROSTER_ORDER = [
  { createdAt: "asc" as const },
  { id: "asc" as const },
];

export async function getPublicVolunteerProgram(
  eventId: string,
  options?: VolunteerProgramServiceOptions,
): Promise<VolunteerProgramResult<PublicVolunteerProgramDto>> {
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const now = clock(options);
  return run(async (tx) => {
    const event = await loadEvent(tx, id.value);
    if (!event) return volunteerProgramFailure("not_found", "Event not found.");
    const program = await loadStoredProgram(tx, id.value);
    if (!program.ok) return program;
    const waiver = await loadCurrentWaiver(tx, id.value, program.value);
    return {
      ok: true,
      value: toPublicVolunteerProgramDto({
        event,
        program: program.value,
        waiver,
        now,
      }),
    };
  });
}

export async function getOrganizerVolunteerProgram(
  eventId: string,
  actor: ServerOwnedActor,
  options?: VolunteerProgramServiceOptions,
): Promise<VolunteerProgramResult<OrganizerVolunteerProgram>> {
  void options;
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const attribution = parseActor(actor);
  if (!attribution.ok) return attribution;
  return run(async (tx) => {
    const event = await loadEvent(tx, id.value);
    if (!event) return volunteerProgramFailure("not_found", "Event not found.");
    const program = await loadStoredProgram(tx, id.value);
    if (!program.ok) return program;
    const versions = await listVersions(tx, id.value);
    if (!program.value) {
      return {
        ok: true,
        value: { ...disabledVolunteerProgramDraft(), versions: versions.map(versionDto) },
      };
    }
    return {
      ok: true,
      value: {
        ...program.value,
        persisted: true,
        versions: versions.map(versionDto),
      },
    };
  });
}

export async function saveVolunteerProgram(
  eventId: string,
  input: unknown,
  actor: ServerOwnedActor,
  options?: VolunteerProgramServiceOptions,
): Promise<VolunteerProgramResult<OrganizerVolunteerProgram>> {
  void options;
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const attribution = parseActor(actor);
  if (!attribution.ok) return attribution;
  const parsed = parseVolunteerProgramConfig(input);
  if (!parsed.ok) return parsed;
  return run(async (tx) => {
      const event = await loadEvent(tx, id.value);
      if (!event) return volunteerProgramFailure("not_found", "Event not found.");
      const existing = await tx.volunteerProgram.findUnique({ where: { eventId: id.value } });
      if (parsed.value.waiverRequired) {
        const versionId = existing?.currentWaiverVersionId ?? null;
        if (!versionId) {
          return volunteerProgramFailure(
            "waiver_unapproved",
            "Require a waiver only after an approved version is the current one for this event.",
          );
        }
        const version = await tx.volunteerWaiverVersion.findFirst({
          where: { id: versionId, eventId: id.value },
        });
        if (!version?.approvedAt) {
          return volunteerProgramFailure(
            "waiver_unapproved",
            "Require a waiver only after an approved version is the current one for this event.",
          );
        }
      }
      const data = {
        enabled: parsed.value.enabled,
        signupOpen: parsed.value.signupOpen,
        deadline: parsed.value.deadline,
        intro: parsed.value.intro,
        eligibility: parsed.value.eligibility,
        interests: parsed.value.interests as Prisma.InputJsonValue,
        benefits: parsed.value.benefits as Prisma.InputJsonValue,
        waiverRequired: parsed.value.waiverRequired,
      };
      if (existing) {
        await tx.volunteerProgram.update({ where: { eventId: id.value }, data });
      } else {
        await tx.volunteerProgram.create({ data: { eventId: id.value, ...data } });
      }
      const stored = await loadStoredProgram(tx, id.value);
      if (!stored.ok || !stored.value) {
        return volunteerProgramFailure("config_invalid", "Saved volunteer program could not be read back.");
      }
      const versions = await listVersions(tx, id.value);
      return {
        ok: true,
        value: { ...stored.value, persisted: true, versions: versions.map(versionDto) },
      };
    });
}

export async function createVolunteerWaiverDraft(
  eventId: string,
  input: unknown,
  actor: ServerOwnedActor,
  options?: VolunteerProgramServiceOptions,
): Promise<VolunteerProgramResult<OrganizerWaiverVersion>> {
  void options;
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const attribution = parseActor(actor);
  if (!attribution.ok) return attribution;
  const parsed = parseWaiverDraftText(input);
  if (!parsed.ok) return parsed;
  const textSha256 = sha256Text(parsed.value.text);
  try {
    return await run(async (tx) => {
      const event = await loadEvent(tx, id.value);
      if (!event) return volunteerProgramFailure("not_found", "Event not found.");
      const latest = await tx.volunteerWaiverVersion.findFirst({
        where: { eventId: id.value },
        orderBy: { version: "desc" },
      });
      const created = await tx.volunteerWaiverVersion.create({
        data: {
          eventId: id.value,
          version: (latest?.version ?? 0) + 1,
          text: parsed.value.text,
          textSha256,
          createdById: attribution.value.id,
        },
      });
      return { ok: true, value: versionDto(created) };
    });
  } catch (error) {
    if (isWaiverVersionNumberUniqueViolation(error)) {
      return volunteerProgramFailure(
        "conflict",
        "A waiver version was saved at the same time. Retry the draft.",
      );
    }
    throw error;
  }
}

export async function approveVolunteerWaiverVersion(
  eventId: string,
  versionId: string,
  actor: ServerOwnedActor,
  options?: VolunteerProgramServiceOptions,
): Promise<VolunteerProgramResult<OrganizerWaiverVersion>> {
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const version = parseRecordId(versionId, "Waiver version id");
  if (!version.ok) return version;
  const attribution = parseActor(actor);
  if (!attribution.ok) return attribution;
  const now = clock(options);
  return run(async (tx) => {
    const event = await loadEvent(tx, id.value);
    if (!event) return volunteerProgramFailure("not_found", "Event not found.");
    const existing = await tx.volunteerWaiverVersion.findFirst({
      where: { id: version.value, eventId: id.value },
    });
    if (!existing) {
      return volunteerProgramFailure("not_found", "Waiver version not found for this event.");
    }
    if (existing.approvedAt) {
      return { ok: true, value: versionDto(existing) };
    }
    await tx.volunteerWaiverVersion.updateMany({
      where: { id: version.value, eventId: id.value, approvedAt: null },
      data: { approvedAt: now, approvedById: attribution.value.id },
    });
    const saved = await tx.volunteerWaiverVersion.findFirst({
      where: { id: version.value, eventId: id.value },
    });
    if (!saved) {
      return volunteerProgramFailure("not_found", "Waiver version not found for this event.");
    }
    return { ok: true, value: versionDto(saved) };
  });
}

export async function selectCurrentVolunteerWaiverVersion(
  eventId: string,
  versionId: string,
  actor: ServerOwnedActor,
  options?: VolunteerProgramServiceOptions,
): Promise<VolunteerProgramResult<OrganizerVolunteerProgram>> {
  void options;
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const version = parseRecordId(versionId, "Waiver version id");
  if (!version.ok) return version;
  const attribution = parseActor(actor);
  if (!attribution.ok) return attribution;
  return run(async (tx) => {
    const event = await loadEvent(tx, id.value);
    if (!event) return volunteerProgramFailure("not_found", "Event not found.");
    const waiver = await tx.volunteerWaiverVersion.findFirst({
      where: { id: version.value, eventId: id.value },
    });
    if (!waiver) {
      return volunteerProgramFailure("not_found", "Waiver version not found for this event.");
    }
    if (!waiver.approvedAt) {
      return volunteerProgramFailure(
        "waiver_unapproved",
        "Select a waiver version only after it has been approved.",
      );
    }
    const program = await tx.volunteerProgram.findUnique({ where: { eventId: id.value } });
    if (!program) {
      return volunteerProgramFailure(
        "not_found",
        "Save the volunteer program before selecting the current waiver.",
      );
    }
    await tx.volunteerProgram.update({
      where: { eventId: id.value },
      data: { currentWaiverVersionId: waiver.id },
    });
    const stored = await loadStoredProgram(tx, id.value);
    if (!stored.ok || !stored.value) {
      return volunteerProgramFailure("config_invalid", "Volunteer program could not be read back.");
    }
    const versions = await listVersions(tx, id.value);
    return {
      ok: true,
      value: { ...stored.value, persisted: true, versions: versions.map(versionDto) },
    };
  });
}

export async function submitVolunteerApplication(
  eventId: string,
  input: unknown,
  options?: VolunteerProgramServiceOptions,
): Promise<VolunteerProgramResult<PublicApplicationAccepted>> {
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const parsed = parsePublicVolunteerApplication(input);
  if (!parsed.ok) return parsed;
  const now = clock(options);
  try {
    return await run(async (tx) => {
      const event = await loadEvent(tx, id.value);
      if (!event) return volunteerProgramFailure("not_found", "Event not found.");
      const program = await loadStoredProgram(tx, id.value);
      if (!program.ok) return program;
      const waiver = await loadCurrentWaiver(tx, id.value, program.value);
      const decision = evaluateVolunteerApplication({
        program: program.value,
        waiver,
        application: parsed.value,
        now,
      });
      if (!decision.ok) return decision;
      const existing = await tx.volunteerProfile.findFirst({
        where: { eventId: id.value, emailNormalized: parsed.value.email },
        select: { id: true },
      });
      if (existing) {
        return { ok: true, value: PUBLIC_APPLICATION_ACCEPTED };
      }
      const profile = await tx.volunteerProfile.create({
        data: {
          eventId: id.value,
          emailNormalized: parsed.value.email,
          email: parsed.value.email,
          name: parsed.value.name,
          phone: parsed.value.phone,
          interests: parsed.value.interests,
          availability: parsed.value.availability,
          skills: parsed.value.skills,
          otherHelp: parsed.value.otherHelp,
          internalNotes: "",
          status: "INTERESTED",
        },
      });
      for (const grant of decision.value.grants) {
        await tx.volunteerBenefitGrant.create({
          data: {
            profileId: profile.id,
            benefitKey: grant.benefitKey,
            labelSnapshot: grant.labelSnapshot,
            conditionsSnapshot: grant.conditionsSnapshot,
            status: "PENDING",
          },
        });
      }
      if (decision.value.acceptance) {
        const acceptance = decision.value.acceptance;
        await tx.volunteerWaiverAcceptance.create({
          data: {
            eventId: id.value,
            profileId: profile.id,
            waiverVersionId: acceptance.waiverVersionId,
            textSnapshot: acceptance.text,
            textSha256: sha256Text(acceptance.text),
            typedName: acceptance.typedName,
            acceptedAt: now,
          },
        });
      }
      return { ok: true, value: PUBLIC_APPLICATION_ACCEPTED };
    });
  } catch (error) {
    if (isVolunteerProfileEmailUniqueViolation(error)) {
      return { ok: true, value: PUBLIC_APPLICATION_ACCEPTED };
    }
    throw error;
  }
}

export async function listVolunteerRoster(
  eventId: string,
  query: unknown,
  actor: ServerOwnedActor,
): Promise<VolunteerProgramResult<VolunteerRosterPage>> {
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const attribution = parseActor(actor);
  if (!attribution.ok) return attribution;
  const parsed = parseVolunteerRosterQuery(query);
  if (!parsed.ok) return parsed;
  return run(async (tx) => {
    const event = await loadEvent(tx, id.value);
    if (!event) return volunteerProgramFailure("not_found", "Event not found.");
    const where = rosterWhere(id.value, parsed.value);
    const total = await tx.volunteerProfile.count({ where });
    const rows = await tx.volunteerProfile.findMany({
      where,
      orderBy: ROSTER_ORDER,
      skip: parsed.value.skip,
      take: parsed.value.pageSize,
    });
    return {
      ok: true,
      value: {
        page: parsed.value.page,
        pageSize: parsed.value.pageSize,
        total,
        profiles: rows.map((profile) => ({
          id: profile.id,
          eventId: profile.eventId,
          name: profile.name,
          email: profile.email,
          phone: profile.phone,
          interests: profile.interests,
          availability: profile.availability,
          skills: profile.skills,
          otherHelp: profile.otherHelp,
          status: profile.status,
          statusUpdatedAt: profile.statusUpdatedAt ? profile.statusUpdatedAt.toISOString() : null,
          statusUpdatedById: profile.statusUpdatedById,
          createdAt: profile.createdAt.toISOString(),
          updatedAt: profile.updatedAt.toISOString(),
        })),
      },
    };
  });
}

export async function getOrganizerVolunteerProfile(
  eventId: string,
  profileId: string,
  actor: ServerOwnedActor,
): Promise<VolunteerProgramResult<OrganizerVolunteerProfile>> {
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const profileIdResult = parseRecordId(profileId, "Profile id");
  if (!profileIdResult.ok) return profileIdResult;
  const attribution = parseActor(actor);
  if (!attribution.ok) return attribution;
  return run(async (tx) => {
    const profile = await requireProfile(tx, id.value, profileIdResult.value);
    if (!profile.ok) return profile;
    return { ok: true, value: await profileDetail(tx, profile.value) };
  });
}

export async function updateOrganizerVolunteerProfile(
  eventId: string,
  profileId: string,
  input: unknown,
  actor: ServerOwnedActor,
): Promise<VolunteerProgramResult<OrganizerVolunteerProfile>> {
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const profileIdResult = parseRecordId(profileId, "Profile id");
  if (!profileIdResult.ok) return profileIdResult;
  const attribution = parseActor(actor);
  if (!attribution.ok) return attribution;
  const parsed = parseVolunteerProfilePatch(input);
  if (!parsed.ok) return parsed;
  try {
    return await run(async (tx) => {
      const profile = await requireProfile(tx, id.value, profileIdResult.value);
      if (!profile.ok) return profile;
      const program = await loadStoredProgram(tx, id.value);
      if (!program.ok || !program.value) {
        return volunteerProgramFailure("config_invalid", "Volunteer program configuration is missing.");
      }
      const nextOtherHelp = parsed.value.otherHelp ?? profile.value.otherHelp;
      let nextInterests = profile.value.interests;
      if (parsed.value.interests) {
        const resolved = resolveOrganizerInterests(
          program.value,
          parsed.value.interests,
          nextOtherHelp,
        );
        if (!resolved.ok) return resolved;
        nextInterests = resolved.value;
      } else if (
        profile.value.interests.includes("other") &&
        parsed.value.otherHelp !== undefined &&
        nextOtherHelp.trim().length < 1
      ) {
        return volunteerProgramFailure(
          "other_required",
          "Tell us how you would like to help when you choose Other.",
        );
      }
      const nameChanging =
        parsed.value.name !== undefined && parsed.value.name !== profile.value.name;
      const emailChanging =
        parsed.value.email !== undefined &&
        parsed.value.email !== profile.value.emailNormalized;
      if (nameChanging || emailChanging) {
        const acceptances = await tx.volunteerWaiverAcceptance.count({
          where: { profileId: profile.value.id, eventId: id.value },
        });
        if (acceptances > 0) {
          return volunteerProgramFailure(
            "identity_locked",
            "Name and email cannot change after a waiver acceptance is on file.",
          );
        }
      }
      const data: Prisma.VolunteerProfileUpdateInput = {};
      if (parsed.value.name !== undefined) data.name = parsed.value.name;
      if (parsed.value.email !== undefined) {
        data.email = parsed.value.email;
        data.emailNormalized = parsed.value.email;
      }
      if (parsed.value.phone !== undefined) data.phone = parsed.value.phone;
      if (parsed.value.interests) data.interests = nextInterests;
      if (parsed.value.availability !== undefined) data.availability = parsed.value.availability;
      if (parsed.value.skills !== undefined) data.skills = parsed.value.skills;
      if (parsed.value.otherHelp !== undefined) data.otherHelp = parsed.value.otherHelp;
      if (parsed.value.internalNotes !== undefined) data.internalNotes = parsed.value.internalNotes;
      const updated = await tx.volunteerProfile.update({
        where: { id_eventId: { id: profile.value.id, eventId: id.value } },
        data,
      });
      return { ok: true, value: await profileDetail(tx, updated) };
    });
  } catch (error) {
    if (isVolunteerProfileEmailUniqueViolation(error)) {
      return volunteerProgramFailure("email_in_use", EMAIL_IN_USE_MESSAGE);
    }
    throw error;
  }
}

export async function setVolunteerProfileStatus(
  eventId: string,
  profileId: string,
  status: unknown,
  actor: ServerOwnedActor,
  options?: VolunteerProgramServiceOptions,
): Promise<VolunteerProgramResult<OrganizerVolunteerProfile>> {
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const profileIdResult = parseRecordId(profileId, "Profile id");
  if (!profileIdResult.ok) return profileIdResult;
  const attribution = parseActor(actor);
  if (!attribution.ok) return attribution;
  const parsed = parseVolunteerProfileStatus(status);
  if (!parsed.ok) return parsed;
  const now = clock(options);
  return run(async (tx) => {
    const profile = await requireProfile(tx, id.value, profileIdResult.value);
    if (!profile.ok) return profile;
    const updated = await tx.volunteerProfile.update({
      where: { id_eventId: { id: profile.value.id, eventId: id.value } },
      data: {
        status: parsed.value,
        statusUpdatedAt: now,
        statusUpdatedById: attribution.value.id,
      },
    });
    return { ok: true, value: await profileDetail(tx, updated) };
  });
}

export async function grantVolunteerBenefit(
  eventId: string,
  profileId: string,
  benefitKey: unknown,
  actor: ServerOwnedActor,
): Promise<VolunteerProgramResult<OrganizerBenefitGrant>> {
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const profileIdResult = parseRecordId(profileId, "Profile id");
  if (!profileIdResult.ok) return profileIdResult;
  const attribution = parseActor(actor);
  if (!attribution.ok) return attribution;
  if (typeof benefitKey !== "string" || !/^[a-z0-9-]{1,64}$/.test(benefitKey)) {
    return volunteerProgramFailure("benefit_unavailable", "That benefit is not an enabled option.");
  }
  try {
    return await run(async (tx) => {
      const profile = await requireProfile(tx, id.value, profileIdResult.value);
      if (!profile.ok) return profile;
      const existing = await tx.volunteerBenefitGrant.findUnique({
        where: {
          profileId_benefitKey: { profileId: profile.value.id, benefitKey },
        },
      });
      if (existing) return { ok: true, value: grantDto(existing) };
      const program = await loadStoredProgram(tx, id.value);
      if (!program.ok || !program.value) {
        return volunteerProgramFailure("config_invalid", "Volunteer program configuration is missing.");
      }
      const benefit = program.value.benefits.find((item) => item.id === benefitKey);
      if (!benefit || !benefit.enabled) {
        return volunteerProgramFailure("benefit_unavailable", "That benefit is not an enabled option.");
      }
      const created = await tx.volunteerBenefitGrant.create({
        data: {
          profileId: profile.value.id,
          benefitKey: benefit.id,
          labelSnapshot: benefit.label,
          conditionsSnapshot: benefit.conditions,
          status: "PENDING",
        },
      });
      return { ok: true, value: grantDto(created) };
    });
  } catch (error) {
    if (!isBenefitGrantUniqueViolation(error)) throw error;
    return run(async (tx) => {
      const profile = await requireProfile(tx, id.value, profileIdResult.value);
      if (!profile.ok) return profile;
      const existing = await tx.volunteerBenefitGrant.findUnique({
        where: {
          profileId_benefitKey: { profileId: profile.value.id, benefitKey },
        },
      });
      if (!existing) {
        return volunteerProgramFailure("conflict", "The benefit grant could not be saved. Retry.");
      }
      return { ok: true, value: grantDto(existing) };
    });
  }
}

export async function setVolunteerBenefitStatus(
  eventId: string,
  profileId: string,
  benefitKey: unknown,
  status: unknown,
  actor: ServerOwnedActor,
  options?: VolunteerProgramServiceOptions,
): Promise<VolunteerProgramResult<OrganizerBenefitGrant>> {
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const profileIdResult = parseRecordId(profileId, "Profile id");
  if (!profileIdResult.ok) return profileIdResult;
  const attribution = parseActor(actor);
  if (!attribution.ok) return attribution;
  const parsed = parseVolunteerBenefitStatus(status);
  if (!parsed.ok) return parsed;
  if (typeof benefitKey !== "string" || !/^[a-z0-9-]{1,64}$/.test(benefitKey)) {
    return volunteerProgramFailure("not_found", "Benefit grant not found for this profile.");
  }
  const now = clock(options);
  return run(async (tx) => {
    const profile = await requireProfile(tx, id.value, profileIdResult.value);
    if (!profile.ok) return profile;
    const grant = await tx.volunteerBenefitGrant.findUnique({
      where: { profileId_benefitKey: { profileId: profile.value.id, benefitKey } },
    });
    if (!grant) {
      return volunteerProgramFailure("not_found", "Benefit grant not found for this profile.");
    }
    if (grant.status === parsed.value) return { ok: true, value: grantDto(grant) };
    const data: Prisma.VolunteerBenefitGrantUpdateInput =
      parsed.value === "FULFILLED"
        ? { status: "FULFILLED", fulfilledAt: now, fulfilledById: attribution.value.id }
        : { status: "PENDING", fulfilledAt: null, fulfilledById: null };
    const updated = await tx.volunteerBenefitGrant.update({
      where: { id: grant.id },
      data,
    });
    return { ok: true, value: grantDto(updated) };
  });
}

export async function exportVolunteerRoster(
  eventId: string,
  query: unknown,
  actor: ServerOwnedActor,
  options?: VolunteerProgramServiceOptions,
): Promise<VolunteerProgramResult<{ csv: string; rowCount: number }>> {
  const id = parseRecordId(eventId, "Event id");
  if (!id.ok) return id;
  const attribution = parseActor(actor);
  if (!attribution.ok) return attribution;
  const parsed = parseVolunteerRosterQuery(query);
  if (!parsed.ok) return parsed;
  const now = clock(options);
  return run(async (tx) => {
    const event = await loadEvent(tx, id.value);
    if (!event) return volunteerProgramFailure("not_found", "Event not found.");
    const program = await loadStoredProgram(tx, id.value);
    if (!program.ok) return program;
    const labels = new Map(
      (program.value?.interests ?? []).map((interest) => [interest.id, interest.label]),
    );
    const where = rosterWhere(id.value, parsed.value);
    const rows = await tx.volunteerProfile.findMany({
      where,
      orderBy: ROSTER_ORDER,
      take: VOLUNTEER_PROGRAM_LIMITS.exportMax + 1,
    });
    if (rows.length > VOLUNTEER_PROGRAM_LIMITS.exportMax) {
      return volunteerProgramFailure(
        "export_limit",
        `Roster export is limited to ${VOLUNTEER_PROGRAM_LIMITS.exportMax} rows. Narrow the filters and try again.`,
      );
    }
    const csvRows: VolunteerRosterCsvRow[] = rows.map((profile) => ({
      id: profile.id,
      name: profile.name,
      email: profile.email,
      phone: profile.phone ?? "",
      status: profile.status,
      interests: profile.interests
        .map((interestId) => labels.get(interestId) ?? interestId)
        .join("; "),
      availability: profile.availability,
      skills: profile.skills,
      otherHelp: profile.otherHelp,
      createdAt: profile.createdAt.toISOString(),
    }));
    return {
      ok: true,
      value: { csv: volunteerRosterToCsv(csvRows, now), rowCount: csvRows.length },
    };
  });
}
