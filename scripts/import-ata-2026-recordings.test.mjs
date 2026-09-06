/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { PRODUCTION_DATABASE_HOST_MARKER } from "./database-env-guard.mjs";
import {
  EVENT_SLUG,
  MANIFEST_ID,
  SOURCE_BLOB,
  SOURCE_COMMIT,
  manifestSha256,
  normalizeYoutubeUrl,
  planRecordingImport,
  runRecordingImport,
  validateManifest,
} from "./lib/ata-2026-recording-import.mjs";
import {
  assertNonproductionTarget,
  parseArgs,
} from "./import-ata-2026-recordings.mjs";

const manifest = JSON.parse(
  fs.readFileSync(new URL("../prisma/import-data/ata-2026-recordings.json", import.meta.url), "utf8"),
);
const sourceRows = JSON.parse(
  fs.readFileSync(new URL("../prisma/seed-data/sessions-2026.json", import.meta.url), "utf8"),
);

function row(sessionSlug, youtubeId, overrides = {}) {
  return {
    eventSlug: EVENT_SLUG,
    sessionSlug,
    title: `Title for ${sessionSlug}`,
    sessionType: "TALK",
    track: "AI Builders",
    sourceRecordingUrl: `https://www.youtube.com/embed/${youtubeId}`,
    youtubeId,
    canonicalEmbedUrl: `https://www.youtube.com/embed/${youtubeId}`,
    canonicalWatchUrl: `https://www.youtube.com/watch?v=${youtubeId}`,
    sourceCommit: SOURCE_COMMIT,
    sourceBlob: SOURCE_BLOB,
    ...overrides,
  };
}

function syntheticManifest(rows) {
  return {
    schemaVersion: 1,
    manifestId: MANIFEST_ID,
    eventSlug: EVENT_SLUG,
    source: { commit: SOURCE_COMMIT, blob: SOURCE_BLOB },
    unsupported: [],
    conflicts: [],
    rows,
  };
}

function target(rowValue, overrides = {}) {
  return {
    id: `target-${rowValue.sessionSlug}`,
    eventId: "event-2026",
    slug: rowValue.sessionSlug,
    title: rowValue.title,
    sessionType: rowValue.sessionType,
    recordingUrl: null,
    track: { name: rowValue.track },
    ...overrides,
  };
}

function fakeDb(initialSessions, { hasEvent = true } = {}) {
  let rows = structuredClone(initialSessions);
  let transactionCalls = 0;
  let updateCalls = 0;

  const clientFor = (getRows) => ({
    event: {
      findUnique: async ({ where }) =>
        hasEvent && where.slug === EVENT_SLUG
          ? { id: "event-2026", slug: EVENT_SLUG }
          : null,
    },
    session: {
      findMany: async ({ where }) =>
        structuredClone(
          getRows().filter(
            (candidate) =>
              candidate.eventId === where.eventId &&
              where.slug.in.includes(candidate.slug),
          ),
        ),
      updateMany: async ({ where, data }) => {
        updateCalls += 1;
        const matches = getRows().filter(
          (candidate) =>
            candidate.id === where.id &&
            candidate.eventId === where.eventId &&
            candidate.recordingUrl === where.recordingUrl,
        );
        for (const candidate of matches) candidate.recordingUrl = data.recordingUrl;
        return { count: matches.length };
      },
    },
  });

  const root = clientFor(() => rows);
  root.$transaction = async (callback) => {
    transactionCalls += 1;
    const txRows = structuredClone(rows);
    const tx = clientFor(() => txRows);
    const result = await callback(tx);
    rows = txRows;
    return result;
  };
  root.inspect = () => structuredClone(rows);
  root.counts = () => ({ transactionCalls, updateCalls });
  return root;
}

function transformSecondRootSnapshot(db, transform) {
  const findMany = db.session.findMany;
  let rootReads = 0;
  db.session.findMany = async (args) => {
    const rows = await findMany(args);
    rootReads += 1;
    return rootReads === 2 ? transform(structuredClone(rows)) : rows;
  };
}

