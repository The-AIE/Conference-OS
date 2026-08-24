/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

import {
  SCHEMA_PATH_EXACT_FILES,
  SCHEMA_PATH_PREFIXES,
  classifyChangedFiles,
  formatGithubOutput,
  isSchemaRelevantPath,
  schemaPathPosixEre,
} from "../../scripts/detect-schema-paths.mjs";

type DetectStep = {
  id?: string;
  run?: string;
  env?: Record<string, string>;
  if?: unknown;
};

type WorkflowJob = {
  steps?: DetectStep[];
  outputs?: Record<string, unknown>;
  if?: unknown;
  needs?: string | string[];
};

type WorkflowDoc = {
  jobs?: Record<string, WorkflowJob>;
};

const DETECT_SCHEMA_OUTPUT = "${{ steps.detect.outputs.schema }}";
const DEPENDABOT_EXCLUSION =
  "github.event.pull_request.user.login != 'dependabot[bot]'";
// A Dependabot lockfile or action bump must not provision a live Neon
// COW branch: cost with no rehearsal value, and npm ci from an untrusted
// lockfile against a provisioned database. This holds on
// pull_request_target independently of which secret store Dependabot sees.
const REHEARSAL_IF =
  "needs.detect-prisma-paths.outputs.schema == 'true' && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.login != 'dependabot[bot]'";

const repoRoot = process.cwd();
const workflowPath = resolve(
  repoRoot,
  ".github/workflows/neon-schema-rehearsal.yml",
);
const detectorScript = resolve(repoRoot, "scripts/detect-schema-paths.mjs");
const fixturesDir = resolve(
  repoRoot,
  "tests/fixtures/schema-detect-mutations",
);

const REQUIRED_TRIGGER_PATHS = [
  "prisma/schema.prisma",
  "prisma/migrations/20260101000000_x/migration.sql",
  ".github/workflows/schema-migration-guard.yml",
  ".github/workflows/neon-schema-rehearsal.yml",
  ".github/workflows/neon-rehearsal-cow.yml",
  "scripts/neon-rehearsal-cow-guard.mjs",
  "scripts/neon-rehearsal-rollback.mjs",
  "scripts/schema-diff-guard.mjs",
  "scripts/detect-schema-paths.mjs",
  "prisma.config.ts",
  "vitest.config.ts",
] as const;

/**
 * Workflow wiring contract for detect-prisma-paths (#1428).
 *
 * Parse the workflow structurally (js-yaml → jobs.detect-prisma-paths →
 * step id=detect → run) and assert behaviour by executing the detector
 * and the extracted shell under bash. Do not indexOf the YAML text and
 * do not validate a POSIX ERE with `new RegExp`.
 */
