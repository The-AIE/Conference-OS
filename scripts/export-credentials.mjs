#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Break-glass credential export.
 *
 * Produces ONE age-encrypted JSON containing everything needed to rebuild the
 * ConferenceOS production instance, plus a plaintext manifest (names only, no
 * values) for staleness/drift detection.
 *
 * Design constraints, in priority order:
 *   1. Plaintext secrets NEVER land in the repo, and never persist on disk.
 *      `vercel env pull` must write to a file, so pulls go to a 0700 mktemp dir
 *      that is overwritten and unlinked in a `finally` block.
 *   2. No third-party vault dependency. Encryption is `age`; the decrypt
 *      identity lives in the macOS Keychain so any local operator or agent with
 *      an unlocked login session can read it. Optional extra recipients (a
 *      successor's public key) are read from a plaintext recipients file --
 *      public keys are not secrets.
 *   3. The export reports its own incompleteness. Vercel `sensitive`-typed vars
 *      may not be readable back; anything that does not round-trip is listed
 *      loudly as UNRECOVERABLE so it can be captured out of band instead of
 *      silently missing on the day it is needed.
 *
 * Usage:
 *   node scripts/export-credentials.mjs --init    Create the Keychain identity (once).
 *   node scripts/export-credentials.mjs --check   Coverage + staleness report, no export.
 *   node scripts/export-credentials.mjs           Run the export.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const KEYCHAIN_SERVICE = "conference-os-break-glass-age";
const OUT_DIR = path.join(os.homedir(), ".conference-os", "break-glass");
const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const RECIPIENTS_FILE = path.join(
  REPO_ROOT,
  "docs",
  "runbooks",
  "break-glass-recipients.txt",
);

const args = process.argv.slice(2);
const MODE = args.includes("--init")
  ? "init"
  : args.includes("--check")
    ? "check"
    : "export";

/* ------------------------------------------------------------------ helpers */

function run(cmd, cmdArgs, opts = {}) {
  return execFileSync(cmd, cmdArgs, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
    ...opts,
  });
}

/** Run a command, returning null instead of throwing. */
function tryRun(cmd, cmdArgs, opts = {}) {
  try {
    return run(cmd, cmdArgs, opts);
  } catch {
    return null;
  }
}

function have(bin) {
  return spawnSync("which", [bin], { stdio: "ignore" }).status === 0;
}

function die(msg) {
  console.error(`\n  ✗ ${msg}\n`);
  process.exit(1);
}

/** Parse .env text into an object. Tolerates quotes and blank/comment lines. */
function parseEnvFile(text) {
  const out = {};
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length > 1) ||
      (value.startsWith("'") && value.endsWith("'") && value.length > 1)
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/** Overwrite a file with random bytes before unlinking, then remove its dir. */
function shredDir(dir) {
  if (!dir || !fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir)) {
    const file = path.join(dir, entry);
    try {
      const { size } = fs.statSync(file);
      if (size > 0) fs.writeFileSync(file, randomBytes(size));
      fs.unlinkSync(file);
    } catch {
      /* best effort */
    }
  }
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}

/* ------------------------------------------------------------- age identity */

/**
 * Read the identity out of the Keychain.
 *
 * `security -w` prints the secret hex-encoded rather than literally whenever the
 * stored blob contains newlines or non-printable bytes. We store a single-line
 * key to avoid that, but decode hex defensively so an item written by an older
 * version of this script (or by hand) still works.
 */
function keychainRead() {
  const out = tryRun("security", [
    "find-generic-password",
    "-s",
    KEYCHAIN_SERVICE,
    "-w",
  ]);
  if (!out) return null;
  const raw = out.trim();
  if (/^[0-9a-fA-F]+$/.test(raw) && raw.length % 2 === 0 && !raw.startsWith("AGE")) {
    const decoded = Buffer.from(raw, "hex").toString("utf8");
    return extractSecretKey(decoded) ?? decoded.trim();
  }
  return extractSecretKey(raw) ?? raw;
}

/** age-keygen emits comment lines around the key; keep only the key itself. */
function extractSecretKey(text) {
  const line = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("AGE-SECRET-KEY-"));
  return line ?? null;
}

