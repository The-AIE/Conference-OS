#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Upstream sync tracker (#823).
 *
 * Compares a pinned upstream revision with the last verified sync of one
 * downstream install and gives every upstream change in that range exactly
 * one status:
 *
 *   applied     the downstream history holds the same commit or the same patch
 *               (`summary.drifted` counts applied changes whose paths no
 *               longer hold upstream content: a local edit or a later revert)
 *   equivalent  no matching commit, but every path the change touched holds
 *               upstream content downstream (a squash merge or a manual
 *               port), or a reviewer attested it in the ledger
 *   excluded    the ledger excludes the change, or declares a site override
 *               for every path that differs
 *   pending     none of the above: the change still has to be synced
 *
 * The ledger is a JSON array kept downstream, one decision per entry:
 *
 *   { "change": "<upstream sha>", "decision": "excluded" | "equivalent", "rationale": "..." }
 *   { "path": "theme/", "decision": "site-override", "rationale": "..." }
 *
 * A path that ends in "/" covers the directory. A decision without a
 * rationale is ignored and listed in `ledgerProblems`.
 *
 * Pending changes feed a sync proposal (title, body, change list). Every
 * proposal sets `reviewRequired`: a merge always needs review. A pending
 * change that conflicts with the downstream migration history sets the
 * proposal to "blocked" and `automaticPropagation` to false, so automation
 * must not open or forward it until the conflict is resolved. Each requested
 * change carries a stable key, so a rerun that is given the previous report
 * requests nothing twice.
 *
 * The tracker reads two local checkouts and opens no network connection. It
 * takes no credentials and creates no pull request: it only emits the report.
 * The downstream checkout, the ledger, the previous report and --out are
 * private inputs and outputs. They must sit outside the public tree, and the
 * tool refuses a path inside it.
 *
 * Usage:
 *   node scripts/upstream-sync-tracker.mjs \
 *     --downstream <dir> --label <name> \
 *     --last-verified-sync <sha> --pin <sha> \
 *     [--upstream <dir>] [--downstream-base <rev>] [--downstream-head <rev>] \
 *     [--ledger <file>] [--previous <report>] [--out <file>]
 *
 * Exit codes: 0 nothing pending, 2 pending changes remain, 1 error.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isMainModule } from "./lib/is-main.mjs";
import { REPOSITORY_LOCATION_VARS } from "./lib/pinned-history.mjs";
import {
  findOutOfOrderMigrations,
  normalizeMigrationDirNames,
} from "./migration-ordering-guard.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FULL_SHA = /^[0-9a-f]{40}$/;

export const MIGRATIONS_DIR = "prisma/migrations/";
export const STATUSES = ["applied", "equivalent", "excluded", "pending"];

function requirePin(name, value) {
  if (typeof value !== "string" || !FULL_SHA.test(value)) {
    throw new Error(`${name} must be a pinned revision (40 hex characters): ${value}`);
  }
}

const digest = (text) => createHash("sha256").update(text).digest("hex").slice(0, 24);

/** Stable identity of one sync request: the same downstream and change always give the same key. */
export function requestKey(downstream, sha) {
  return digest(`${downstream}\n${sha}`);
}

/**
 * Split ledger entries into usable decisions and reported problems. An entry
 * without a rationale is never honored.
 *
 * @param {unknown[]} entries
 */
export function readLedger(entries) {
  const byChange = new Map();
  const overrides = [];
  const problems = [];
  entries.forEach((entry, index) => {
    const rationale = typeof entry?.rationale === "string" ? entry.rationale.trim() : "";
    const target = entry?.change ?? entry?.path ?? null;
    if (!rationale) {
      problems.push({ index, target, problem: "missing rationale" });
    } else if (entry.decision === "site-override" && typeof entry.path === "string" && entry.path) {
      overrides.push({ path: entry.path, rationale });
    } else if (["excluded", "equivalent"].includes(entry.decision) && FULL_SHA.test(entry.change ?? "")) {
      byChange.set(entry.change, { decision: entry.decision, rationale });
    } else {
      problems.push({ index, target, problem: "unknown decision or target" });
    }
  });
  return { byChange, overrides, problems };
}