describe("workflow wiring contract (#1428 detect-prisma-paths)", () => {
  const yml = readFileSync(workflowPath, "utf8");
  const detect = extractDetectRun(yml);
  const realDoc = load(yml) as WorkflowDoc;

  it("parses the detect step structurally and calls scripts/detect-schema-paths.mjs", () => {
    expect(detect.run).toMatch(/node scripts\/detect-schema-paths\.mjs/);
    expect(detect.run).not.toMatch(/\bPATTERN=/);
    expect(detect.run).not.toMatch(/grep\s+-qE/);
    expect(detect.env.BASE_REF).toBe("${{ github.base_ref }}");
    expect(detect.env.PR_NUMBER).toBe(
      "${{ github.event.pull_request.number }}",
    );
    expect(detect.run).toMatch(/origin\/\$\{BASE_REF\}/);
    expect(detect.run).toMatch(/refs\/pull\/\$\{PR_NUMBER\}\/merge/);
    expect(detect.run).not.toMatch(/github\.base_ref/);
    expect(detect.run).not.toMatch(/github\.event/);
    expect(SCHEMA_PATH_PREFIXES).not.toContain("scripts/");
  });

  it("emits schema=true for every gate-deciding and gate-executing path", () => {
    for (const file of REQUIRED_TRIGGER_PATHS) {
      expect(isSchemaRelevantPath(file), file).toBe(true);
      expect(classifyChangedFiles([file]).schema, file).toBe(true);
      const cli = runNodeDetector(detectorScript, [file]);
      expect(cli.status, cli.stderr).toBe(0);
      expect(cli.githubOutput).toMatch(/^schema=true$/m);
      expect(cli.githubOutput).not.toMatch(/^schema=false$/m);
    }

    const viaWorkflow = runWorkflowDetectStep(detect.run, [
      "prisma/schema.prisma",
    ]);
    expect(viaWorkflow.status, viaWorkflow.stderr).toBe(0);
    expect(viaWorkflow.githubOutput).toMatch(/^schema=true$/m);
    expect(viaWorkflow.stdout).toMatch(/Matched trigger path\(s\):/);
  });

  it("emits schema=false for unrelated paths and schema=true for a >64KB early match", () => {
    const unrelated = [
      "docs/whatever.md",
      "scripts/detect-e2e-paths.mjs",
      ".github/workflows/ci.yml",
    ];
    expect(classifyChangedFiles(unrelated).schema).toBe(false);
    expect(formatGithubOutput(classifyChangedFiles(unrelated))).toBe(
      "schema=false\n",
    );
    const docsOnly = runNodeDetector(detectorScript, unrelated);
    expect(docsOnly.githubOutput).toMatch(/^schema=false$/m);

    const files = ["prisma/schema.prisma"];
    for (let i = 0; i < 5000; i += 1) {
      files.push(`docs/unrelated/pad-${String(i).padStart(4, "0")}.md`);
    }
    expect(files.join("\n").length).toBeGreaterThan(64 * 1024);
    const large = runNodeDetector(detectorScript, files);
    expect(large.status, large.stderr).toBe(0);
    expect(large.githubOutput).toMatch(/^schema=true$/m);
  });

  it("rejects mutation fixtures (a)(b)(c) that leave the gate inverted or disabled", () => {
    const swapped = runNodeDetector(
      join(fixturesDir, "a-swap-outputs.mjs"),
      ["prisma/schema.prisma"],
    );
    expect(swapped.githubOutput).toMatch(/^schema=false$/m);

    const invalidEreYaml = readFileSync(
      join(fixturesDir, "b-invalid-ere.yml"),
      "utf8",
    );
    const invalid = extractDetectRun(invalidEreYaml);
    const assigned = invalid.run.match(/PATTERN='([^']+)'/);
    expect(assigned).not.toBeNull();
    const grep = spawnSync("grep", ["-E", "-e", assigned![1]], {
      encoding: "utf8",
      input: "prisma/schema.prisma\n",
    });
    // BSD grep exits 2 (invalid ERE); GNU grep exits 1 (no match). Both are non-zero.
    expect(grep.status).not.toBe(0);
    const invalidRun = runWorkflowDetectStep(invalid.run, [
      "prisma/schema.prisma",
    ]);
    expect(invalidRun.githubOutput).toMatch(/^schema=false$/m);

    const decoyYaml = readFileSync(
      join(fixturesDir, "c-decoy-comment.yml"),
      "utf8",
    );
    const start = decoyYaml.indexOf("detect-prisma-paths:");
    const rest = decoyYaml.slice(start);
    const nextJob = rest.search(/\n  [a-zA-Z0-9_-]+:/);
    const heuristic = nextJob === -1 ? rest : rest.slice(0, nextJob);
    expect(heuristic).toMatch(/PATTERN=/);
    expect(heuristic).not.toMatch(/if false/);

    const decoy = extractDetectRun(decoyYaml);
    expect(decoy.run).toMatch(/if false/);
    const decoyRun = runWorkflowDetectStep(decoy.run, [
      "prisma/schema.prisma",
    ]);
    expect(decoyRun.githubOutput).toMatch(/^schema=false$/m);
  });

  it("pins detect-prisma-paths.outputs.schema to the detect step and gates neon-schema-rehearsal on it (#1431)", () => {
    assertDetectRehearsalWiring(realDoc);
  });

  it("keeps Dependabot out of the rehearsal, which can never hold the Neon secrets", () => {
    const rehearsalIf = realDoc.jobs?.["neon-schema-rehearsal"]?.if;
    expect(rehearsalIf).toContain(DEPENDABOT_EXCLUSION);
    expect(rehearsalIf).toBe(REHEARSAL_IF);

    // Mutation: drop the author clause and the wiring assertion must bite.
    const withoutExclusion = {
      ...realDoc,
      jobs: {
        ...realDoc.jobs,
        "neon-schema-rehearsal": {
          ...realDoc.jobs?.["neon-schema-rehearsal"],
          if: "needs.detect-prisma-paths.outputs.schema == 'true' && github.event.pull_request.head.repo.full_name == github.repository",
        },
      },
    } as WorkflowDoc;
    expect(() => assertDetectRehearsalWiring(withoutExclusion)).toThrow(
      /neon-schema-rehearsal\.if must be/,
    );
  });

  it("rejects mutation fixtures (d)(e)(f) that break detect→rehearsal wiring", () => {
    const typo = load(
      readFileSync(join(fixturesDir, "d-typo-output.yml"), "utf8"),
    ) as WorkflowDoc;
    expect(() => assertDetectRehearsalWiring(typo)).toThrow(/schmea/);

    const disabled = load(
      readFileSync(join(fixturesDir, "e-disabled-consumer.yml"), "utf8"),
    ) as WorkflowDoc;
    expect(() => assertDetectRehearsalWiring(disabled)).toThrow(/got false/);

    const inverted = load(
      readFileSync(join(fixturesDir, "f-inverted-consumer.yml"), "utf8"),
    ) as WorkflowDoc;
    expect(() => assertDetectRehearsalWiring(inverted)).toThrow(/== 'false'/);
  });

  it("rejects mutation fixtures (g)(h) that disable the detect producer", () => {
    const disabledStep = load(
      readFileSync(join(fixturesDir, "g-disabled-producer-step.yml"), "utf8"),
    ) as WorkflowDoc;
    expect(() => assertDetectRehearsalWiring(disabledStep)).toThrow(
      /detect step \(id: detect\) must have no if/,
    );

    const disabledJob = load(
      readFileSync(join(fixturesDir, "h-disabled-producer-job.yml"), "utf8"),
    ) as WorkflowDoc;
    expect(() => assertDetectRehearsalWiring(disabledJob)).toThrow(
      /detect-prisma-paths must have no if/,
    );
  });

  it("checks the exported POSIX ERE with grep -E, not new RegExp", () => {
    const pattern = schemaPathPosixEre();
    expect(SCHEMA_PATH_EXACT_FILES).toContain("scripts/neon-rehearsal-cow-guard.mjs");
    expect(SCHEMA_PATH_EXACT_FILES).toContain("scripts/schema-diff-guard.mjs");
    expect(SCHEMA_PATH_EXACT_FILES).toContain("prisma.config.ts");
    expect(SCHEMA_PATH_EXACT_FILES).toContain("vitest.config.ts");
    expect(SCHEMA_PATH_EXACT_FILES).toContain(
      ".github/workflows/neon-schema-rehearsal.yml",
    );
    expect(SCHEMA_PATH_EXACT_FILES).toContain(
      ".github/workflows/neon-rehearsal-cow.yml",
    );
    for (const file of REQUIRED_TRIGGER_PATHS) {
      const grep = spawnSync("grep", ["-E", "-e", pattern], {
        encoding: "utf8",
        input: `${file}\n`,
      });
      expect(grep.status, grep.stderr).not.toBe(2);
      expect(grep.status, file).toBe(0);
    }
    const docs = spawnSync("grep", ["-E", "-e", pattern], {
      encoding: "utf8",
      input: "docs/whatever.md\n",
    });
    expect(docs.status).toBe(1);
  });
});