function derivePublicKey(identity) {
  // age-keygen -y reads an identity on stdin and prints its recipient.
  return run("age-keygen", ["-y"], { input: identity, stdio: ["pipe", "pipe", "pipe"] }).trim();
}

function initIdentity() {
  const existing = keychainRead();
  if (existing) {
    const pub = derivePublicKey(existing);
    console.log(`\n  Identity already present in the Keychain.`);
    console.log(`  Public key (safe to share): ${pub}\n`);
    return pub;
  }
  // Store only the AGE-SECRET-KEY line: single-line, so `security -w` returns it
  // literally instead of hex-encoding it.
  const identity = extractSecretKey(run("age-keygen", []));
  if (!identity) die("age-keygen produced no AGE-SECRET-KEY line.");
  run("security", [
    "add-generic-password",
    "-a",
    os.userInfo().username,
    "-s",
    KEYCHAIN_SERVICE,
    "-w",
    identity,
    "-U",
  ]);
  const pub = derivePublicKey(identity);
  console.log(`\n  ✓ age identity generated and stored in the macOS Keychain`);
  console.log(`    service: ${KEYCHAIN_SERVICE}`);
  console.log(`    public key: ${pub}`);
  console.log(
    `\n  The private key was never written to disk and never printed.\n` +
      `  Reachable only from an unlocked login session on this Mac.\n`,
  );
  return pub;
}

/** Recipients = Keychain identity's pubkey + any pubkeys in the recipients file. */
function resolveRecipients() {
  const identity = keychainRead();
  if (!identity) {
    die(
      `No age identity in the Keychain. Run:\n      node scripts/export-credentials.mjs --init`,
    );
  }
  const recipients = [{ label: "agent (this Mac's Keychain)", key: derivePublicKey(identity) }];

  if (fs.existsSync(RECIPIENTS_FILE)) {
    for (const rawLine of fs.readFileSync(RECIPIENTS_FILE, "utf8").split("\n")) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const [key, ...rest] = line.split(/\s+/);
      if (!key.startsWith("age1")) continue;
      recipients.push({ label: rest.join(" ") || "(unlabeled)", key });
    }
  }
  return recipients;
}

/* ----------------------------------------------------------- vercel gathering */

function vercelProjectLink() {
  // The worktree may not be linked; fall back to the canonical checkout.
  const candidates = [
    path.join(REPO_ROOT, ".vercel", "project.json"),
    path.join(os.homedir(), "Code", "conference-os", ".vercel", "project.json"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return {
        ...JSON.parse(fs.readFileSync(candidate, "utf8")),
        cwd: path.dirname(path.dirname(candidate)),
      };
    }
  }
  die(
    "No .vercel/project.json found. Run `vercel link --yes --project <existing-project> --scope the-aie` first. Never run unbound `vercel link --yes`: the CLI auto-creates a project named after the cwd (#1395).",
  );
}

function envInventory(cwd) {
  const raw = run("vercel", ["env", "list", "--format", "json"], { cwd });
  const parsed = JSON.parse(raw);
  return parsed.envs ?? parsed;
}

/**
 * Build the (environment, gitBranch) pull matrix from the inventory, so
 * branch-scoped Preview overrides are captured rather than silently skipped.
 */
function pullMatrix(inventory) {
  const seen = new Map();
  for (const row of inventory) {
    for (const target of [].concat(row.target ?? [])) {
      const branch = row.gitBranch || null;
      const id = `${target}::${branch ?? ""}`;
      if (!seen.has(id)) seen.set(id, { environment: target, gitBranch: branch });
    }
  }
  return [...seen.values()];
}

function pullValues(cwd, matrix) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cos-bg-"));
  fs.chmodSync(tmp, 0o700);
  const scopes = [];
  try {
    for (const scope of matrix) {
      const file = path.join(tmp, `p-${scopes.length}.env`);
      const cmdArgs = ["env", "pull", file, `--environment=${scope.environment}`, "--yes"];
      if (scope.gitBranch) cmdArgs.push(`--git-branch=${scope.gitBranch}`);

      const result = spawnSync("vercel", cmdArgs, { cwd, encoding: "utf8" });
      if (result.status !== 0 || !fs.existsSync(file)) {
        scopes.push({ ...scope, error: (result.stderr || "pull failed").trim().slice(0, 400), values: {} });
        continue;
      }
      scopes.push({ ...scope, values: parseEnvFile(fs.readFileSync(file, "utf8")) });
    }
  } finally {
    shredDir(tmp);
  }
  return scopes;
}