test("checked-in manifest is the exact 57-row non-workshop source crosswalk", () => {
  const mapType = {
    "deep-thoughts": "TALK",
    demo: "TALK",
    keynote: "KEYNOTE",
    session: "TALK",
  };
  const expected = sourceRows
    .filter((source) => typeof source.recordingUrl === "string" && source.recordingUrl.trim() && source.type !== "workshop")
    .map((source) => ({
      eventSlug: EVENT_SLUG,
      sessionSlug: source.slug,
      title: source.title,
      sessionType: mapType[source.type],
      track: source.track,
      sourceRecordingUrl: source.recordingUrl,
    }))
    .sort((a, b) => a.sessionSlug.localeCompare(b.sessionSlug));
  const actual = manifest.rows.map(
    ({ eventSlug, sessionSlug, title, sessionType, track, sourceRecordingUrl }) => ({
      eventSlug,
      sessionSlug,
      title,
      sessionType,
      track,
      sourceRecordingUrl,
    }),
  );

  assert.equal(sourceRows.length, 64);
  assert.equal(sourceRows.filter((source) => source.recordingUrl?.trim()).length, 58);
  assert.equal(expected.length, 57);
  assert.deepEqual(actual, expected);
  assert.equal(manifest.conferenceOsVerification.blob, "dd6cf7b20fe527cd22c34e6e4ca814eab5b13b75");
});

test("manifest validation reports the exact duplicate-ID conflict and prohibits apply", () => {
  const result = validateManifest(manifest);
  assert.equal(result.valid, true);
  assert.equal(result.applyEligible, false);
  assert.deepEqual(result.unsupported, []);
  assert.deepEqual(result.conflicts, [
    {
      kind: "duplicate-youtube-id",
      youtubeId: "tweg3xwfMtE",
      sessionSlugs: [
        "owning-inference-layer-deep-thoughts",
        "owning-inference-layer-session",
      ],
      resolution: "unresolved; retain both source rows and prohibit apply",
    },
  ]);
  assert.equal(new Set(manifest.rows.map((entry) => entry.sessionSlug)).size, 57);
  assert.equal(new Set(manifest.rows.map((entry) => entry.youtubeId)).size, 56);
});

test("manifest validation fails closed on hostile provenance, titles, slugs, URLs, and stale conflict declarations", () => {
  const bad = structuredClone(manifest);
  bad.rows[0].title = " ";
  bad.rows[1].sessionSlug = bad.rows[0].sessionSlug;
  bad.rows[2].sourceCommit = "0".repeat(40);
  bad.rows[3].sourceRecordingUrl = "http://www.youtube.com/embed/KTgW00Fh-EE";
  bad.conflicts = [];
  const result = validateManifest(bad);
  assert.equal(result.valid, false);
  assert.equal(result.applyEligible, false);
  assert.match(result.errors.join("\n"), /title must be a nonblank/);
  assert.match(result.errors.join("\n"), /duplicate session slug/);
  assert.match(result.errors.join("\n"), /source provenance/);
  assert.match(result.errors.join("\n"), /must use HTTPS/);
  assert.match(result.errors.join("\n"), /declared conflicts do not exactly match/);
});

test("YouTube normalization accepts only canonical HTTPS embed/watch forms", () => {
  assert.deepEqual(normalizeYoutubeUrl("https://www.youtube.com/embed/0d64x2kVOLo"), {
    youtubeId: "0d64x2kVOLo",
    form: "embed",
    canonicalEmbedUrl: "https://www.youtube.com/embed/0d64x2kVOLo",
    canonicalWatchUrl: "https://www.youtube.com/watch?v=0d64x2kVOLo",
  });
  assert.equal(
    normalizeYoutubeUrl("https://youtube.com/watch?v=0d64x2kVOLo").youtubeId,
    "0d64x2kVOLo",
  );
  for (const hostile of [
    "http://www.youtube.com/embed/0d64x2kVOLo",
    "https://youtu.be/0d64x2kVOLo",
    "https://www.youtube.com/embed/0d64x2kVOLo?autoplay=1",
    "https://www.youtube.com/watch?v=0d64x2kVOLo&list=evil",
    "https://user:pass@www.youtube.com/embed/0d64x2kVOLo",
    "https://www.youtube.com/embed/not-an-id",
  ]) {
    assert.throws(() => normalizeYoutubeUrl(hostile));
  }
});