function extractDetectRun(yamlText: string): {
  run: string;
  env: Record<string, string>;
} {
  const doc = load(yamlText) as WorkflowDoc;
  const job = doc.jobs?.["detect-prisma-paths"];
  expect(job).toBeTruthy();
  const step = job?.steps?.find((entry) => entry.id === "detect");
  expect(step).toBeTruthy();
  expect(typeof step?.run).toBe("string");
  return { run: step!.run as string, env: step?.env ?? {} };
}

/**
 * Pin the detect-prisma-paths → neon-schema-rehearsal decision chain (#1431).
 * Parse the workflow object structurally; do not indexOf the YAML text.
 */
function assertDetectRehearsalWiring(doc: WorkflowDoc) {
  const detectJob = doc.jobs?.["detect-prisma-paths"];
  expect(detectJob).toBeTruthy();
  // The producer must be unconditional. An `if` on detect-prisma-paths (or
  // on the id: detect step) skips the job/step, leaves outputs.schema empty,
  // and makes neon-schema-rehearsal's condition false — the gate is dead
  // while the rest of the wiring still looks correct. A future legitimate
  // producer condition is a deliberate decision that should break this test
  // and be re-reviewed. Present-but-truthy (`if: true`) is still a failure:
  // the contract is "no condition on the producer", not "no falsy condition".
  expect(
    Object.hasOwn(detectJob ?? {}, "if"),
    `detect-prisma-paths must have no if: (unconditional producer); got if: ${JSON.stringify(detectJob?.if)}`,
  ).toBe(false);
  expect(
    detectJob?.outputs?.schema,
    `detect-prisma-paths.outputs.schema must be ${DETECT_SCHEMA_OUTPUT}, got ${JSON.stringify(detectJob?.outputs?.schema)}`,
  ).toBe(DETECT_SCHEMA_OUTPUT);

  const detectStep = detectJob?.steps?.find((entry) => entry.id === "detect");
  expect(detectStep, "the step producing outputs.schema must carry id: detect").toBeTruthy();
  expect(detectStep?.id).toBe("detect");
  expect(
    Object.hasOwn(detectStep ?? {}, "if"),
    `detect step (id: detect) must have no if: (unconditional producer); got if: ${JSON.stringify(detectStep?.if)}`,
  ).toBe(false);

  const rehearsal = doc.jobs?.["neon-schema-rehearsal"];
  expect(rehearsal, "missing neon-schema-rehearsal job").toBeTruthy();
  expect(
    rehearsal?.if,
    `neon-schema-rehearsal.if must be ${REHEARSAL_IF}, got ${JSON.stringify(rehearsal?.if)}`,
  ).toBe(REHEARSAL_IF);

  const needs = rehearsal?.needs;
  const needsList = Array.isArray(needs) ? needs : [needs];
  expect(
    needsList,
    `neon-schema-rehearsal.needs must include detect-prisma-paths, got ${JSON.stringify(needs)}`,
  ).toContain("detect-prisma-paths");
}