/* ------------------------------------------------------------- neon gathering */

function neonSnapshot() {
  if (!have("neonctl")) return { error: "neonctl not installed" };
  const orgsRaw = tryRun("neonctl", ["orgs", "list", "--output", "json"]);
  if (!orgsRaw) return { error: "neonctl not authenticated (`neonctl auth`)" };

  let orgs = [];
  try {
    orgs = JSON.parse(orgsRaw);
  } catch {
    return { error: "could not parse neonctl orgs output" };
  }

  const snapshot = { orgs, projects: [] };
  for (const org of orgs) {
    const projectsRaw = tryRun("neonctl", [
      "projects", "list", "--org-id", org.id, "--output", "json",
    ]);
    if (!projectsRaw) continue;
    let projects = [];
    try {
      const parsed = JSON.parse(projectsRaw);
      projects = parsed.projects ?? parsed;
    } catch {
      continue;
    }
    for (const project of projects) {
      const entry = { orgId: org.id, orgName: org.name, id: project.id, name: project.name, regionId: project.region_id, branches: [] };
      const branchesRaw = tryRun("neonctl", [
        "branches", "list", "--project-id", project.id, "--org-id", org.id, "--output", "json",
      ]);
      let branches = [];
      try {
        const parsed = JSON.parse(branchesRaw ?? "[]");
        branches = parsed.branches ?? parsed;
      } catch {
        branches = [];
      }
      for (const branch of branches) {
        const branchEntry = { id: branch.id, name: branch.name, default: Boolean(branch.default) };
        for (const [label, extra] of [["pooled", ["--pooled"]], ["direct", []]]) {
          const cs = tryRun("neonctl", [
            "connection-string",
            "--project-id", project.id,
            "--org-id", org.id,
            "--branch", branch.name,
            "--database-name", "neondb",
            ...extra,
          ]);
          if (cs) branchEntry[label] = cs.trim();
        }
        entry.branches.push(branchEntry);
      }
      snapshot.projects.push(entry);
    }
  }
  return snapshot;
}

/* ------------------------------------------------------------------ coverage */

/**
 * Cross-reference the inventory against what actually came back. A var declared
 * for an environment but absent (or empty) in that environment's pull is not
 * recoverable from this export.
 */
function coverageReport(inventory, scopes) {
  const gotBy = new Map();
  for (const scope of scopes) {
    for (const [key, value] of Object.entries(scope.values)) {
      const id = `${key}::${scope.environment}`;
      if (value) gotBy.set(id, true);
    }
  }

  const missing = [];
  const covered = [];
  for (const row of inventory) {
    for (const target of [].concat(row.target ?? [])) {
      const record = { key: row.key, environment: target, type: row.type, gitBranch: row.gitBranch ?? null };
      if (gotBy.get(`${row.key}::${target}`)) covered.push(record);
      else missing.push(record);
    }
  }
  return { covered, missing };
}

/* ---------------------------------------------------------------------- main */

if (MODE === "init") {
  if (!have("age-keygen") || !have("age")) die("age is not installed. `brew install age`");
  initIdentity();
  process.exit(0);
}

if (!have("age")) die("age is not installed. `brew install age`");
if (!have("vercel")) die("vercel CLI is not installed.");

const link = vercelProjectLink();
const whoami = tryRun("vercel", ["whoami"], { cwd: link.cwd });
if (!whoami) die("vercel CLI is not authenticated. Run `vercel login`.");

console.log(`\n  ConferenceOS break-glass export`);
console.log(`  project : ${link.projectName} (${link.projectId})`);
console.log(`  team    : ${link.orgId}`);
console.log(`  account : ${whoami.trim()}\n`);

const inventory = envInventory(link.cwd);
const matrix = pullMatrix(inventory);
console.log(`  inventory : ${inventory.length} variable declarations`);
console.log(`  scopes    : ${matrix.length} (environment x git-branch)\n`);

console.log(`  Pulling values ...`);
const scopes = pullValues(link.cwd, matrix);
const { covered, missing } = coverageReport(inventory, scopes);