test("comparison keys by event and slug, independent of target ordering", () => {
  const rows = [row("alpha", "aaaaaaaaaaa"), row("beta", "bbbbbbbbbbb"), row("gamma", "ccccccccccc"), row("delta", "ddddddddddd")];
  const candidate = syntheticManifest(rows);
  const snapshot = {
    event: { id: "event-2026", slug: EVENT_SLUG },
    sessions: [
      target(rows[2], { title: "drifted title" }),
      target(rows[1], { recordingUrl: rows[1].canonicalWatchUrl }),
      target(rows[0]),
    ],
  };
  const plan = planRecordingImport(candidate, snapshot);
  assert.deepEqual(plan.creates.map((entry) => entry.sessionSlug), ["alpha"]);
  assert.deepEqual(plan.exactNoops.map((entry) => [entry.sessionSlug, entry.targetUrlForm]), [["beta", "watch"]]);
  assert.deepEqual(plan.drift.map((entry) => [entry.sessionSlug, entry.reasons]), [["gamma", ["title"]]]);
  assert.deepEqual(plan.missingTargets.map((entry) => entry.sessionSlug), ["delta"]);
});

test("dry-run reports creates/no-ops/missing/drift and never writes", async () => {
  const rows = [row("alpha", "aaaaaaaaaaa"), row("beta", "bbbbbbbbbbb"), row("gamma", "ccccccccccc"), row("delta", "ddddddddddd")];
  const db = fakeDb([
    target(rows[0]),
    target(rows[1], { recordingUrl: rows[1].canonicalEmbedUrl }),
    target(rows[2], { recordingUrl: "https://www.youtube.com/embed/eeeeeeeeeee" }),
  ]);
  const receipt = await runRecordingImport(db, syntheticManifest(rows), {
    mode: "dry-run",
    expectedRows: 4,
  });
  assert.deepEqual(receipt.summary, { creates: 1, exactNoops: 1, missingTargets: 1, drift: 1 });
  assert.deepEqual(db.counts(), { transactionCalls: 0, updateCalls: 0 });
  assert.equal(receipt.writesAttempted, 0);
  assert.equal(receipt.writesCommitted, 0);
  assert.equal(receipt.target, "supplied-nonproduction");
  assert.equal(receipt.productionAuthorized, false);
});

test("dry-run receipt does not expose target connection details or hostile existing values", async () => {
  const rows = [row("alpha", "aaaaaaaaaaa")];
  const secret = "postgresql://admin:super-secret@db.example/private";
  const db = fakeDb([target(rows[0], { recordingUrl: secret })]);
  const receipt = await runRecordingImport(db, syntheticManifest(rows), {
    mode: "dry-run",
    expectedRows: 1,
  });
  const serialized = JSON.stringify(receipt);
  assert.doesNotMatch(serialized, /super-secret|db\.example|admin/);
  assert.deepEqual(receipt.drift[0].reasons, ["target-recording-url-invalid"]);
});

test("real manifest compare is allowed but every write mode refuses its conflict", async () => {
  const db = fakeDb(manifest.rows.map((entry) => target(entry)));
  const dryRun = await runRecordingImport(db, manifest, { mode: "dry-run" });
  assert.equal(dryRun.summary.creates, 57);
  assert.deepEqual(dryRun.applyBlockedBy, ["manifest-conflicts"]);
  await assert.rejects(
    runRecordingImport(db, manifest, { mode: "apply" }),
    /apply refused: manifest-conflicts/,
  );
  assert.deepEqual(db.counts(), { transactionCalls: 0, updateCalls: 0 });
});

test("apply is atomic and rolls back earlier writes when a later step fails", async () => {
  const rows = [row("alpha", "aaaaaaaaaaa"), row("beta", "bbbbbbbbbbb")];
  const db = fakeDb(rows.map((entry) => target(entry)));
  await assert.rejects(
    runRecordingImport(db, syntheticManifest(rows), {
      mode: "apply",
      expectedRows: 2,
      afterWrite: (_candidate, count) => {
        if (count === 1) throw new Error("synthetic later-step failure");
      },
    }),
    /synthetic later-step failure/,
  );
  assert.deepEqual(db.inspect().map((entry) => entry.recordingUrl), [null, null]);
  assert.deepEqual(db.counts(), { transactionCalls: 1, updateCalls: 1 });
});

