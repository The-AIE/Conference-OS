/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  ATA_PROJECT,
  BUILD,
  DEMO_PROJECT,
  SEMANTIC_MATRIX,
  SKIP,
  checkDocumentedSources,
  checkLiveProjects,
  checkRepo,
  evaluateCommandMatrix,
  evaluateIgnoreCommand,
  extractCommitRefGlob,
  extractMarkedCommand,
  main,
  parseIgnoreCommand,
  prefixFromGlob,
} from "./ata-preview-rule.mjs";

const ATA_CMD =
  'if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]; then exit 1; else exit 0; fi';
const DEMO_CMD =
  'if [ "$VERCEL_ENV" == "production" ]; then exit 1; else exit 0; fi';

function sources(overrides = {}) {
  const ataCmd = overrides.ataCmd ?? ATA_CMD;
  const demoCmd = overrides.demoCmd ?? DEMO_CMD;
  const rest = { ...overrides };
  delete rest.ataCmd;
  delete rest.demoCmd;
  return {
    deploymentText: `
<!-- ata-preview-rule:conference-os-ata -->
\`\`\`sh
${ataCmd}
\`\`\`
<!-- ata-preview-rule:conference-os-demo -->
\`\`\`sh
${demoCmd}
\`\`\`
`,
    runbookText: `
<!-- ata-preview-rule:conference-os-ata -->
\`\`\`sh
${ataCmd}
\`\`\`
`,
    rehearsalText: `
    // ata-preview-rule:conference-os-ata
    // ${ataCmd}
`,
    previewBranch: "ata/upgrade-test",
    ataPrefix: "ata/",
    ...rest,
  };
}

test("extractMarkedCommand reads an HTML-comment fenced block", () => {
  assert.equal(
    extractMarkedCommand(sources().deploymentText, ATA_PROJECT),
    ATA_CMD,
  );
  assert.equal(
    extractMarkedCommand(sources().deploymentText, DEMO_PROJECT),
    DEMO_CMD,
  );
});

test("extractMarkedCommand reads a // marker plus command comment", () => {
  assert.equal(
    extractMarkedCommand(sources().rehearsalText, ATA_PROJECT),
    ATA_CMD,
  );
});

test("extractCommitRefGlob and prefixFromGlob", () => {
  assert.equal(extractCommitRefGlob(ATA_CMD), "ata/*");
  assert.equal(prefixFromGlob("ata/*"), "ata/");
  assert.equal(extractCommitRefGlob(DEMO_CMD), null);

  // Unquoted RHS is a glob; quoted or escaped-star RHS is a bash literal.
  assert.equal(
    extractCommitRefGlob('[[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]'),
    "ata/*",
  );
  assert.equal(
    extractCommitRefGlob('[[ "$VERCEL_GIT_COMMIT_REF" == "ata/*" ]]'),
    null,
  );
  assert.equal(
    extractCommitRefGlob(`[[ "$VERCEL_GIT_COMMIT_REF" == 'ata/*' ]]`),
    null,
  );
  assert.equal(
    extractCommitRefGlob(`[[ "$VERCEL_GIT_COMMIT_REF" == ata/\\* ]]`),
    null,
  );
});

test("extractCommitRefGlob agrees with parseIgnoreCommand on quoted commit-ref RHS", () => {
  const wrap = (term) =>
    `if [ "$VERCEL_ENV" == "production" ] || ${term}; then exit 1; else exit 0; fi`;

  const quotedDouble = wrap('[[ "$VERCEL_GIT_COMMIT_REF" == "ata/*" ]]');
  const quotedSingle = wrap(`[[ "$VERCEL_GIT_COMMIT_REF" == 'ata/*' ]]`);
  const escapedStar = wrap(`[[ "$VERCEL_GIT_COMMIT_REF" == ata/\\* ]]`);

  for (const fullCmd of [quotedDouble, quotedSingle, escapedStar]) {
    assert.equal(extractCommitRefGlob(fullCmd), null);
    assert.equal(parseIgnoreCommand(fullCmd).unsupported, true);
  }
});

test("checkDocumentedSources passes when the three sources agree", () => {
  const result = checkDocumentedSources(sources());
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.commands.ata, ATA_CMD);
  assert.equal(result.commands.demo, DEMO_CMD);
});

test("checkDocumentedSources fails when DEPLOYMENT.md and the runbook disagree", () => {
  const result = checkDocumentedSources(
    sources({
      runbookText: `
<!-- ata-preview-rule:conference-os-ata -->
\`\`\`sh
if [ "$VERCEL_ENV" == "production" ]; then exit 1; else exit 0; fi
\`\`\`
`,
    }),
  );
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((e) => e.includes("disagree")),
    result.errors.join("\n"),
  );
});

