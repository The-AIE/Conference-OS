#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * ConferenceOS verification kit.
 *
 *   node verification/cli.mjs --help
 *   node verification/cli.mjs launch --owner <owner-id> --json
 *   node verification/cli.mjs doctor --owner <owner-id> --run <run-id> --json
 *   node verification/cli.mjs drive public-about --owner <owner-id> --run <run-id> --json
 *   node verification/cli.mjs drive health-readiness --owner <owner-id> --run <run-id> --json
 *   node verification/cli.mjs evidence --owner <owner-id> --run <run-id> --json
 *   node verification/cli.mjs cleanup --owner <owner-id> --run <run-id> --json
 *   node verification/cli.mjs cleanup --owner <owner-id> --run <run-id> --dry-run --json
 *   node verification/cli.mjs proof --owner <owner-id> --json
 *
 * --dry-run is required to plan a destructive action, and it still does not
 * perform one. Cleanup of an owned profile is scoped and keeps evidence.
 * The kit never kills by process name and never prints secret values.
 * CI, merge-on-green, preview, release, and Production boundaries stay
 * authoritative. This command is a builder self-check only.
 */

import { createKit } from "./lib/kit.mjs";
import { humanReport } from "./lib/result.mjs";
import { redact, stableStringify } from "./lib/redact.mjs";

const HELP = `ConferenceOS verification kit

Self-check an owned nonproduction instance. This does not replace quality,
build-e2e-required, DCO, review evidence, merge-on-green, the Integration
Preview, or an authorized release promotion.

Commands
  launch                  Start next start on an exclusive loopback port.
                          Refuses a build whose x-conferenceos-revision header
                          is missing or is not this checkout.
  doctor                  Read-only proof of pid, build revision, profile, and isolation.
  drive <feature-id>      Exercise one mapped feature through its UI or HTTP entry.
  evidence                Write a hash index of the run's retained evidence.
  cleanup                 Stop the owned pid and remove profile/data. Keeps evidence.
  feature-map             Fail closed on a missing, extra, or duplicate feature.
  proof                   launch, doctor, public-about, health-readiness, evidence, cleanup.

Flags
  --help                  Rich help. With --json, emit the machine-readable contract.
  --json                  Stable JSON on stdout and no other stdout.
  --dry-run               Plan a durable or external mutation. Do not perform it.
  --owner <id>            Required. The kit never guesses an owner.
  --run <id>              Required except for launch, which allocates one.
  --port <n>              Optional exclusive port. Shared ports, including 3111, are refused.
  --target <name>         Production targets are refused, including production and prod. There is no escape hatch.
  --state-root <dir>      Exclusive runs directory. Shared roots such as the temp root are refused.
  --destroy-evidence      Refused. With --dry-run, reports the refusal plan and deletes nothing.
  --kill-by-name          Always refused. The kit signals only a recorded pid
                          whose command is this owner, run, revision, profile,
                          port, and owned-server executable, and that pid owns
                          the listening port.

Features
  public-about            GET /about through HTTP and Playwright. Read-only.
  health-readiness        GET and HEAD /api/health. No database call.

Examples
  node verification/cli.mjs launch --owner grok-2203 --json
  node verification/cli.mjs doctor --owner grok-2203 --run <run-id> --json
  node verification/cli.mjs drive public-about --owner grok-2203 --run <run-id> --json
  node verification/cli.mjs drive health-readiness --owner grok-2203 --run <run-id> --json
  node verification/cli.mjs evidence --owner grok-2203 --run <run-id> --json
  node verification/cli.mjs cleanup --owner grok-2203 --run <run-id> --dry-run --json
  node verification/cli.mjs proof --owner grok-2203 --json

Exit codes
  0  the command succeeded
  1  the command failed closed
  2  usage error
`;

/**
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  /** @type {Record<string, string | boolean | number | null>} */
  const flags = {
    json: false,
    dryRun: false,
    help: false,
    destroyEvidence: false,
    killByName: false,
    ownerId: null,
    runId: null,
    port: null,
    target: null,
    stateRoot: null,
    repoRoot: null,
    featureMapDir: null,
  };
  /** @type {string[]} */
  const positionals = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") flags.json = true;
    else if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--help" || arg === "-h") flags.help = true;
    else if (arg === "--destroy-evidence") flags.destroyEvidence = true;
    else if (arg === "--kill-by-name") flags.killByName = true;
    else if (arg === "--owner") flags.ownerId = argv[++index] ?? "";
    else if (arg === "--run") flags.runId = argv[++index] ?? "";
    else if (arg === "--port") flags.port = argv[++index] ?? "";
    else if (arg === "--target") flags.target = argv[++index] ?? "";
    else if (arg === "--state-root") flags.stateRoot = argv[++index] ?? "";
    else if (arg === "--repo-root") flags.repoRoot = argv[++index] ?? "";
    else if (arg === "--feature-map") flags.featureMapDir = argv[++index] ?? "";
    else if (arg.startsWith("--")) {
      return { error: `Unknown flag ${arg}` };
    } else positionals.push(arg);
  }
  return {
    command: positionals[0] ?? "help",
    featureId: positionals[1] ?? null,
    extra: positionals.slice(2),
    flags,
  };
}