function migrationOf(file) {
  if (!file.startsWith(MIGRATIONS_DIR)) return null;
  const rest = file.slice(MIGRATIONS_DIR.length).split("/");
  return rest.length > 1 ? rest[0] : null;
}

/**
 * Pure accounting. Callers inject the upstream changes and the downstream
 * state; nothing here touches git, the filesystem or the network.
 *
 * @param {{
 *   downstream: string,
 *   lastVerifiedSync: string,
 *   pinnedRevision: string,
 *   changes: { sha: string, subject: string, patchId?: string | null, files: Record<string, string | null> }[],
 *   state: { commits: { sha: string, patchId?: string | null }[], files: Record<string, string | null>, migrations?: string[] },
 *   ledger?: unknown[],
 *   requestedKeys?: string[],
 * }} input `changes` are oldest first; each `files` value is the upstream
 *   blob the path holds after that change (null when the change deletes it).
 */
export function trackUpstreamSync({
  downstream,
  lastVerifiedSync,
  pinnedRevision,
  changes,
  state,
  ledger = [],
  requestedKeys = [],
}) {
  if (typeof downstream !== "string" || !downstream) throw new Error("downstream label is required");
  requirePin("lastVerifiedSync", lastVerifiedSync);
  requirePin("pinnedRevision", pinnedRevision);
  const shas = new Set();
  for (const change of changes) {
    requirePin("change sha", change.sha);
    if (shas.has(change.sha)) throw new Error(`duplicate upstream change: ${change.sha}`);
    shas.add(change.sha);
  }

  const { byChange, overrides, problems } = readLedger(ledger);
  const commitShas = new Set(state.commits.map((commit) => commit.sha));
  const patchIds = new Set(state.commits.map((commit) => commit.patchId).filter(Boolean));
  const held = (file) => (Object.hasOwn(state.files, file) ? state.files[file] : null) ?? null;
  const overrideFor = (file) =>
    overrides.find((o) => (o.path.endsWith("/") ? file.startsWith(o.path) : file === o.path));
  const latestMigration = normalizeMigrationDirNames(state.migrations ?? []).at(-1) ?? null;

  const migrationConflicts = (differing) => {
    const found = new Map();
    for (const file of differing) {
      const migration = migrationOf(file);
      if (!migration) continue;
      if (held(file) !== null) {
        found.set(`diverged ${migration}`, { kind: "migration-diverged", migration });
      } else if (findOutOfOrderMigrations([migration], latestMigration).length > 0) {
        found.set(`order ${migration}`, { kind: "migration-out-of-order", migration, latestDownstream: latestMigration });
      }
    }
    return [...found.values()];
  };

  const classify = (change, differing) => {
    const entry = { sha: change.sha, subject: change.subject, differing };
    if (commitShas.has(change.sha)) return { ...entry, status: "applied", reason: "same-commit" };
    if (change.patchId && patchIds.has(change.patchId)) return { ...entry, status: "applied", reason: "same-patch" };
    if (differing.length === 0 && Object.keys(change.files).length > 0) {
      return { ...entry, status: "equivalent", reason: "same-content" };
    }
    const decision = byChange.get(change.sha);
    if (decision) return { ...entry, status: decision.decision, reason: "ledger", rationale: decision.rationale };
    const covering = differing.map(overrideFor);
    if (differing.length > 0 && covering.every(Boolean)) {
      const rationale = [...new Set(covering.map((o) => o.rationale))].join("; ");
      return { ...entry, status: "excluded", reason: "site-override", rationale };
    }
    const key = requestKey(downstream, change.sha);
    return {
      ...entry,
      status: "pending",
      reason: "missing",
      overridden: differing.filter(overrideFor),
      conflicts: migrationConflicts(differing),
      requestKey: key,
      alreadyRequested: requestedKeys.includes(key),
    };
  };

  // Walk newest to oldest so `upstreamContent` holds, per path, what upstream
  // had after this change or any later one in range. A downstream path that
  // holds one of those blobs already contains this change.
  const upstreamContent = new Map();
  const entries = new Array(changes.length);
  for (let i = changes.length - 1; i >= 0; i--) {
    const differing = [];
    for (const [file, blob] of Object.entries(changes[i].files)) {
      if (!upstreamContent.has(file)) upstreamContent.set(file, new Set());
      upstreamContent.get(file).add(blob ?? null);
      if (!upstreamContent.get(file).has(held(file))) differing.push(file);
    }
    entries[i] = classify(changes[i], differing.sort());
  }

  const pending = entries.filter((entry) => entry.status === "pending");
  const blockers = pending.filter((entry) => entry.conflicts.length > 0);
  const fresh = pending.filter((entry) => entry.conflicts.length === 0 && !entry.alreadyRequested);
  const blocked = blockers.length > 0;
  const proposal = fresh.length > 0 || blocked
    ? buildProposal({ downstream, lastVerifiedSync, pinnedRevision, fresh, blockers })
    : null;

  const summary = { total: entries.length, conflicts: blockers.length };
  for (const status of STATUSES) summary[status] = entries.filter((entry) => entry.status === status).length;
  // Applied by history, yet a path no longer holds upstream content: a local edit or a later revert.
  summary.drifted = entries.filter((entry) => entry.status === "applied" && entry.differing.length > 0).length;
  // A blocked proposal requests nothing, so its changes are proposed again once the conflict is resolved.
  const requested = new Set([...requestedKeys, ...(blocked ? [] : fresh.map((entry) => entry.requestKey))]);

  return {
    downstream,
    lastVerifiedSync,
    pinnedRevision,
    summary,
    changes: entries,
    ledgerProblems: problems,
    proposal,
    requestedKeys: [...requested].sort(),
  };
}