test("a stale conditional update aborts the transaction instead of overwriting", async () => {
  const rows = [row("alpha", "aaaaaaaaaaa")];
  const db = fakeDb(rows.map((entry) => target(entry)));
  const runTransaction = db.$transaction;
  db.$transaction = (callback) =>
    runTransaction(async (tx) => {
      tx.session.updateMany = async () => ({ count: 0 });
      return callback(tx);
    });

  await assert.rejects(
    runRecordingImport(db, syntheticManifest(rows), {
      mode: "apply",
      expectedRows: 1,
    }),
    /stale target alpha/,
  );
  assert.equal(db.inspect()[0].recordingUrl, null);
});

test("rehearsal executes the conflict-free plan and proves rollback", async () => {
  const rows = [row("alpha", "aaaaaaaaaaa"), row("beta", "bbbbbbbbbbb")];
  const db = fakeDb(rows.map((entry) => target(entry)));
  const receipt = await runRecordingImport(db, syntheticManifest(rows), {
    mode: "rehearsal",
    expectedRows: 2,
  });
  assert.equal(receipt.rolledBack, true);
  assert.equal(receipt.writesAttempted, 2);
  assert.equal(receipt.writesCommitted, 0);
  assert.deepEqual(db.inspect().map((entry) => entry.recordingUrl), [null, null]);
});

test("rehearsal rollback verification accepts identical rows in reverse database order", async () => {
  const rows = [row("alpha", "aaaaaaaaaaa"), row("beta", "bbbbbbbbbbb")];
  const db = fakeDb(rows.map((entry) => target(entry)));
  transformSecondRootSnapshot(db, (snapshot) => snapshot.reverse());

  const receipt = await runRecordingImport(db, syntheticManifest(rows), {
    mode: "rehearsal",
    expectedRows: 2,
  });

  assert.equal(receipt.rolledBack, true);
  assert.deepEqual(db.inspect().map((entry) => entry.recordingUrl), [null, null]);
});

test("rehearsal rollback verification rejects a changed recording value", async () => {
  const rows = [row("alpha", "aaaaaaaaaaa"), row("beta", "bbbbbbbbbbb")];
  const db = fakeDb(rows.map((entry) => target(entry)));
  transformSecondRootSnapshot(db, (snapshot) => {
    snapshot[0].recordingUrl = rows[0].canonicalEmbedUrl;
    return snapshot;
  });

  await assert.rejects(
    runRecordingImport(db, syntheticManifest(rows), {
      mode: "rehearsal",
      expectedRows: 2,
    }),
    /rehearsal rollback verification failed/,
  );
});

test("rehearsal rollback verification rejects a missing row", async () => {
  const rows = [row("alpha", "aaaaaaaaaaa"), row("beta", "bbbbbbbbbbb")];
  const db = fakeDb(rows.map((entry) => target(entry)));
  transformSecondRootSnapshot(db, (snapshot) => snapshot.slice(1));

  await assert.rejects(
    runRecordingImport(db, syntheticManifest(rows), {
      mode: "rehearsal",
      expectedRows: 2,
    }),
    /rehearsal rollback verification failed/,
  );
});

test("rehearsal rollback verification rejects an extra row", async () => {
  const rows = [row("alpha", "aaaaaaaaaaa"), row("beta", "bbbbbbbbbbb")];
  const db = fakeDb(rows.map((entry) => target(entry)));
  transformSecondRootSnapshot(db, (snapshot) => [
    ...snapshot,
    target(rows[0], { id: "unexpected-extra-target" }),
  ]);

  await assert.rejects(
    runRecordingImport(db, syntheticManifest(rows), {
      mode: "rehearsal",
      expectedRows: 2,
    }),
    /rehearsal rollback verification failed/,
  );
});

test("rehearsal rollback verification rejects duplicate immutable session IDs before writing", async () => {
  const rows = [row("alpha", "aaaaaaaaaaa"), row("beta", "bbbbbbbbbbb")];
  const db = fakeDb(
    rows.map((entry) =>
      target(entry, {
        id: "duplicate-target-id",
        recordingUrl: entry.canonicalEmbedUrl,
      }),
    ),
  );

  await assert.rejects(
    runRecordingImport(db, syntheticManifest(rows), {
      mode: "rehearsal",
      expectedRows: 2,
    }),
    /duplicate session id duplicate-target-id/,
  );
  assert.deepEqual(db.counts(), { transactionCalls: 0, updateCalls: 0 });
});