/**
 * @param {string[]} argv
 * @param {ReturnType<typeof createKit>} [kit]
 */
export async function runCli(argv, kit = createKit()) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    return {
      exitCode: 2,
      body: stableStringify({
        ok: false,
        command: "usage",
        code: "usage",
        errors: ["usage"],
        messages: [parsed.error],
        ownerId: null,
        runId: null,
        revision: null,
        featureId: null,
        dryRun: false,
        data: {},
      }),
      json: true,
    };
  }
  if (parsed.extra.length > 0) {
    return {
      exitCode: 2,
      body: stableStringify({
        ok: false,
        command: parsed.command,
        code: "usage",
        errors: ["usage"],
        messages: ["Unexpected positional arguments."],
        ownerId: null,
        runId: null,
        revision: null,
        featureId: parsed.featureId,
        dryRun: parsed.flags.dryRun === true,
        data: {},
      }),
      json: true,
    };
  }
  if (parsed.flags.help === true || parsed.command === "help") {
    const payload = kit.help();
    return {
      exitCode: 0,
      body: parsed.flags.json === true ? stableStringify(payload) : `${HELP}\n`,
      json: parsed.flags.json === true,
    };
  }
  const options = {
    ownerId: parsed.flags.ownerId || null,
    runId: parsed.flags.runId || null,
    port: parsed.flags.port == null || parsed.flags.port === "" ? null : Number(parsed.flags.port),
    target: parsed.flags.target,
    stateRoot: parsed.flags.stateRoot || null,
    repoRoot: parsed.flags.repoRoot || null,
    featureMapDir: parsed.flags.featureMapDir || null,
    dryRun: parsed.flags.dryRun === true,
    destroyEvidence: parsed.flags.destroyEvidence === true,
    killByName: parsed.flags.killByName === true,
    featureId: parsed.command === "drive" ? parsed.featureId : null,
  };
  if (parsed.command === "drive" && !parsed.featureId) {
    return {
      exitCode: 2,
      body: stableStringify({
        ok: false,
        command: "drive",
        code: "usage",
        errors: ["usage"],
        messages: ["drive requires a feature id."],
        ownerId: options.ownerId,
        runId: options.runId,
        revision: null,
        featureId: null,
        dryRun: options.dryRun,
        data: {},
      }),
      json: true,
    };
  }
  const handlers = {
    launch: kit.launch,
    doctor: kit.doctor,
    drive: kit.drive,
    evidence: kit.evidence,
    cleanup: kit.cleanup,
    "feature-map": kit.featureMap,
    proof: kit.proof,
  };
  const handler = handlers[parsed.command];
  if (!handler) {
    return {
      exitCode: 2,
      body: stableStringify({
        ok: false,
        command: parsed.command,
        code: "usage",
        errors: ["usage"],
        messages: [`Unknown command ${parsed.command}.`],
        ownerId: null,
        runId: null,
        revision: null,
        featureId: null,
        dryRun: options.dryRun,
        data: {},
      }),
      json: true,
    };
  }
  let payload;
  try {
    payload = await handler(options);
  } catch {
    payload = {
      ok: false,
      command: parsed.command,
      code: "evidence-unreadable",
      errors: ["evidence-unreadable"],
      messages: ["The command failed before it could finish. No stack or file contents were recorded."],
      ownerId: options.ownerId,
      runId: options.runId,
      revision: null,
      featureId: options.featureId,
      dryRun: options.dryRun,
      data: {
        remediation: "Retry the command. If evidence contains a directory or an unreadable entry, replace it with a regular file and rerun evidence --json.",
      },
    };
  }
  return {
    exitCode: payload.ok ? 0 : 1,
    body: parsed.flags.json === true ? stableStringify(payload) : humanReport(payload),
    json: parsed.flags.json === true,
  };
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith("cli.mjs");
if (invokedDirectly) {
  runCli(process.argv.slice(2))
    .then((outcome) => {
      process.stdout.write(outcome.body.endsWith("\n") ? outcome.body : `${outcome.body}\n`);
      process.exit(outcome.exitCode);
    })
    .catch((error) => {
      if (process.argv.includes("--json")) {
        process.stdout.write(stableStringify({
          ok: false,
          command: "verification",
          code: "evidence-unreadable",
          errors: ["evidence-unreadable"],
          messages: ["The command failed before it could finish. No stack or file contents were recorded."],
          ownerId: null,
          runId: null,
          revision: null,
          featureId: null,
          dryRun: false,
          data: {
            remediation: "Retry the command. If evidence contains a directory or an unreadable entry, replace it with a regular file and rerun evidence --json.",
          },
        }));
        process.exit(1);
      }
      const message = redact(error instanceof Error ? error.message : "verification kit failed");
      process.stderr.write(`${message}\n`);
      process.exit(1);
    });
}
