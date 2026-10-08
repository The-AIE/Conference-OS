/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { validateFeatureMap } from "./feature-map.mjs";
import {
  allocatePort,
  isInside,
  isIsolatedPort,
  isOwnerId,
  isRunId,
  portOwnedElsewhere,
  resolveStrict,
  stateRootProblem,
} from "./isolation.mjs";
import {
  inspectOwnedProcess,
  listListenPids,
  readParentPid,
  readProcessCommand,
  signalOwnedProcess,
} from "./ownership.mjs";
import { redact, stableStringify } from "./redact.mjs";
import { result } from "./result.mjs";
import { classifyTarget } from "./target.mjs";

const FEATURE_IDS = Object.freeze({
  publicAbout: "public-about",
  health: "health-readiness",
});

/** Response header stamped into the production bundle. Not a runtime echo. */
const BUILD_REVISION_HEADER = "x-conferenceos-revision";

/**
 * @param {object} [overrides]
 */
export function createKit(overrides = {}) {
  const deps = {
    cwd: process.cwd(),
    env: process.env,
    fetch: globalThis.fetch,
    now: () => new Date(),
    gitRevision: defaultGitRevision,
    readCommand: readProcessCommand,
    parentPid: readParentPid,
    listListenPids,
    signal: (pid, signal) => process.kill(pid, signal),
    processAlive: defaultProcessAlive,
    startServer: null,
    browse: defaultBrowse,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    readyTimeoutMs: 120_000,
    allocatePort,
    ...overrides,
  };
  if (!deps.startServer) deps.startServer = (info) => defaultStartServer(info, deps);

  return {
    help: () => helpResult(),
    featureMap: (options = {}) => featureMap(options, deps),
    launch: (options = {}) => launch(options, deps),
    doctor: (options = {}) => doctor(options, deps),
    drive: (options = {}) => drive(options, deps),
    evidence: (options = {}) => evidence(options, deps),
    cleanup: (options = {}) => cleanup(options, deps),
    proof: (options = {}) => proofSequence(options, deps),
  };
}

export function helpResult() {
  return result({
    ok: true,
    command: "help",
    code: "ok",
    messages: [
      "ConferenceOS verification kit. Self-check only; CI, merge-on-green, preview, release, and Production boundaries stay authoritative.",
      "Commands: launch, doctor, drive <feature-id>, evidence, cleanup, feature-map, proof.",
      "Every command accepts --help and --json. --dry-run plans a durable or external mutation and does not perform it.",
      "Destructive actions refuse unless --dry-run is set, and even then they are not performed.",
      "Cleanup is ownership-scoped: it signals the recorded pid only when that command is this owner, run, revision, profile, port, and owned-server executable, and that pid owns the listening port. It never kills by process name. Evidence, including browser screenshots, is kept.",
      "doctor is read-only toward the app and database. It proves the owned pid, the build revision header, and the profile, and refuses Production markers and stale builds.",
      "Mapped features: public-about (GET /about) and health-readiness (GET and HEAD /api/health).",
    ],
    data: {
      commands: [
        "cleanup",
        "doctor",
        "drive",
        "evidence",
        "feature-map",
        "launch",
        "proof",
      ],
      features: [FEATURE_IDS.health, FEATURE_IDS.publicAbout],
    },
  });
}

/**
 * @param {object} options
 * @param {ReturnType<typeof bindDeps>} deps
 */
function featureMap(options, deps) {
  const repoRoot = options.repoRoot ?? deps.cwd;
  const dir = options.featureMapDir ?? path.join(repoRoot, "verification", "feature-map");
  const checked = validateFeatureMap(dir);
  return result({
    ok: checked.ok,
    command: "feature-map",
    code: checked.ok ? "ok" : checked.errors[0],
    errors: checked.errors,
    messages: checked.ok
      ? ["Feature map index matches the per-feature files."]
      : ["Feature map failed closed."],
    data: { features: checked.order ?? [] },
  });
}

/**
 * @param {object} options
 * @param {object} deps
 */