test("rehearsal rollback verification rejects a duplicate ID returned after rollback", async () => {
  const rows = [row("alpha", "aaaaaaaaaaa"), row("beta", "bbbbbbbbbbb")];
  const db = fakeDb(rows.map((entry) => target(entry)));
  transformSecondRootSnapshot(db, (snapshot) => {
    snapshot[1].id = snapshot[0].id;
    return snapshot;
  });

  await assert.rejects(
    runRecordingImport(db, syntheticManifest(rows), {
      mode: "rehearsal",
      expectedRows: 2,
    }),
    /duplicate session id target-alpha/,
  );
});

test("conflict-free apply commits only previously blank recording URLs", async () => {
  const rows = [row("alpha", "aaaaaaaaaaa"), row("beta", "bbbbbbbbbbb")];
  const db = fakeDb(rows.map((entry) => target(entry)));
  const receipt = await runRecordingImport(db, syntheticManifest(rows), {
    mode: "apply",
    expectedRows: 2,
  });
  assert.equal(receipt.writesCommitted, 2);
  assert.deepEqual(
    db.inspect().map((entry) => entry.recordingUrl),
    rows.map((entry) => entry.canonicalEmbedUrl),
  );
});

test("event missing and cross-event rows stay missing; importer never creates sessions", async () => {
  const rows = [row("alpha", "aaaaaaaaaaa")];
  const db = fakeDb([target(rows[0], { eventId: "another-event" })], { hasEvent: false });
  const receipt = await runRecordingImport(db, syntheticManifest(rows), {
    mode: "dry-run",
    expectedRows: 1,
  });
  assert.equal(receipt.summary.missingTargets, 1);
  assert.equal(receipt.missingTargets[0].reason, "event-missing");
  assert.deepEqual(db.counts(), { transactionCalls: 0, updateCalls: 0 });
});

test("invalid manifests fail before any database read or transaction", async () => {
  const bad = syntheticManifest([row("alpha", "aaaaaaaaaaa")]);
  bad.rows[0].title = "";
  const db = {
    event: { findUnique: async () => assert.fail("database read must not run") },
    session: {},
    $transaction: async () => assert.fail("transaction must not run"),
  };
  const receipt = await runRecordingImport(db, bad, { mode: "dry-run", expectedRows: 1 });
  assert.equal(receipt.validation.valid, false);
  assert.equal(receipt.summary.creates, 0);

  const malformedReceipt = await runRecordingImport(db, {}, {
    mode: "dry-run",
    expectedRows: 1,
  });
  assert.equal(malformedReceipt.manifest.id, "invalid");
  assert.equal(malformedReceipt.manifest.rows, 0);
});

test("CLI defaults dry-run, pins write-capable modes to the manifest digest, and rejects ambiguous flags", () => {
  assert.deepEqual(parseArgs([]), { mode: "dry-run", expectedManifestSha256: null });
  const digest = manifestSha256(manifest);
  assert.deepEqual(parseArgs(["--apply", "--manifest-sha256", digest]), {
    mode: "apply",
    expectedManifestSha256: digest,
  });
  assert.deepEqual(parseArgs(["--rehearse-rollback", "--manifest-sha256", digest]), {
    mode: "rehearsal",
    expectedManifestSha256: digest,
  });
  assert.throws(() => parseArgs(["--apply"]), /require --manifest-sha256/);
  assert.throws(() => parseArgs(["--apply", "--dry-run", "--manifest-sha256", digest]), /choose only one/);
  assert.throws(() => parseArgs(["--unknown"]), /unknown argument/);
});

test("target guard accepts loopback and refuses missing, unknown, protected, and Production targets", () => {
  assert.doesNotThrow(() =>
    assertNonproductionTarget("postgresql://user:password@localhost:5432/rehearsal", {}),
  );
  assert.throws(() => assertNonproductionTarget("", {}), /must be supplied explicitly/);
  assert.throws(
    () => assertNonproductionTarget("postgresql://user:password@unknown.example/rehearsal", {}),
    /cannot be proven nonproduction/,
  );
  assert.throws(
    () =>
      assertNonproductionTarget(
        `postgresql://user:password@${PRODUCTION_DATABASE_HOST_MARKER}.neon.tech/db`,
        {},
      ),
    /cannot be proven nonproduction/,
  );
  assert.throws(
    () =>
      assertNonproductionTarget(
        "postgresql://user:password@localhost:5432/rehearsal",
        { VERCEL_ENV: "production" },
      ),
    /refuses a Production environment/,
  );
});
