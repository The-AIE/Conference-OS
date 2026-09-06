/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createHash } from "node:crypto";

export const EXPECTED_MANIFEST_ROWS = 57;
export const MANIFEST_ID = "ata-2026-recordings-v1";
export const EVENT_SLUG = "all-things-ai-2026";
export const SOURCE_COMMIT = "83c7701b501321ef80ba9025de68cc9b56d2eb1a";
export const SOURCE_BLOB = "404ce215481988608d4a0a00d6a025024f98359e";
export const RECEIPT_KIND = "ata-2026-recording-import";

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const SESSION_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ALLOWED_SESSION_TYPES = new Set([
  "TALK",
  "KEYNOTE",
  "PANEL",
  "LIGHTNING",
  "NETWORKING",
]);

export class RehearsalRollback extends Error {
  constructor() {
    super("ATA 2026 recording rehearsal rollback");
    this.name = "RehearsalRollback";
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringValue(value) {
  return typeof value === "string" ? value : "";
}

function sortedUnique(values) {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

export function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort((a, b) => a.localeCompare(b))
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function manifestSha256(manifest) {
  return createHash("sha256").update(canonicalJson(manifest)).digest("hex");
}

/**
 * Accept only YouTube watch/embed URLs over HTTPS, then reduce either form
 * to the same immutable ID plus canonical URLs. Userinfo, ports, fragments,
 * path suffixes, and non-video query parameters fail closed.
 */
export function normalizeYoutubeUrl(raw) {
  if (typeof raw !== "string" || raw !== raw.trim() || !raw) {
    throw new Error("recording URL must be a nonblank trimmed string");
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("recording URL is not a valid URL");
  }
  if (url.protocol !== "https:") {
    throw new Error("recording URL must use HTTPS");
  }
  if (url.username || url.password || url.port || url.hash) {
    throw new Error("recording URL contains forbidden authority or fragment data");
  }
  const hostname = url.hostname.toLowerCase();
  if (hostname !== "youtube.com" && hostname !== "www.youtube.com") {
    throw new Error("recording URL must use youtube.com");
  }

  let youtubeId = "";
  let form = "";
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length === 2 && parts[0] === "embed" && url.search === "") {
    youtubeId = parts[1] ?? "";
    form = "embed";
  } else if (
    url.pathname === "/watch" &&
    [...url.searchParams.keys()].every((key) => key === "v") &&
    url.searchParams.getAll("v").length === 1
  ) {
    youtubeId = url.searchParams.get("v") ?? "";
    form = "watch";
  } else {
    throw new Error("recording URL must be a canonical YouTube embed or watch URL");
  }
  if (!YOUTUBE_ID_RE.test(youtubeId)) {
    throw new Error("recording URL has an invalid YouTube ID");
  }

  return {
    youtubeId,
    form,
    canonicalEmbedUrl: `https://www.youtube.com/embed/${youtubeId}`,
    canonicalWatchUrl: `https://www.youtube.com/watch?v=${youtubeId}`,
  };
}

function duplicateValues(rows, field) {
  const byValue = new Map();
  for (const row of rows) {
    const value = stringValue(row?.[field]);
    const bucket = byValue.get(value) ?? [];
    bucket.push(stringValue(row?.sessionSlug));
    byValue.set(value, bucket);
  }
  return [...byValue.entries()]
    .filter(([value, sessionSlugs]) => value && sessionSlugs.length > 1)
    .map(([value, sessionSlugs]) => ({
      value,
      sessionSlugs: sortedUnique(sessionSlugs),
    }))
    .sort((a, b) => a.value.localeCompare(b.value));
}

function computedYoutubeConflicts(rows) {
  return duplicateValues(rows, "youtubeId").map((duplicate) => ({
    kind: "duplicate-youtube-id",
    youtubeId: duplicate.value,
    sessionSlugs: duplicate.sessionSlugs,
    resolution: "unresolved; retain both source rows and prohibit apply",
  }));
}

export function validateManifest(
  manifest,
  { expectedRows = EXPECTED_MANIFEST_ROWS } = {},
) {
  const errors = [];
  const unsupported = [];
  if (!isRecord(manifest)) {
    return {
      valid: false,
      applyEligible: false,
      errors: ["manifest must be an object"],
      unsupported,
      conflicts: [],
      rows: [],
    };
  }
  if (manifest.schemaVersion !== 1) errors.push("schemaVersion must equal 1");
  if (manifest.manifestId !== MANIFEST_ID) errors.push(`manifestId must equal ${MANIFEST_ID}`);
  if (manifest.eventSlug !== EVENT_SLUG) errors.push(`eventSlug must equal ${EVENT_SLUG}`);
  if (manifest.source?.commit !== SOURCE_COMMIT) errors.push("source.commit does not match the approved commit");
  if (manifest.source?.blob !== SOURCE_BLOB) errors.push("source.blob does not match the approved blob");
  if (!Array.isArray(manifest.unsupported)) errors.push("unsupported must be an array");
  if (!Array.isArray(manifest.conflicts)) errors.push("conflicts must be an array");

  const rows = Array.isArray(manifest.rows) ? manifest.rows : [];
  if (!Array.isArray(manifest.rows)) errors.push("rows must be an array");
  if (rows.length !== expectedRows) errors.push(`rows must contain exactly ${expectedRows} records`);

  rows.forEach((row, index) => {
    const label = `rows[${index}]`;
    if (!isRecord(row)) {
      errors.push(`${label} must be an object`);
      return;
    }
    if (row.eventSlug !== EVENT_SLUG) errors.push(`${label}.eventSlug must equal ${EVENT_SLUG}`);
    if (!SESSION_SLUG_RE.test(stringValue(row.sessionSlug))) errors.push(`${label}.sessionSlug is invalid`);
    if (typeof row.title !== "string" || !row.title.trim() || row.title !== row.title.trim()) {
      errors.push(`${label}.title must be a nonblank trimmed string`);
    }
    if (!ALLOWED_SESSION_TYPES.has(row.sessionType)) errors.push(`${label}.sessionType is unsupported`);
    if (typeof row.track !== "string" || !row.track.trim() || row.track !== row.track.trim()) {
      errors.push(`${label}.track must be a nonblank trimmed string`);
    }
    if (row.sourceCommit !== SOURCE_COMMIT || row.sourceBlob !== SOURCE_BLOB) {
      errors.push(`${label} source provenance does not match the approved commit/blob`);
    }
    try {
      const normalized = normalizeYoutubeUrl(row.sourceRecordingUrl);
      if (normalized.form !== "embed" || row.sourceRecordingUrl !== normalized.canonicalEmbedUrl) {
        errors.push(`${label}.sourceRecordingUrl must be the canonical embed URL`);
      }
      if (row.youtubeId !== normalized.youtubeId) errors.push(`${label}.youtubeId does not match the URL`);
      if (row.canonicalEmbedUrl !== normalized.canonicalEmbedUrl) errors.push(`${label}.canonicalEmbedUrl does not match the URL`);
      if (row.canonicalWatchUrl !== normalized.canonicalWatchUrl) errors.push(`${label}.canonicalWatchUrl does not match the URL`);
    } catch (error) {
      errors.push(`${label}.sourceRecordingUrl: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  for (const duplicate of duplicateValues(rows, "sessionSlug")) {
    errors.push(`duplicate session slug ${duplicate.value}`);
  }
  const conflicts = computedYoutubeConflicts(rows);
  const declaredConflicts = Array.isArray(manifest.conflicts) ? manifest.conflicts : [];
  if (canonicalJson(declaredConflicts) !== canonicalJson(conflicts)) {
    errors.push("declared conflicts do not exactly match computed conflicts");
  }
  if (Array.isArray(manifest.unsupported)) unsupported.push(...manifest.unsupported);

  return {
    valid: errors.length === 0,
    applyEligible: errors.length === 0 && unsupported.length === 0 && conflicts.length === 0,
    errors,
    unsupported,
    conflicts,
    rows,
  };
}

export async function readTargetSnapshot(db, manifest) {
  const event = await db.event.findUnique({
    where: { slug: manifest.eventSlug },
    select: { id: true, slug: true },
  });
  if (!event) return { event: null, sessions: [] };
  const sessionSlugs = sortedUnique(manifest.rows.map((row) => row.sessionSlug));
  const sessions = await db.session.findMany({
    where: { eventId: event.id, slug: { in: sessionSlugs } },
    select: {
      id: true,
      eventId: true,
      slug: true,
      title: true,
      sessionType: true,
      recordingUrl: true,
      track: { select: { name: true } },
    },
  });
  return { event, sessions };
}

function publicRow(row) {
  return {
    eventSlug: row.eventSlug,
    sessionSlug: row.sessionSlug,
    title: row.title,
    sessionType: row.sessionType,
    track: row.track,
    recordingUrl: row.canonicalEmbedUrl,
    youtubeId: row.youtubeId,
  };
}

function metadataDrift(row, target) {
  const fields = [];
  if (target.title !== row.title) fields.push("title");
  if (target.sessionType !== row.sessionType) fields.push("sessionType");
  if ((target.track?.name ?? null) !== row.track) fields.push("track");
  return fields;
}

export function planRecordingImport(manifest, snapshot) {
  const creates = [];
  const exactNoops = [];
  const missingTargets = [];
  const drift = [];
  const targetBySlug = new Map();
  for (const target of snapshot.sessions ?? []) {
    if (typeof target.slug !== "string") continue;
    const bucket = targetBySlug.get(target.slug) ?? [];
    bucket.push(target);
    targetBySlug.set(target.slug, bucket);
  }

  for (const row of manifest.rows) {
    const targets = targetBySlug.get(row.sessionSlug) ?? [];
    if (!snapshot.event || targets.length === 0) {
      missingTargets.push({
        ...publicRow(row),
        reason: snapshot.event ? "session-missing" : "event-missing",
      });
      continue;
    }
    if (targets.length !== 1) {
      drift.push({ ...publicRow(row), reasons: ["duplicate-target-slug"] });
      continue;
    }

    const target = targets[0];
    const reasons = metadataDrift(row, target);
    const targetUrl = target.recordingUrl;
    if (targetUrl == null || (typeof targetUrl === "string" && targetUrl.trim() === "")) {
      if (reasons.length > 0) {
        drift.push({ ...publicRow(row), reasons });
      } else {
        creates.push({
          ...publicRow(row),
          targetId: target.id,
          targetEventId: target.eventId,
          expectedRecordingUrl: targetUrl,
        });
      }
      continue;
    }

    let normalizedTarget;
    try {
      normalizedTarget = normalizeYoutubeUrl(targetUrl);
    } catch {
      reasons.push("target-recording-url-invalid");
    }
    if (normalizedTarget && normalizedTarget.youtubeId !== row.youtubeId) {
      reasons.push("recording-youtube-id");
    }
    if (reasons.length > 0) {
      drift.push({ ...publicRow(row), reasons: sortedUnique(reasons) });
    } else {
      exactNoops.push({ ...publicRow(row), targetUrlForm: normalizedTarget.form });
    }
  }

  return {
    creates,
    exactNoops,
    missingTargets,
    drift,
    targetSessionCount: snapshot.sessions?.length ?? 0,
  };
}

function applyBlockers(validation, plan) {
  const blockers = [];
  if (!validation.valid) blockers.push("manifest-validation-errors");
  if (validation.unsupported.length > 0) blockers.push("unsupported-source-rows");
  if (validation.conflicts.length > 0) blockers.push("manifest-conflicts");
  if (plan.missingTargets.length > 0) blockers.push("missing-targets");
  if (plan.drift.length > 0) blockers.push("target-drift");
  return blockers;
}

function receiptFor({ manifest, validation, plan, mode, writesCommitted = 0, rolledBack = false }) {
  const blockers = applyBlockers(validation, plan);
  const manifestRows = Array.isArray(manifest?.rows) ? manifest.rows : [];
  const manifestSource = isRecord(manifest?.source) ? manifest.source : {};
  return {
    schemaVersion: 1,
    kind: RECEIPT_KIND,
    mode,
    target: "supplied-nonproduction",
    manifest: {
      id: stringValue(manifest?.manifestId) || "invalid",
      sha256: manifestSha256(manifest),
      rows: manifestRows.length,
      sourceCommit: stringValue(manifestSource.commit) || null,
      sourceBlob: stringValue(manifestSource.blob) || null,
    },
    validation: {
      valid: validation.valid,
      applyEligible: validation.applyEligible,
      errors: validation.errors,
      unsupported: validation.unsupported,
      conflicts: validation.conflicts,
    },
    summary: {
      creates: plan.creates.length,
      exactNoops: plan.exactNoops.length,
      missingTargets: plan.missingTargets.length,
      drift: plan.drift.length,
    },
    creates: plan.creates.map(({ targetId: _id, targetEventId: _eventId, expectedRecordingUrl: _expected, ...row }) => row),
    exactNoops: plan.exactNoops,
    missingTargets: plan.missingTargets,
    drift: plan.drift,
    applyBlockedBy: blockers,
    writesAttempted: mode === "dry-run" ? 0 : plan.creates.length,
    writesCommitted,
    rolledBack,
    productionAuthorized: false,
  };
}

function assertPlanWritable(validation, plan) {
  const blockers = applyBlockers(validation, plan);
  if (blockers.length > 0) {
    throw new Error(`recording import apply refused: ${blockers.join(", ")}`);
  }
}

function recordingsById(snapshot) {
  const recordings = [];
  const seenIds = new Set();
  for (const row of snapshot.sessions ?? []) {
    const id = row?.id;
    if (typeof id !== "string" || !id.trim()) {
      throw new Error("recording import rehearsal snapshot has an invalid session id");
    }
    if (seenIds.has(id)) {
      throw new Error(`recording import rehearsal snapshot has duplicate session id ${id}`);
    }
    seenIds.add(id);
    recordings.push([id, row.recordingUrl ?? null]);
  }
  return recordings.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
}

export async function runRecordingImport(db, manifest, options = {}) {
  const mode = options.mode ?? "dry-run";
  if (!new Set(["dry-run", "apply", "rehearsal"]).has(mode)) {
    throw new Error(`unsupported import mode ${mode}`);
  }
  const validation = validateManifest(manifest, {
    expectedRows: options.expectedRows ?? EXPECTED_MANIFEST_ROWS,
  });
  if (!validation.valid) {
    const emptyPlan = { creates: [], exactNoops: [], missingTargets: [], drift: [], targetSessionCount: 0 };
    return receiptFor({ manifest, validation, plan: emptyPlan, mode });
  }

  const before = await readTargetSnapshot(db, manifest);
  const plan = planRecordingImport(manifest, before);
  if (mode === "dry-run") return receiptFor({ manifest, validation, plan, mode });
  assertPlanWritable(validation, plan);
  const beforeRecordings = mode === "rehearsal" ? recordingsById(before) : null;

  let rehearsedWrites = 0;
  try {
    await db.$transaction(async (tx) => {
      const current = await readTargetSnapshot(tx, manifest);
      const currentPlan = planRecordingImport(manifest, current);
      assertPlanWritable(validation, currentPlan);
      if (canonicalJson(currentPlan) !== canonicalJson(plan)) {
        throw new Error("recording import apply refused: target changed after dry-run snapshot");
      }
      for (const candidate of currentPlan.creates) {
        const result = await tx.session.updateMany({
          where: {
            id: candidate.targetId,
            eventId: candidate.targetEventId,
            recordingUrl: candidate.expectedRecordingUrl,
          },
          data: { recordingUrl: candidate.recordingUrl },
        });
        if (result.count !== 1) {
          throw new Error(`recording import apply refused: stale target ${candidate.sessionSlug}`);
        }
        rehearsedWrites += 1;
        if (options.afterWrite) await options.afterWrite(candidate, rehearsedWrites);
      }
      if (mode === "rehearsal") throw new RehearsalRollback();
    });
  } catch (error) {
    if (!(mode === "rehearsal" && error instanceof RehearsalRollback)) throw error;
  }

  if (mode === "rehearsal") {
    const after = await readTargetSnapshot(db, manifest);
    if (canonicalJson(beforeRecordings) !== canonicalJson(recordingsById(after))) {
      throw new Error("recording import rehearsal rollback verification failed");
    }
    return receiptFor({ manifest, validation, plan, mode, writesCommitted: 0, rolledBack: true });
  }

  return receiptFor({
    manifest,
    validation,
    plan,
    mode,
    writesCommitted: rehearsedWrites,
    rolledBack: false,
  });
}