async function launch(options, deps) {
  const command = "launch";
  const identity = requireOwner(options, command);
  if (!identity.ok) return identity.result;
  const located = locate(options, deps, command, identity.ownerId, options.runId ?? newRunId(deps));
  if (!located.ok) return located.result;
  const target = classifyTarget({
    env: options.env ?? deps.env,
    repoRoot: located.repoRoot,
    explicitTarget: options.target ?? null,
  });
  if (!target.ok) {
    return result({
      ok: false,
      command,
      code: "production-target",
      errors: target.errors,
      messages: target.messages,
      ownerId: identity.ownerId,
      dryRun: options.dryRun === true,
    });
  }
  const revision = deps.gitRevision(located.repoRoot);
  if (!revision) {
    return fail(command, "missing-prerequisite", {
      ownerId: identity.ownerId,
      messages: ["git revision is unavailable, so the instance cannot be pinned."],
    });
  }
  let port = options.port == null ? null : Number(options.port);
  if (port == null) {
    if (options.dryRun === true) {
      port = 41000;
    } else {
      try {
        port = await deps.allocatePort();
      } catch {
        return fail(command, "missing-isolation", {
          ownerId: identity.ownerId,
          messages: ["No exclusive loopback port could be allocated."],
        });
      }
    }
  }
  if (!isIsolatedPort(port)) {
    return fail(command, "missing-isolation", {
      ownerId: identity.ownerId,
      messages: ["The requested port is shared or not an exclusive high port."],
    });
  }
  if (portOwnedElsewhere(located.stateRoot, located.paths.runDir, port)) {
    return fail(command, "missing-isolation", {
      ownerId: identity.ownerId,
      messages: ["Another owned run already claims that port."],
    });
  }
  if (options.dryRun === true) {
    return result({
      ok: true,
      command,
      code: "ok",
      dryRun: true,
      ownerId: identity.ownerId,
      runId: located.runId,
      revision,
      messages: ["Dry run: server was not started and no run directory was written."],
      data: {
        port,
        database: target.database,
        performed: false,
      },
    });
  }
  const buildId = path.join(located.repoRoot, ".next", "BUILD_ID");
  if (!existsSync(buildId)) {
    return fail(command, "missing-prerequisite", {
      ownerId: identity.ownerId,
      runId: located.runId,
      messages: ["A local production build is required before launch."],
    });
  }
  try {
    mkdirSync(path.dirname(located.paths.runDir), { recursive: true });
    mkdirSync(located.paths.runDir);
    mkdirSync(located.paths.profileDir);
    mkdirSync(located.paths.dataDir);
    mkdirSync(located.paths.evidenceDir);
  } catch {
    return fail(command, "missing-isolation", {
      ownerId: identity.ownerId,
      runId: located.runId,
      messages: ["The run directory already exists or could not be created exclusively."],
    });
  }
  writeFileSync(path.join(located.paths.profileDir, "revision"), `${revision}\n`);
  writeFileSync(path.join(located.paths.profileDir, "owner"), `${identity.ownerId}\n`);
  writeFileSync(path.join(located.paths.profileDir, "run"), `${located.runId}\n`);
  const baseUrl = `http://127.0.0.1:${port}`;
  const started = await deps.startServer({
    repoRoot: located.repoRoot,
    runDir: located.paths.runDir,
    profileDir: located.paths.profileDir,
    evidenceDir: located.paths.evidenceDir,
    port,
    runId: located.runId,
    ownerId: identity.ownerId,
    revision,
    baseUrl,
    env: options.env ?? deps.env,
  });
  if (!started || started.ok !== true || !Number.isInteger(started.pid)) {
    writeJson(path.join(located.paths.evidenceDir, "launch.json"), { ok: false, code: "missing-prerequisite" });
    rmOwned(located.paths.profileDir, located.paths.runDir);
    rmOwned(located.paths.dataDir, located.paths.runDir);
    return fail(command, "missing-prerequisite", {
      ownerId: identity.ownerId,
      runId: located.runId,
      revision,
      messages: ["Owned server did not become ready."],
    });
  }
  const stamped = await readBuildRevision(baseUrl, deps.fetch);
  if (!stamped.ok || stamped.revision !== revision) {
    await stopOwned({
      pid: started.pid,
      runId: located.runId,
      ownerId: identity.ownerId,
      revision,
      profile: located.paths.profileDir,
      port,
      executable: ownedExecutable(located.repoRoot),
      deps,
    });
    rmOwned(located.paths.profileDir, located.paths.runDir);
    rmOwned(located.paths.dataDir, located.paths.runDir);
    const payload = fail(command, "stale-build", {
      ownerId: identity.ownerId,
      runId: located.runId,
      revision,
      messages: [
        "The running build has no x-conferenceos-revision header, or it does not match this checkout. Rebuild with npm run build. A runtime env value is not accepted.",
      ],
      data: {
        remediation: "Run npm run build in this checkout, then launch again. Do not restamp a stale .next directory.",
      },
    });
    writeJson(path.join(located.paths.evidenceDir, "launch.json"), payload);
    return payload;
  }
  const manifest = {
    ownerId: identity.ownerId,
    runId: located.runId,
    port,
    revision,
    baseUrl,
    pid: started.pid,
    createdAt: deps.now().toISOString(),
    database: target.database,
  };
  writeJson(located.paths.manifestPath, manifest);
  writeJson(path.join(located.paths.profileDir, "instance.json"), {
    pid: started.pid,
    runId: located.runId,
    ownerId: identity.ownerId,
    port,
    revision,
  });
  const payload = result({
    ok: true,
    command,
    code: "ok",
    ownerId: identity.ownerId,
    runId: located.runId,
    revision,
    messages: ["Owned instance is listening on loopback."],
    data: { port, baseUrl, database: target.database, pid: started.pid },
  });
  writeJson(path.join(located.paths.evidenceDir, "launch.json"), payload);
  return payload;
}

/**
 * @param {object} options
 * @param {object} deps
 */
