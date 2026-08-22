/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  ATA_PROJECT,
  DEMO_PROJECT,
  checkDocumentedSources,
  checkLiveProjects,
  checkRepo,
  extractCommitRefGlob,
  extractMarkedCommand,
  main,
  prefixFromGlob,
} from "./ata-preview-rule.mjs";

const ATA_CMD =
  'if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]; then exit 1; else exit 0; fi';
const DEMO_CMD =
  'if [ "$VERCEL_ENV" == "production" ]; then exit 1; else exit 0; fi';

function sources(overrides = {}) {
  return {
    deploymentText: `
<!-- ata-preview-rule:conference-os-ata -->
\`\`\`sh
${ATA_CMD}
\`\`\`
<!-- ata-preview-rule:conference-os-demo -->
\`\`\`sh
${DEMO_CMD}
\`\`\`
`,
    runbookText: `
<!-- ata-preview-rule:conference-os-ata -->
\`\`\`sh
${ATA_CMD}
\`\`\`
`,
    rehearsalText: `
    // ata-preview-rule:conference-os-ata
    // ${ATA_CMD}
`,
    previewBranch: "ata/upgrade-test",
    ataPrefix: "ata/",
    ...overrides,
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
  const result = checkDocumentedSources(
    sources({
      deploymentText: `
<!-- ata-preview-rule:conference-os-ata -->
\`\`\`sh
${ATA_CMD}
\`\`\`
<!-- ata-preview-rule:conference-os-demo -->
\`\`\`sh
${ATA_CMD}
\`\`\`
`,
    }),
  );
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((e) => e.includes("production-only")),
    result.errors.join("\n"),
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

test("checkLiveProjects compares the API field without touching the network", async () => {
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
    commands: { ata: ATA_CMD, demo: DEMO_CMD },
    fetchProject,
  });
  assert.equal(ok.ok, true, ok.errors.join("\n"));

  const drifted = await checkLiveProjects({
    token: "unit-test",
    commands: { ata: ATA_CMD, demo: DEMO_CMD },
    fetchProject: async (project) => ({
      commandForIgnoringBuildStep:
        project === ATA_PROJECT ? DEMO_CMD : DEMO_CMD,
      autoExposeSystemEnvs: true,
    }),
  });
  assert.equal(drifted.ok, false);
  assert.ok(
    drifted.errors.some((e) => e.includes("commandForIgnoringBuildStep")),
    drifted.errors.join("\n"),
  );
});