/**
 * The sync pull request payload. It names upstream commits only; ledger
 * rationales stay in the accounting part of the report.
 */
function buildProposal({ downstream, lastVerifiedSync, pinnedRevision, fresh, blockers }) {
  const blocked = blockers.length > 0;
  const short = (sha) => sha.slice(0, 12);
  const blockedBy = blockers.flatMap((entry) =>
    entry.conflicts.map((conflict) => ({ sha: entry.sha, subject: entry.subject, ...conflict })),
  );
  const body = [
    `Upstream sync for ${downstream}: ${short(lastVerifiedSync)}..${short(pinnedRevision)}`,
    "",
    "Changes to apply, oldest first:",
    ...(fresh.length > 0 ? fresh.map((entry) => `- ${short(entry.sha)} ${entry.subject}`) : ["- none"]),
    "",
    "Review is required before merge. This sync is never merged automatically.",
    ...(blocked
      ? [
          "",
          "BLOCKED. Resolve these conflicts before any propagation:",
          ...blockedBy.map((b) => `- ${short(b.sha)} ${b.kind} ${b.migration}`),
        ]
      : []),
  ].join("\n");
  return {
    key: digest([downstream, ...fresh.map((e) => e.requestKey), "blocked", ...blockers.map((e) => e.requestKey)].join("\n")),
    state: blocked ? "blocked" : "ready",
    reviewRequired: true,
    automaticPropagation: !blocked,
    baseRevision: lastVerifiedSync,
    targetRevision: pinnedRevision,
    title: `chore(sync): ${fresh.length} upstream change(s) up to ${short(pinnedRevision)}`,
    changes: fresh.map(({ sha, subject, requestKey: key }) => ({ sha, subject, requestKey: key })),
    blockedBy,
    body,
  };
}