async function doctor(options, deps) {
  const command = "doctor";
  const opened = openRun(options, deps, command);
  if (!opened.ok) return opened.result;
  const { paths, manifest, ownerId, runId } = opened;
  /** @type {string[]} */
  const errors = [];
  const messages = [];
  const revision = deps.gitRevision(opened.repoRoot);
  if (!revision || revision !== manifest.revision) {
    errors.push("missing-isolation");
    messages.push("Running revision does not match the owned profile.");
  }
  const profileRevision = readTrim(path.join(paths.profileDir, "revision"));
  const profileOwner = readTrim(path.join(paths.profileDir, "owner"));
  const profileRun = readTrim(path.join(paths.profileDir, "run"));
  if (profileRevision !== manifest.revision || profileOwner !== ownerId || profileRun !== runId) {
    errors.push("ambiguous-ownership");
    messages.push("Profile owner, run, or revision does not match the manifest.");
  }
  let instance;
  try {
    instance = JSON.parse(readFileSync(path.join(paths.profileDir, "instance.json"), "utf8"));
  } catch {
    instance = null;
  }
  if (
    !instance ||
    instance.pid !== manifest.pid ||
    instance.runId !== runId ||
    instance.ownerId !== ownerId ||
    instance.revision !== manifest.revision ||
    instance.port !== manifest.port
  ) {
    errors.push("ambiguous-ownership");
    messages.push("Instance record does not match the manifest.");
  }
  if (!isInside(paths.runDir, paths.profileDir)) {
    errors.push("missing-isolation");
    messages.push("Profile directory escapes the run directory.");
  }
  if (manifest.baseUrl !== `http://127.0.0.1:${manifest.port}` || !isIsolatedPort(manifest.port)) {
    errors.push("missing-isolation");
    messages.push("Instance is not bound to an exclusive loopback port.");
  }
  const target = classifyTarget({
    env: options.env ?? deps.env,
    repoRoot: opened.repoRoot,
    explicitTarget: options.target ?? null,
  });
  if (!target.ok) {
    errors.push("production-target");
    messages.push(...target.messages);
  }
  const owned = inspectOwnedProcess(ownedProcessOptions(opened, deps));
  const listenerChecked = owned.ok === true && owned.code === "ok";
  if (!listenerChecked) {
    errors.push(owned.code === "unsafe-cleanup" ? "unsafe-cleanup" : "ambiguous-ownership");
    messages.push("Recorded pid is not the live owned server for this owner, run, revision, profile, and port.");
  }
  let healthOk = false;
  let buildRevision = "";
  try {
    const response = await deps.fetch(`${manifest.baseUrl}/api/health`, { method: "GET" });
    const body = await response.json();
    buildRevision = String(response.headers.get(BUILD_REVISION_HEADER) ?? "").trim();
    healthOk = response.status === 200 && body && body.ok === true && body.status === "healthy" && Object.keys(body).length === 2;
  } catch {
    healthOk = false;
  }
  if (!healthOk) {
    errors.push("missing-prerequisite");
    messages.push("Owned instance did not return the public health contract.");
  } else if (!revision || buildRevision !== revision || buildRevision !== manifest.revision) {
    errors.push("stale-build");
    messages.push(
      "The running build's x-conferenceos-revision header is absent or does not match this checkout. Rebuild with npm run build. A runtime env value is not accepted.",
    );
  }
  const map = validateFeatureMap(options.featureMapDir ?? path.join(opened.repoRoot, "verification", "feature-map"));
  if (!map.ok) {
    errors.push(...map.errors);
    messages.push("Feature map is not consistent.");
  }
  const unique = [...new Set(errors)];
  const payload = result({
    ok: unique.length === 0,
    command,
    code: unique.length === 0 ? "ok" : unique[0],
    errors: unique,
    messages: unique.length === 0 ? ["Owned nonproduction instance, revision, and profile match."] : messages,
    ownerId,
    runId,
    revision: manifest.revision,
    data: {
      database: target.database,
      port: manifest.port,
      profile: unique.includes("ambiguous-ownership") ? "unproven" : "owned",
      listener: listenerChecked ? "checked" : "unproven",
      buildRevision: buildRevision || null,
    },
  });
  writeJson(path.join(paths.evidenceDir, "doctor.json"), payload);
  return payload;
}

/**
 * @param {object} options
 * @param {object} deps
 */