function runNodeDetector(scriptPath: string, files: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "detect-schema-paths-"));
  const githubOutput = join(dir, "github-output");
  writeFileSync(githubOutput, "");
  const result = spawnSync(process.execPath, [scriptPath], {
    encoding: "utf8",
    input: files.join("\n") + (files.length ? "\n" : ""),
    env: { ...process.env, GITHUB_OUTPUT: githubOutput },
  });
  const output = readFileSync(githubOutput, "utf8");
  rmSync(dir, { recursive: true, force: true });
  return { ...result, githubOutput: output };
}

function runWorkflowDetectStep(runScript: string, files: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "schema-detect-step-"));
  const githubOutput = join(dir, "github-output");
  const changedList = join(dir, "changed.txt");
  writeFileSync(githubOutput, "");
  writeFileSync(changedList, files.join("\n") + (files.length ? "\n" : ""));
  const gitPath = join(dir, "git");
  writeFileSync(
    gitPath,
    `#!/bin/bash
set -euo pipefail
if [ "\${1:-}" = "fetch" ]; then
  exit 0
fi
if [ "\${1:-}" = "merge-base" ]; then
  echo "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  exit 0
fi
if [ "\${1:-}" = "diff" ]; then
  cat "$(dirname "$0")/changed.txt"
  exit 0
fi
echo "unexpected git invocation: $*" >&2
exit 1
`,
  );
  chmodSync(gitPath, 0o755);
  const result = spawnSync("bash", ["-c", runScript], {
    cwd: repoRoot,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_OUTPUT: githubOutput,
      BASE_REF: "main",
      PR_NUMBER: "1",
    },
  });
  const output = readFileSync(githubOutput, "utf8");
  rmSync(dir, { recursive: true, force: true });
  return { ...result, githubOutput: output };
}