test("checkDocumentedSources fails when previewBranchName() drops ata/", () => {
  const result = checkDocumentedSources(
    sources({ previewBranch: "rehearse/upgrade-test" }),
  );
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((e) => e.includes("previewBranchName()")),
    result.errors.join("\n"),
  );
});

test("checkDocumentedSources fails when the demo command grows an ata/* exception", () => {
  const result = checkDocumentedSources(sources({ demoCmd: ATA_CMD }));
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((e) =>
      e.includes(DEMO_PROJECT) && e.includes("ata/probe") && e.includes(BUILD),
    ),
    result.errors.join("\n"),
  );
});

test("canonical ATA and demo commands match the required semantic matrix", () => {
  const ata = evaluateCommandMatrix(ATA_CMD, ATA_PROJECT);
  assert.equal(ata.ok, true, ata.errors.join("\n"));
  assert.deepEqual(
    ata.rows.map((row) => [row.env, row.ref, row.actual]),
    SEMANTIC_MATRIX.ata.map((row) => [row.env, row.ref, row.expect]),
  );

  const demo = evaluateCommandMatrix(DEMO_CMD, DEMO_PROJECT);
  assert.equal(demo.ok, true, demo.errors.join("\n"));
  assert.deepEqual(
    demo.rows.map((row) => [row.env, row.ref, row.actual]),
    SEMANTIC_MATRIX.demo.map((row) => [row.env, row.ref, row.expect]),
  );
});

test("old branch-only ATA rule is rejected (production would SKIP)", () => {
  const oldAta =
    'if [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]; then exit 1; else exit 0; fi';
  const result = checkDocumentedSources(sources({ ataCmd: oldAta }));
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((e) =>
      e.includes("VERCEL_ENV=production") && e.includes(`-> ${SKIP}`),
    ),
    result.errors.join("\n"),
  );
});

test("adding feat/* to the ATA rule is rejected (ordinary PR branches would BUILD)", () => {
  const featAta =
    'if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]] || [[ "$VERCEL_GIT_COMMIT_REF" == feat/* ]]; then exit 1; else exit 0; fi';
  const result = checkDocumentedSources(sources({ ataCmd: featAta }));
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((e) =>
      e.includes("VERCEL_GIT_COMMIT_REF=feat/x") && e.includes(`-> ${BUILD}`),
    ),
    result.errors.join("\n"),
  );
});

test("inverted demo exit codes are rejected (production SKIP, preview BUILD)", () => {
  const inverted =
    'if [ "$VERCEL_ENV" == "production" ]; then exit 0; else exit 1; fi';
  const result = checkDocumentedSources(sources({ demoCmd: inverted }));
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((e) =>
      e.includes(DEMO_PROJECT) &&
      e.includes("VERCEL_ENV=production") &&
      e.includes(`-> ${SKIP}`),
    ),
    result.errors.join("\n"),
  );
  assert.ok(
    result.errors.some((e) =>
      e.includes(DEMO_PROJECT) &&
      e.includes("VERCEL_ENV=preview") &&
      e.includes(`-> ${BUILD}`),
    ),
    result.errors.join("\n"),
  );
});

test("unsupported ignore-command form fails closed (cannot evaluate is not a pass)", () => {
  const weird = 'if [ "$VERCEL_ENV" != "preview" ]; then exit 1; else exit 0; fi';
  const parsed = parseIgnoreCommand(weird);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.unsupported, true);

  const evaled = evaluateCommandMatrix(weird, ATA_PROJECT);
  assert.equal(evaled.ok, false);
  assert.equal(evaled.unsupported, true);
  assert.ok(
    evaled.errors.some((e) => /cannot evaluate/i.test(e)),
    evaled.errors.join("\n"),
  );

  const result = checkDocumentedSources(sources({ ataCmd: weird }));
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((e) => /cannot evaluate/i.test(e)),
    result.errors.join("\n"),
  );
});

test("evaluateIgnoreCommand classifies ata/ vs near-miss refs", () => {
  assert.equal(
    evaluateIgnoreCommand(ATA_CMD, { env: "preview", ref: "ata/probe" }).outcome,
    BUILD,
  );
  for (const ref of ["atatest/x", "feature/ata/x", "ATA/x", "ata"]) {
    const result = evaluateIgnoreCommand(ATA_CMD, { env: "preview", ref });
    assert.equal(result.outcome, SKIP, ref);
  }
});