async function drive(options, deps) {
  const command = "drive";
  const featureId = options.featureId ?? null;
  const opened = openRun(options, deps, command, featureId);
  if (!opened.ok) return opened.result;
  const map = validateFeatureMap(options.featureMapDir ?? path.join(opened.repoRoot, "verification", "feature-map"));
  if (!map.ok) {
    return fail(command, map.errors[0], {
      ownerId: opened.ownerId,
      runId: opened.runId,
      featureId,
      errors: map.errors,
      messages: ["Feature map failed closed."],
    });
  }
  const feature = featureId ? map.features[featureId] : null;
  if (!feature) {
    return fail(command, "feature-missing", {
      ownerId: opened.ownerId,
      runId: opened.runId,
      featureId,
      messages: ["Feature id is not in the map."],
    });
  }
  const doctorPath = path.join(opened.paths.evidenceDir, "doctor.json");
  let doctorRecord = null;
  try {
    doctorRecord = JSON.parse(readFileSync(doctorPath, "utf8"));
  } catch {
    doctorRecord = null;
  }
  if (!doctorRecord || doctorRecord.ok !== true) {
    return fail(command, "missing-doctor", {
      ownerId: opened.ownerId,
      runId: opened.runId,
      featureId,
      messages: ["drive refuses to run until doctor has passed for this run."],
    });
  }
  if (feature.mutation === "destructive") {
    if (options.dryRun !== true) {
      return fail(command, "destructive-without-dry-run", {
        ownerId: opened.ownerId,
        runId: opened.runId,
        featureId,
        messages: ["Destructive drive refuses to run without --dry-run, and --dry-run does not perform it."],
      });
    }
    const planned = result({
      ok: true,
      command,
      code: "ok",
      dryRun: true,
      ownerId: opened.ownerId,
      runId: opened.runId,
      featureId,
      messages: ["Dry run: destructive drive was not performed."],
      data: { performed: false },
    });
    writeJson(path.join(opened.paths.evidenceDir, `drive-${featureId}.json`), planned);
    return planned;
  }
  const target = classifyTarget({
    env: options.env ?? deps.env,
    repoRoot: opened.repoRoot,
    explicitTarget: options.target ?? null,
  });
  if (!target.ok) {
    return fail(command, "production-target", {
      ownerId: opened.ownerId,
      runId: opened.runId,
      featureId,
      errors: target.errors,
      messages: target.messages,
    });
  }
  /** @type {object[]} */
  const observed = [];
  for (const entry of feature.entryPoints) {
    let response;
    try {
      response = await deps.fetch(`${opened.manifest.baseUrl}${entry.path}`, {
        method: entry.method,
        redirect: "manual",
      });
    } catch {
      return fail(command, "missing-prerequisite", {
        ownerId: opened.ownerId,
        runId: opened.runId,
        featureId,
        messages: [`${entry.method} ${entry.path} could not be requested.`],
      });
    }
    const text = entry.method === "HEAD" ? "" : await response.text();
    const markers = {};
    const includes = Array.isArray(entry.expect.bodyIncludes) ? entry.expect.bodyIncludes : [];
    for (const marker of includes) markers[marker] = text.includes(marker);
    let jsonOk = true;
    if (entry.expect.jsonEquals) {
      try {
        jsonOk = stableStringify(JSON.parse(text)) === stableStringify(entry.expect.jsonEquals);
      } catch {
        jsonOk = false;
      }
    }
    const statusOk = response.status === entry.expect.httpStatus;
    const includesOk = includes.every((marker) => markers[marker] === true);
    /** @type {Record<string, unknown>} */
    const observation = {
      method: entry.method,
      path: entry.path,
      status: response.status,
      statusOk,
      includesOk,
      jsonOk,
      markers,
    };
    if (!statusOk || !includesOk || !jsonOk) {
      observed.push(observation);
      const payload = fail(command, "missing-prerequisite", {
        ownerId: opened.ownerId,
        runId: opened.runId,
        featureId,
        messages: [`${entry.method} ${entry.path} did not match the feature contract.`],
        data: { observed },
      });
      writeJson(path.join(opened.paths.evidenceDir, `drive-${featureId}.json`), payload);
      return payload;
    }
    if (entry.kind === "ui") {
      let browsed;
      try {
        browsed = await deps.browse({
          baseUrl: opened.manifest.baseUrl,
          path: entry.path,
          bodyIncludes: includes,
          evidenceDir: opened.paths.evidenceDir,
          artifactName: browserArtifactName(entry.path),
        });
      } catch (error) {
        const payload = fail(command, "missing-prerequisite", {
          ownerId: opened.ownerId,
          runId: opened.runId,
          featureId,
          messages: [`UI drive could not start: ${redact(error instanceof Error ? error.message : "browse-failed")}`],
        });
        writeJson(path.join(opened.paths.evidenceDir, `drive-${featureId}.json`), payload);
        return payload;
      }
      const browser = acceptedBrowserEvidence(browsed, opened.manifest.baseUrl, opened.paths.evidenceDir);
      observation.browser = browser;
      observed.push(observation);
      if (!browser) {
        const payload = fail(command, "missing-prerequisite", {
          ownerId: opened.ownerId,
          runId: opened.runId,
          featureId,
          messages: [
            "Playwright browser evidence is missing. An HTTP response alone does not prove the UI drive.",
          ],
          data: {
            remediation: "Re-run the UI drive so the receipt keeps the engine, final URL, title, selector counts, and screenshot hash.",
          },
        });
        writeJson(path.join(opened.paths.evidenceDir, `drive-${featureId}.json`), payload);
        return payload;
      }
    } else {
      observed.push(observation);
    }
  }
  const payload = result({
    ok: true,
    command,
    code: "ok",
    ownerId: opened.ownerId,
    runId: opened.runId,
    featureId,
    revision: opened.manifest.revision,
    messages: [`Observed ${featureId}.`],
    data: { observed, endState: feature.endState },
  });
  writeJson(path.join(opened.paths.evidenceDir, `drive-${featureId}.json`), payload);
  return payload;
}

/**
 * @param {object} options
 * @param {object} deps
 */