function runGit(cwd, args, input) {
  const env = { ...process.env };
  for (const name of REPOSITORY_LOCATION_VARS) delete env[name];
  return execFileSync("git", args, {
    cwd,
    env,
    input,
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
}

const LOG = ["log", "--no-color", "--no-show-signature"];
const lines = (text) => text.split("\n").filter(Boolean);

function patchIdsBySha(git, dir, range) {
  // --full-index keeps the patch id of a binary change the same in both checkouts.
  const patches = git(dir, [...LOG, "-p", "--full-index", "--no-ext-diff", "--no-textconv", "--format=commit %H", range]);
  if (!patches.trim()) return new Map();
  return new Map(lines(git(dir, ["patch-id", "--stable"], patches)).map((line) => line.split(" ").reverse()));
}

/**
 * Build the `changes` and `state` inputs of trackUpstreamSync from two local
 * checkouts. `git` is injectable so tests can run it against fixtures.
 *
 * @param {{
 *   upstreamDir: string, downstreamDir: string,
 *   lastVerifiedSync: string, pinnedRevision: string,
 *   downstreamBase?: string, downstreamHead?: string,
 *   git?: (cwd: string, args: string[], input?: string) => string,
 * }} options
 */
export function readSyncState({
  upstreamDir,
  downstreamDir,
  lastVerifiedSync,
  pinnedRevision,
  downstreamBase,
  downstreamHead = "HEAD",
  git = runGit,
}) {
  requirePin("lastVerifiedSync", lastVerifiedSync);
  requirePin("pinnedRevision", pinnedRevision);
  for (const rev of [downstreamBase, downstreamHead]) {
    if (rev !== undefined && (typeof rev !== "string" || !rev || rev.startsWith("-"))) {
      throw new Error(`invalid downstream revision: ${rev}`);
    }
  }
  try {
    git(upstreamDir, ["merge-base", "--is-ancestor", lastVerifiedSync, pinnedRevision]);
  } catch {
    throw new Error("the last verified sync is not an ancestor of the pinned revision in the upstream checkout");
  }

  const range = `${lastVerifiedSync}..${pinnedRevision}`;
  const upstreamIds = patchIdsBySha(git, upstreamDir, range);
  const log = git(upstreamDir, [...LOG, "--reverse", "--topo-order", "--format=%H%x09%s", range]);
  const changes = lines(log).map((line) => {
    const tab = line.indexOf("\t");
    const sha = line.slice(0, tab);
    // Merge commits are accounted too: diff-tree prints nothing for a merge
    // unless it is compared with a parent, so compare it with its first parent.
    // A path value is its mode and blob, so a mode-only change (an executable
    // bit, a symlink) counts as a difference as well.
    const parents = git(upstreamDir, ["rev-list", "--parents", "-n", "1", sha]).trim().split(/\s+/).slice(1);
    const range = parents.length > 1 ? [parents[0], sha] : [sha];
    const raw = git(upstreamDir, ["diff-tree", "-r", "--root", "--no-renames", "--no-commit-id", "-z", ...range]).split("\0");
    const files = Object.create(null);
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const [, mode, , blob] = raw[i].split(" ");
      files[raw[i + 1]] = /^0+$/.test(blob) ? null : mode + ":" + blob;
    }
    return { sha, subject: line.slice(tab + 1), patchId: upstreamIds.get(sha) ?? null, files };
  });

  const touched = new Set(changes.flatMap((change) => Object.keys(change.files)));
  const files = Object.create(null);
  const migrations = new Set();
  for (const record of git(downstreamDir, ["ls-tree", "-r", "-z", downstreamHead]).split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const file = record.slice(tab + 1);
    if (touched.has(file)) {
      const [mode, , blob] = record.slice(0, tab).split(" ");
      files[file] = mode + ":" + blob;
    }
    const migration = migrationOf(file);
    if (migration) migrations.add(migration);
  }

  const downstreamRange = downstreamBase ? `${downstreamBase}..${downstreamHead}` : downstreamHead;
  const downstreamIds = patchIdsBySha(git, downstreamDir, downstreamRange);
  const commits = lines(git(downstreamDir, ["rev-list", downstreamRange])).map((sha) => ({
    sha,
    patchId: downstreamIds.get(sha) ?? null,
  }));
  return { changes, state: { commits, files, migrations: [...migrations].sort() } };
}

function physicalPath(target, hops = 0) {
  // The file may not exist yet (--out): resolve symlinks on its deepest existing ancestor.
  // lstat, not existsSync: a dangling symlink is an existing entry whose target
  // may sit inside the public tree, and a later write through it lands there.
  if (hops > 40) throw new Error("too many symbolic links while resolving " + target);
  let current = path.resolve(target);
  const tail = [];
  for (;;) {
    let entry = null;
    try {
      entry = fs.lstatSync(current);
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    }
    if (entry) {
      if (entry.isSymbolicLink()) {
        const link = path.resolve(path.dirname(current), fs.readlinkSync(current));
        return path.join(physicalPath(link, hops + 1), ...tail);
      }
      return path.join(fs.realpathSync(current), ...tail);
    }
    if (path.dirname(current) === current) return path.join(current, ...tail);
    tail.unshift(path.basename(current));
    current = path.dirname(current);
  }
}

/** Refuse a private input or output that resolves inside a public tree. */
export function assertOutsideTree(name, target, treeRoot) {
  const resolved = physicalPath(target);
  const relative = path.relative(physicalPath(treeRoot), resolved);
  const outside = relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  if (!outside) throw new Error(`${name} must stay outside the public tree: ${target}`);
  return resolved;
}

const FLAGS = {
  "--upstream": "upstream",
  "--downstream": "downstream",
  "--label": "label",
  "--last-verified-sync": "lastVerifiedSync",
  "--pin": "pin",
  "--downstream-base": "downstreamBase",
  "--downstream-head": "downstreamHead",
  "--ledger": "ledger",
  "--previous": "previous",
  "--out": "out",
};
const REQUIRED = ["--downstream", "--label", "--last-verified-sync", "--pin"];

/** @param {string[]} argv */
export function parseArgs(argv) {
  const out = { help: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--help" || flag === "-h") {
      out.help = true;
      continue;
    }
    if (!Object.hasOwn(FLAGS, flag)) throw new Error(`Unknown argument: ${flag}`);
    const value = argv[++i];
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} requires a value`);
    out[FLAGS[flag]] = value;
  }
  return out;
}

const HELP = `Usage: node scripts/upstream-sync-tracker.mjs [options]

Account for every upstream change between the last verified sync and a pinned
upstream revision, as seen from one downstream checkout (#823).

Required:
  --downstream <dir>          downstream checkout (outside the public tree)
  --label <name>              name of the downstream install in the report
  --last-verified-sync <sha>  upstream commit of the last verified sync
  --pin <sha>                 pinned upstream commit under review

Optional:
  --upstream <dir>            upstream checkout (default: this repository)
  --downstream-base <rev>     only downstream commits after this revision
  --downstream-head <rev>     downstream revision to inspect (default: HEAD)
  --ledger <file>             JSON list of decisions, each with a rationale
  --previous <report>         earlier report; its requests are not repeated
  --out <file>                write the report here instead of stdout

Exit codes: 0 nothing pending, 2 pending changes remain, 1 error.
`;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/**
 * @param {string[]} [argv]
 * @param {{ git?: Parameters<typeof readSyncState>[0]["git"], write?: (text: string) => void, error?: (text: string) => void }} [deps]
 * @returns {number}
 */
export function main(argv = process.argv.slice(2), deps = {}) {
  const write = deps.write ?? ((text) => process.stdout.write(text));
  const error = deps.error ?? ((text) => console.error(text));
  try {
    const opts = parseArgs(argv);
    if (opts.help) {
      write(HELP);
      return 0;
    }
    for (const flag of REQUIRED) {
      if (!opts[FLAGS[flag]]) throw new Error(`${flag} is required`);
    }
    const upstreamDir = path.resolve(opts.upstream ?? REPO_ROOT);
    const outside = (name, target) => {
      for (const tree of new Set([upstreamDir, REPO_ROOT])) assertOutsideTree(name, target, tree);
      return path.resolve(target);
    };
    const downstreamDir = outside("--downstream", opts.downstream);
    const ledger = opts.ledger ? readJson(outside("--ledger", opts.ledger)) : [];
    if (!Array.isArray(ledger)) throw new Error("--ledger must hold a JSON array");
    const requestedKeys = opts.previous ? readJson(outside("--previous", opts.previous)).requestedKeys : [];
    if (!Array.isArray(requestedKeys)) throw new Error("--previous must be a report with requestedKeys");
    const outFile = opts.out ? outside("--out", opts.out) : null;

    const report = trackUpstreamSync({
      downstream: opts.label,
      lastVerifiedSync: opts.lastVerifiedSync,
      pinnedRevision: opts.pin,
      ...readSyncState({
        upstreamDir,
        downstreamDir,
        lastVerifiedSync: opts.lastVerifiedSync,
        pinnedRevision: opts.pin,
        downstreamBase: opts.downstreamBase,
        downstreamHead: opts.downstreamHead,
        git: deps.git,
      }),
      ledger,
      requestedKeys,
    });
    const text = `${JSON.stringify(report, null, 2)}\n`;
    if (outFile) fs.writeFileSync(outFile, text);
    else write(text);
    return report.summary.pending > 0 ? 2 : 0;
  } catch (err) {
    error(`✗ ${err.message}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) {
  process.exit(main());
}