test("quoted commit-ref RHS is unsupported (bash literal, not a glob)", () => {
  const quotedAta =
    'if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == "ata/*" ]]; then exit 1; else exit 0; fi';

  const parsed = parseIgnoreCommand(quotedAta);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.unsupported, true);
  assert.match(parsed.reason ?? "", /quoted commit-ref RHS/i);

  const quotedEval = evaluateIgnoreCommand(quotedAta, {
    env: "preview",
    ref: "ata/probe",
  });
  assert.equal(quotedEval.ok, false);
  assert.equal(quotedEval.unsupported, true);

  const evaled = evaluateCommandMatrix(quotedAta, ATA_PROJECT);
  assert.equal(evaled.ok, false);
  assert.equal(evaled.unsupported, true);
  assert.ok(
    evaled.errors.some((e) => /cannot evaluate/i.test(e)),
    evaled.errors.join("\n"),
  );

  const documented = checkDocumentedSources(sources({ ataCmd: quotedAta }));
  assert.equal(documented.ok, false);
  assert.ok(
    documented.errors.some((e) => /cannot evaluate/i.test(e)),
    documented.errors.join("\n"),
  );

  // Unquoted committed form still BUILD for ata/probe.
  assert.equal(parseIgnoreCommand(ATA_CMD).ok, true);
  assert.equal(
    evaluateIgnoreCommand(ATA_CMD, { env: "preview", ref: "ata/probe" }).outcome,
    BUILD,
  );

  // Env term with a quoted RHS still works — do not over-apply the fix.
  assert.equal(parseIgnoreCommand(DEMO_CMD).ok, true);
  assert.equal(
    evaluateIgnoreCommand(DEMO_CMD, { env: "production", ref: "feat/x" }).outcome,
    BUILD,
  );
  const envDouble =
    'if [[ "$VERCEL_ENV" == "production" ]]; then exit 1; else exit 0; fi';
  assert.equal(parseIgnoreCommand(envDouble).ok, true);
  assert.equal(
    evaluateIgnoreCommand(envDouble, { env: "production", ref: "feat/x" }).outcome,
    BUILD,
  );
});

test("checkRepo passes against the files in this worktree", () => {
  const result = checkRepo();
  assert.equal(result.ok, true, result.errors.join("\n"));
  assert.equal(result.commands.ata, ATA_CMD);
  assert.equal(result.commands.demo, DEMO_CMD);
});

test("main() default path is local-only and succeeds on this worktree", async () => {
  const code = await main([]);
  assert.equal(code, 0);
});

test("main --live without VERCEL_TOKEN fails closed before any fetch", async () => {
  const prev = process.env.VERCEL_TOKEN;
  delete process.env.VERCEL_TOKEN;
  try {
    const code = await main(["--live"]);
    assert.equal(code, 1);
  } finally {
    if (prev === undefined) delete process.env.VERCEL_TOKEN;
    else process.env.VERCEL_TOKEN = prev;
  }
});

test("checkLiveProjects evaluates live commands with the same semantic oracle", async () => {
  const fetchProject = async (project, token) => {
    assert.equal(token, "unit-test");
    if (project === ATA_PROJECT) {
      return { commandForIgnoringBuildStep: ATA_CMD, autoExposeSystemEnvs: true };
    }
    if (project === DEMO_PROJECT) {
      return { commandForIgnoringBuildStep: DEMO_CMD, autoExposeSystemEnvs: true };
    }
    throw new Error(`unexpected project ${project}`);
  };
  const ok = await checkLiveProjects({
    token: "unit-test",
    fetchProject,
  });
  assert.equal(ok.ok, true, ok.errors.join("\n"));
  assert.equal(ok.matrix.ata.length, SEMANTIC_MATRIX.ata.length);
  assert.equal(ok.matrix.demo.length, SEMANTIC_MATRIX.demo.length);

  const equivalentDemo =
    'if [ "$VERCEL_ENV" = "production" ]; then exit 1; else exit 0; fi';
  const equivalent = await checkLiveProjects({
    token: "unit-test",
    fetchProject: async (project) => ({
      commandForIgnoringBuildStep: project === ATA_PROJECT ? ATA_CMD : equivalentDemo,
      autoExposeSystemEnvs: true,
    }),
  });
  assert.equal(equivalent.ok, true, equivalent.errors.join("\n"));

  const drifted = await checkLiveProjects({
    token: "unit-test",
    fetchProject: async (project) => ({
      commandForIgnoringBuildStep:
        project === ATA_PROJECT ? DEMO_CMD : DEMO_CMD,
      autoExposeSystemEnvs: true,
    }),
  });
  assert.equal(drifted.ok, false);
  assert.ok(
    drifted.errors.some((e) =>
      e.includes("ata/probe") && e.includes(`-> ${SKIP}`),
    ),
    drifted.errors.join("\n"),
  );

  const unsupported = await checkLiveProjects({
    token: "unit-test",
    fetchProject: async () => ({
      commandForIgnoringBuildStep: "exit 0",
      autoExposeSystemEnvs: true,
    }),
  });
  assert.equal(unsupported.ok, false);
  assert.ok(
    unsupported.errors.some((e) => /cannot evaluate/i.test(e)),
    unsupported.errors.join("\n"),
  );
});