function evidence(options, deps) {
  const command = "evidence";
  const opened = openRun(options, deps, command);
  if (!opened.ok) return opened.result;
  const doctorPath = path.join(opened.paths.evidenceDir, "doctor.json");
  let doctorRecord = null;
  try {
    doctorRecord = JSON.parse(readFileSync(doctorPath, "utf8"));
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT"
      ? "missing-doctor"
      : "malformed-json";
    return fail(command, code, {
      ownerId: opened.ownerId,
      runId: opened.runId,
      messages: ["Evidence requires a passing doctor record."],
    });
  }
  if (!doctorRecord || doctorRecord.ok !== true) {
    return fail(command, "missing-doctor", {
      ownerId: opened.ownerId,
      runId: opened.runId,
      messages: ["doctor record is missing or not passing."],
    });
  }
  let entries;
  try {
    entries = readdirSync(opened.paths.evidenceDir, { withFileTypes: true })
      .filter((entry) => entry.name !== "index.json")
      .sort((left, right) => left.name.localeCompare(right.name));
  } catch {
    return fail(command, "evidence-unreadable", {
      ownerId: opened.ownerId,
      runId: opened.runId,
      messages: ["Evidence directory could not be listed. No file contents were read."],
      data: {
        remediation: "Restore the run evidence directory and rerun evidence --json.",
      },
    });
  }
  /** @type {{ name: string, sha256: string }[]} */
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) {
      return fail(command, "evidence-unreadable", {
        ownerId: opened.ownerId,
        runId: opened.runId,
        messages: [`Evidence entry ${redact(entry.name)} is not a file. The kit did not read its contents.`],
        data: {
          remediation: "Remove directory entries from the evidence directory and rerun evidence --json.",
        },
      });
    }
    try {
      const bytes = readFileSync(path.join(opened.paths.evidenceDir, entry.name));
      files.push({
        name: entry.name,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
    } catch {
      return fail(command, "evidence-unreadable", {
        ownerId: opened.ownerId,
        runId: opened.runId,
        messages: [`Evidence entry ${redact(entry.name)} could not be hashed. The kit did not include its contents.`],
        data: {
          remediation: "Replace the unreadable evidence entry with a regular file and rerun evidence --json.",
        },
      });
    }
  }
  const payload = result({
    ok: true,
    command,
    code: "ok",
    ownerId: opened.ownerId,
    runId: opened.runId,
    revision: opened.manifest.revision,
    messages: ["Evidence index records the run without removing it."],
    data: { files },
  });
  writeJson(path.join(opened.paths.evidenceDir, "index.json"), payload);
  return payload;
}

/**
 * @param {object} plan
 * @param {string} runDir
 * @param {string} evidenceDir
 * @returns {string | null}
 */
export function assertCleanupPlanSafe(plan, runDir, evidenceDir) {
  if (plan.killByName === true) return "unsafe-cleanup";
  if (!Array.isArray(plan.delete)) return "unsafe-cleanup";
  const root = resolveStrict(runDir);
  const evidence = resolveStrict(evidenceDir);
  if (!root.ok || !evidence.ok) return "unsafe-cleanup";
  for (const target of plan.delete) {
    if (typeof target !== "string") return "unsafe-cleanup";
    const resolved = resolveStrict(target);
    if (!resolved.ok || !isInside(root.path, resolved.path)) return "unsafe-cleanup";
    const hitsEvidence =
      resolved.path === evidence.path ||
      isInside(evidence.path, resolved.path) ||
      isInside(resolved.path, evidence.path);
    if (hitsEvidence) return "missing-evidence-retention";
  }
  return null;
}

/**
 * @param {object} options
 * @param {object} deps
 */
async function cleanup(options, deps) {
  const command = "cleanup";
  if (options.killByName === true) {
    return fail(command, "unsafe-cleanup", {
      ownerId: options.ownerId ?? null,
      runId: options.runId ?? null,
      messages: ["Refusing to kill by process name."],
    });
  }
  const opened = openRun(options, deps, command);
  if (!opened.ok) return opened.result;
  const plan = {
    killByName: false,
    delete: [opened.paths.profileDir, opened.paths.dataDir],
    signalPid: opened.manifest.pid,
  };
  if (options.destroyEvidence === true) {
    if (options.dryRun !== true) {
      return fail(command, "destructive-without-dry-run", {
        ownerId: opened.ownerId,
        runId: opened.runId,
        messages: ["Refusing to delete evidence without --dry-run. --dry-run still does not delete it."],
      });
    }
    return result({
      ok: true,
      command,
      code: "ok",
      dryRun: true,
      ownerId: opened.ownerId,
      runId: opened.runId,
      messages: ["Dry run: evidence deletion was not performed."],
      data: { performed: false, evidenceRetained: true },
    });
  }
  const unsafe = assertCleanupPlanSafe(plan, opened.paths.runDir, opened.paths.evidenceDir);
  if (unsafe) {
    return fail(command, unsafe, {
      ownerId: opened.ownerId,
      runId: opened.runId,
      messages: ["Cleanup plan is not ownership-scoped."],
    });
  }
  if (options.dryRun === true) {
    const payload = result({
      ok: true,
      command,
      code: "ok",
      dryRun: true,
      ownerId: opened.ownerId,
      runId: opened.runId,
      messages: ["Dry run: process was not signaled and profile data was not removed."],
      data: { performed: false, wouldDelete: ["data", "profile"], evidenceRetained: true },
    });
    writeJson(path.join(opened.paths.evidenceDir, "cleanup.json"), payload);
    return payload;
  }
  const signaled = signalOwnedProcess(ownedProcessOptions(opened, deps));
  if (!signaled.ok) {
    return fail(command, signaled.code, {
      ownerId: opened.ownerId,
      runId: opened.runId,
      messages: [
        "Refusing to signal a pid that is not this owner, run, revision, profile, executable, and listening port.",
      ],
    });
  }
  if (signaled.code === "ok") await deps.sleep(200);
  rmOwned(opened.paths.profileDir, opened.paths.runDir);
  rmOwned(opened.paths.dataDir, opened.paths.runDir);
  const retained = existsSync(opened.paths.evidenceDir);
  if (!retained) {
    return fail(command, "missing-evidence-retention", {
      ownerId: opened.ownerId,
      runId: opened.runId,
      messages: ["Evidence directory was not retained."],
    });
  }
  const payload = result({
    ok: true,
    command,
    code: "ok",
    ownerId: opened.ownerId,
    runId: opened.runId,
    revision: opened.manifest.revision,
    messages: ["Owned profile and data removed. Evidence retained."],
    data: {
      performed: true,
      evidenceRetained: true,
      profileRemoved: !existsSync(opened.paths.profileDir),
      dataRemoved: !existsSync(opened.paths.dataDir),
    },
  });
  writeJson(path.join(opened.paths.evidenceDir, "cleanup.json"), payload);
  return payload;
}