console.log(`  ✓ recovered   : ${covered.length} declarations`);
if (missing.length) {
  console.log(`  ✗ UNRECOVERABLE: ${missing.length} declarations\n`);
  const bySensitivity = missing.filter((m) => m.type === "sensitive");
  if (bySensitivity.length) {
    console.log(
      `    ${bySensitivity.length} are Vercel 'sensitive'-typed (write-only by design).\n` +
        `    These CANNOT be exported from Vercel and must be captured out of band\n` +
        `    at the moment they are set, or rotated during recovery:\n`,
    );
    for (const m of bySensitivity) console.log(`      - ${m.key} [${m.environment}]`);
  }
  const other = missing.filter((m) => m.type !== "sensitive");
  if (other.length) {
    console.log(`\n    ${other.length} other declarations did not round-trip:\n`);
    for (const m of other) console.log(`      - ${m.key} [${m.environment}] (${m.type})`);
  }
  console.log("");
}

if (MODE === "check") {
  console.log(`  --check: no export written.\n`);
  process.exit(missing.length ? 2 : 0);
}

console.log(`  Gathering Neon snapshot ...`);
const neon = neonSnapshot();
if (neon.error) console.log(`  ! Neon: ${neon.error}`);

const recipients = resolveRecipients();
console.log(`\n  Encrypting to ${recipients.length} recipient(s):`);
for (const r of recipients) console.log(`    - ${r.label}`);
if (recipients.length === 1) {
  console.log(
    `\n  ⚠ ONLY this Mac can decrypt this export. If the Mac is lost, so is the\n` +
      `    export. Add a successor public key to:\n      ${path.relative(REPO_ROOT, RECIPIENTS_FILE)}\n` +
      `    See docs/runbooks/break-glass.md step 3.`,
  );
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const payload = {
  schema: "conference-os/break-glass/1",
  exportedAt: new Date().toISOString(),
  exportedBy: whoami.trim(),
  host: os.hostname(),
  vercel: {
    projectId: link.projectId,
    projectName: link.projectName,
    orgId: link.orgId,
    inventory,
    scopes,
  },
  neon,
  git: {
    remote: (tryRun("git", ["remote", "get-url", "origin"], { cwd: REPO_ROOT }) ?? "").trim(),
    headAtExport: (tryRun("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT }) ?? "").trim(),
  },
  coverage: {
    recoveredCount: covered.length,
    unrecoverable: missing,
  },
};

fs.mkdirSync(OUT_DIR, { recursive: true, mode: 0o700 });
fs.chmodSync(OUT_DIR, 0o700);

const outFile = path.join(OUT_DIR, `cos-break-glass-${stamp}.json.age`);
const ageArgs = [];
for (const r of recipients) ageArgs.push("-r", r.key);
ageArgs.push("-o", outFile);

// Plaintext exists only in this process's memory and on age's stdin pipe.
const enc = spawnSync("age", ageArgs, { input: JSON.stringify(payload, null, 2), encoding: "utf8" });
if (enc.status !== 0) die(`age failed: ${enc.stderr}`);
fs.chmodSync(outFile, 0o600);

// Plaintext manifest: names and scopes only. No values, no value-derived data.
const manifest = {
  schema: "conference-os/break-glass-manifest/1",
  exportedAt: payload.exportedAt,
  encryptedFile: path.basename(outFile),
  recipients: recipients.map((r) => ({ label: r.label, key: r.key })),
  variableDeclarations: inventory
    .map((row) => ({ key: row.key, type: row.type, target: row.target, gitBranch: row.gitBranch ?? null }))
    .sort((a, b) => a.key.localeCompare(b.key) || String(a.gitBranch).localeCompare(String(b.gitBranch))),
  unrecoverable: missing,
  neonProjects: (neon.projects ?? []).map((p) => ({ id: p.id, name: p.name, orgName: p.orgName, branches: p.branches.map((b) => b.name) })),
};
const manifestFile = path.join(OUT_DIR, "manifest.json");
fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 });

console.log(`\n  ✓ encrypted export : ${outFile}`);
console.log(`  ✓ plaintext manifest: ${manifestFile}`);
console.log(`\n  Read a single value back with:`);
console.log(`    node scripts/read-credential.mjs --get DATABASE_URL --env production\n`);