/**
 * Launch, doctor, public drive, health observation, evidence, then cleanup.
 * The return value is the post-cleanup assertion, including when an earlier
 * step failed and cleanup still ran.
 *
 * @param {object} options
 * @param {object} deps
 */
async function proofSequence(options, deps) {
  const ownerId = options.ownerId;
  const launched = await launch({ ...options, ownerId }, deps);
  if (!launched.ok) return { ...launched, command: "proof" };
  const runId = launched.runId;
  /** @type {ReturnType<typeof result>} */
  let step = launched;
  const checked = await doctor({ ...options, ownerId, runId }, deps);
  if (checked.ok) {
    const pub = await drive({ ...options, ownerId, runId, featureId: FEATURE_IDS.publicAbout }, deps);
    if (pub.ok) {
      const health = await drive({ ...options, ownerId, runId, featureId: FEATURE_IDS.health }, deps);
      step = health.ok ? evidence({ ...options, ownerId, runId }, deps) : health;
    } else {
      step = pub;
    }
  } else {
    step = checked;
  }
  const cleaned = await cleanup({ ...options, ownerId, runId }, deps);
  const evidenceDir = path.join(
    options.stateRoot ?? path.join(options.repoRoot ?? deps.cwd, "verification", "runs"),
    ownerId,
    runId,
    "evidence",
  );
  const names = [
    "browser-about.png",
    "cleanup.json",
    "doctor.json",
    "drive-health-readiness.json",
    "drive-public-about.json",
    "index.json",
  ];
  const retained = names.every((name) => existsSync(path.join(evidenceDir, name))) && browserEvidenceRetained(evidenceDir);
  const profileGone = !existsSync(path.join(path.dirname(evidenceDir), "profile"));
  const ok = step.ok === true && cleaned.ok === true && retained && profileGone;
  const code = ok
    ? "ok"
    : step.ok !== true
      ? step.code
      : cleaned.ok !== true
        ? cleaned.code
        : "missing-evidence-retention";
  const payload = result({
    ok,
    command: "proof",
    code,
    errors: ok ? [] : [code],
    ownerId,
    runId,
    revision: launched.revision,
    messages: [
      ok
        ? "Launch, doctor, public drive, health observation, evidence, and cleanup completed. Proof remains."
        : "Disposable proof did not complete.",
    ],
    data: {
      evidenceDir,
      proofFile: path.join(evidenceDir, "proof.json"),
      retained,
      profileRemoved: profileGone,
      step: step.code,
      cleanup: cleaned.code,
    },
  });
  if (existsSync(evidenceDir)) writeJson(path.join(evidenceDir, "proof.json"), payload);
  return payload;
}

/**
 * @param {string} repoRoot
 * @returns {string}
 */
function ownedExecutable(repoRoot) {
  return path.join(repoRoot, "verification", "owned-server.mjs");
}

/**
 * @param {object} opened
 * @param {object} deps
 */
function ownedProcessOptions(opened, deps) {
  return {
    pid: opened.manifest.pid,
    port: opened.manifest.port,
    runId: opened.runId,
    ownerId: opened.ownerId,
    revision: opened.manifest.revision,
    profile: opened.paths.profileDir,
    executable: ownedExecutable(opened.repoRoot),
    processAlive: deps.processAlive,
    listListenPids: deps.listListenPids,
    readCommand: deps.readCommand,
    parentPid: deps.parentPid,
    signal: deps.signal,
  };
}

/**
 * @param {object} options
 */
async function stopOwned(options) {
  const signaled = signalOwnedProcess({
    pid: options.pid,
    runId: options.runId,
    ownerId: options.ownerId,
    revision: options.revision,
    profile: options.profile,
    port: options.port,
    executable: options.executable,
    processAlive: options.deps.processAlive,
    listListenPids: options.deps.listListenPids,
    readCommand: options.deps.readCommand,
    parentPid: options.deps.parentPid,
    signal: options.deps.signal,
  });
  if (signaled.ok && signaled.code === "ok") await options.deps.sleep(50);
  return signaled;
}

/**
 * Read the revision baked into the built app. This is the response header,
 * not a runtime env echo and not `.next/BUILD_ID`.
 *
 * @param {string} baseUrl
 * @param {typeof fetch} fetchImpl
 */
async function readBuildRevision(baseUrl, fetchImpl) {
  try {
    const response = await fetchImpl(`${baseUrl}/api/health`, { method: "GET" });
    const revision = String(response.headers.get(BUILD_REVISION_HEADER) ?? "").trim();
    if (!revision) return { ok: false, revision: "" };
    return { ok: true, revision };
  } catch {
    return { ok: false, revision: "" };
  }
}

/**
 * @param {string} routePath
 * @returns {string}
 */
function browserArtifactName(routePath) {
  const slug = String(routePath ?? "")
    .replace(/^\/+|\/+$/g, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return "browser-page.png";
  return `browser-${slug}.png`;
}

/**
 * Accept browser evidence only when it can be told apart from an HTTP probe:
 * engine, version, mode, final URL, title, selector counts, and a screenshot
 * whose bytes match the recorded hash.
 *
 * @param {unknown} browsed
 * @param {string} baseUrl
 * @param {string} evidenceDir
 * @returns {Record<string, unknown> | null}
 */
function acceptedBrowserEvidence(browsed, baseUrl, evidenceDir) {
  if (!browsed || typeof browsed !== "object") return null;
  const record = /** @type {Record<string, unknown>} */ (browsed);
  if (record.ok !== true) return null;
  if (typeof record.engine !== "string" || !record.engine.trim()) return null;
  if (typeof record.version !== "string" || !record.version.trim()) return null;
  if (record.mode !== "headless" && record.mode !== "headed") return null;
  if (typeof record.finalUrl !== "string" || !record.finalUrl.startsWith(baseUrl)) return null;
  if (typeof record.title !== "string" || !record.title.trim()) return null;
  if (!record.selectors || typeof record.selectors !== "object" || Array.isArray(record.selectors)) return null;
  /** @type {Record<string, number>} */
  const selectors = {};
  for (const [name, count] of Object.entries(record.selectors)) {
    if (!Number.isInteger(count) || count < 0) return null;
    selectors[name] = /** @type {number} */ (count);
  }
  if ((selectors["#main-content"] ?? 0) < 1) return null;
  if (typeof record.artifactName !== "string" || !/^browser-[a-z0-9]+(?:-[a-z0-9]+)*\.png$/.test(record.artifactName)) {
    return null;
  }
  if (typeof record.screenshotSha256 !== "string" || !/^[0-9a-f]{64}$/.test(record.screenshotSha256)) return null;
  const artifactPath = path.join(evidenceDir, record.artifactName);
  if (!isInside(evidenceDir, artifactPath)) return null;
  let hash;
  try {
    hash = createHash("sha256").update(readFileSync(artifactPath)).digest("hex");
  } catch {
    return null;
  }
  if (hash !== record.screenshotSha256) return null;
  return {
    engine: record.engine,
    version: record.version,
    mode: record.mode,
    finalUrl: record.finalUrl,
    title: record.title,
    selectors,
    artifactName: record.artifactName,
    screenshotSha256: record.screenshotSha256,
  };
}

/**
 * @param {string} evidenceDir
 * @returns {boolean}
 */
function browserEvidenceRetained(evidenceDir) {
  try {
    const receipt = JSON.parse(readFileSync(path.join(evidenceDir, "drive-public-about.json"), "utf8"));
    const observed = receipt?.data?.observed;
    if (!Array.isArray(observed)) return false;
    const browser = observed.find((entry) => entry && entry.browser)?.browser;
    if (!browser || typeof browser.screenshotSha256 !== "string") return false;
    if (typeof browser.engine !== "string" || !browser.engine) return false;
    if (typeof browser.version !== "string" || !browser.version) return false;
    if (typeof browser.finalUrl !== "string" || !browser.finalUrl) return false;
    if (typeof browser.title !== "string" || !browser.title) return false;
    if (!browser.selectors || typeof browser.selectors !== "object") return false;
    const bytes = readFileSync(path.join(evidenceDir, "browser-about.png"));
    return createHash("sha256").update(bytes).digest("hex") === browser.screenshotSha256;
  } catch {
    return false;
  }
}

function defaultGitRevision(repoRoot) {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * @param {number} pid
 */
function defaultProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ESRCH") return false;
    return true;
  }
}

/**
 * @param {object} info
 * @param {object} deps
 */
async function defaultStartServer(info, deps) {
  const wrapper = path.join(info.repoRoot, "verification", "owned-server.mjs");
  const child = spawn(
    process.execPath,
    [
      wrapper,
      `--run-id=${info.runId}`,
      `--owner-id=${info.ownerId}`,
      `--port=${info.port}`,
      `--revision=${info.revision}`,
      `--profile=${info.profileDir}`,
      `--evidence=${info.evidenceDir}`,
      `--repo=${info.repoRoot}`,
    ],
    {
      cwd: info.repoRoot,
      env: info.env,
      detached: true,
      stdio: "ignore",
    },
  );
  child.unref();
  const ready = await waitForHealth(info.baseUrl, deps.readyTimeoutMs, deps.fetch, deps.sleep);
  if (!ready) {
    try {
      child.kill("SIGTERM");
    } catch {
      // The wrapper may already have exited. This is the spawn handle, not a name lookup.
    }
    return { ok: false, pid: child.pid };
  }
  return { ok: true, pid: child.pid };
}

/**
 * @param {string} baseUrl
 * @param {number} timeoutMs
 * @param {typeof fetch} fetchImpl
 * @param {(ms: number) => Promise<void>} sleep
 */
async function waitForHealth(baseUrl, timeoutMs, fetchImpl, sleep) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetchImpl(`${baseUrl}/api/health`);
      if (response.status === 200) {
        const body = await response.json();
        if (body && body.ok === true && body.status === "healthy") return true;
      }
    } catch {
      // Server is still binding.
    }
    await sleep(300);
  }
  return false;
}

/**
 * @param {{ baseUrl: string, path: string, bodyIncludes: string[], evidenceDir: string, artifactName: string }} input
 */
async function defaultBrowse(input) {
  if (!input || !/^browser-[a-z0-9]+(?:-[a-z0-9]+)*\.png$/.test(input.artifactName ?? "")) {
    return { ok: false };
  }
  const artifactPath = path.join(input.evidenceDir, input.artifactName);
  if (!isInside(input.evidenceDir, artifactPath)) return { ok: false };
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const response = await page.goto(`${input.baseUrl}${input.path}`, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    const status = response ? response.status() : 0;
    const content = await page.content();
    const title = await page.title();
    const mainCount = await page.locator("#main-content").count();
    /** @type {Record<string, number>} */
    const selectors = { "#main-content": mainCount };
    for (const marker of input.bodyIncludes ?? []) selectors[marker] = content.includes(marker) ? 1 : 0;
    await page.screenshot({ path: artifactPath, fullPage: true });
    const screenshotSha256 = createHash("sha256").update(readFileSync(artifactPath)).digest("hex");
    const markers = (input.bodyIncludes ?? []).every((marker) => content.includes(marker));
    return {
      ok: status === 200 && mainCount > 0 && markers,
      status,
      engine: "chromium",
      version: browser.version(),
      mode: "headless",
      finalUrl: page.url(),
      title,
      selectors,
      artifactName: input.artifactName,
      screenshotSha256,
    };
  } finally {
    await browser.close();
  }
}

/**
 * @param {object} options
 * @param {string} command
 */
function requireOwner(options, command) {
  if (!isOwnerId(options.ownerId)) {
    return {
      ok: false,
      result: fail(command, "ambiguous-ownership", {
        messages: ["Owner id is required. The kit does not guess one."],
      }),
    };
  }
  return { ok: true, ownerId: options.ownerId };
}

/**
 * @param {object} deps
 */
function newRunId(deps) {
  const stamp = deps.now().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "z").toLowerCase();
  return `run${stamp}-${randomBytes(4).toString("hex")}`;
}

/**
 * @param {object} options
 * @param {object} deps
 * @param {string} command
 * @param {string} ownerId
 * @param {string} runId
 */
function locate(options, deps, command, ownerId, runId) {
  if (!isRunId(runId)) {
    return {
      ok: false,
      result: fail(command, "ambiguous-ownership", {
        ownerId,
        messages: ["Run id is missing or invalid. The kit does not guess one."],
      }),
    };
  }
  const repoRoot = path.resolve(options.repoRoot ?? deps.cwd);
  if (typeof options.stateRoot === "string" && options.stateRoot.split(/[\\/]/).includes("..")) {
    return {
      ok: false,
      result: fail(command, "missing-isolation", {
        ownerId,
        runId,
        messages: ["State root contains a parent traversal. Pass a resolved exclusive directory."],
      }),
    };
  }
  const stateRoot = path.resolve(
    options.stateRoot ?? path.join(repoRoot, "verification", "runs"),
  );
  const problem = stateRootProblem(stateRoot, repoRoot);
  if (problem) {
    return {
      ok: false,
      result: fail(command, problem, {
        ownerId,
        runId,
        messages: ["State root is a shared directory. Choose an exclusive runs directory."],
      }),
    };
  }
  const runDir = path.join(stateRoot, ownerId, runId);
  return {
    ok: true,
    repoRoot,
    stateRoot,
    runId,
    paths: {
      runDir,
      profileDir: path.join(runDir, "profile"),
      dataDir: path.join(runDir, "data"),
      evidenceDir: path.join(runDir, "evidence"),
      manifestPath: path.join(runDir, "manifest.json"),
    },
  };
}

/**
 * @param {object} options
 * @param {object} deps
 * @param {string} command
 * @param {string | null} [featureId]
 */
function openRun(options, deps, command, featureId = null) {
  const identity = requireOwner(options, command);
  if (!identity.ok) return identity;
  if (!isRunId(options.runId)) {
    return {
      ok: false,
      result: fail(command, "ambiguous-ownership", {
        ownerId: identity.ownerId,
        featureId,
        messages: ["Run id is required. The kit does not pick one."],
      }),
    };
  }
  const located = locate(options, deps, command, identity.ownerId, options.runId);
  if (!located.ok) return located;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(located.paths.manifestPath, "utf8"));
  } catch {
    return {
      ok: false,
      result: fail(command, "missing-isolation", {
        ownerId: identity.ownerId,
        runId: options.runId,
        featureId,
        messages: ["No owned manifest exists for this owner and run."],
      }),
    };
  }
  if (!manifest || manifest.ownerId !== identity.ownerId || manifest.runId !== options.runId) {
    return {
      ok: false,
      result: fail(command, "ambiguous-ownership", {
        ownerId: identity.ownerId,
        runId: options.runId,
        featureId,
        messages: ["Manifest owner does not match the requested owner."],
      }),
    };
  }
  return {
    ok: true,
    ...located,
    ownerId: identity.ownerId,
    manifest,
  };
}

/**
 * @param {string} command
 * @param {string} code
 * @param {object} [fields]
 */
function fail(command, code, fields = {}) {
  return result({
    ok: false,
    command,
    code,
    ...fields,
  });
}

/**
 * @param {string} file
 * @param {unknown} value
 */
function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, stableStringify(value));
}

/**
 * @param {string} file
 * @returns {string | null}
 */
function readTrim(file) {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
}

/**
 * @param {string} target
 * @param {string} runDir
 */
function rmOwned(target, runDir) {
  if (!existsSync(target)) return;
  if (!isInside(runDir, target)) return;
  rmSync(target, { recursive: true, force: true });
}
