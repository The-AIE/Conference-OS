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
  CANONICAL_TERMS,
  DEMO_PROJECT,
  SKIP,
  assertCanonicalCommand,
  canonicalTermsForProject,
  checkDocumentedSources,
  checkLiveProjects,
  checkRepo,
  evaluateIgnoreCommand,
  extractCommitRefGlob,
  extractMarkedCommand,
  main,
  parseIgnoreCommand,
  prefixFromGlob,
  termKey,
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
  // Exact-term diagnostics are exposed for callers/humans.
  assert.deepEqual(result.terms.ata.map(termKey), [
    "env == production",
    "ref == ata/*",
  ]);
  assert.deepEqual(result.terms.demo.map(termKey), ["env == production"]);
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

// -------------------------------------------------------------------------
// Structural exclusivity proof (#1497). The canonical term set is the whole
// rule — an ata command must be EXACTLY {env == production, ref == ata/*} and
// demo EXACTLY {env == production}, with matched -> BUILD / unmatched -> SKIP.
// -------------------------------------------------------------------------

test("canonicalTermsForProject exposes the exact canonical set per project", () => {
  assert.equal(canonicalTermsForProject(ATA_PROJECT), CANONICAL_TERMS.ata);
  assert.equal(canonicalTermsForProject(DEMO_PROJECT), CANONICAL_TERMS.demo);
  assert.equal(canonicalTermsForProject("some-other-project"), null);

  assert.deepEqual(CANONICAL_TERMS.ata.map(termKey), [
    "env == production",
    "ref == ata/*",
  ]);
  assert.deepEqual(CANONICAL_TERMS.demo.map(termKey), ["env == production"]);
});

test("assertCanonicalCommand accepts the canonical ATA and demo commands", () => {
  const ata = assertCanonicalCommand(ATA_CMD, ATA_PROJECT);
  assert.equal(ata.ok, true, ata.errors.join("\n"));
  assert.equal(ata.unsupported, false);
  assert.deepEqual(ata.terms.map(termKey), [
    "env == production",
    "ref == ata/*",
  ]);

  const demo = assertCanonicalCommand(DEMO_CMD, DEMO_PROJECT);
  assert.equal(demo.ok, true, demo.errors.join("\n"));
  assert.deepEqual(demo.terms.map(termKey), ["env == production"]);

  // Term order is irrelevant — set equality, not sequence equality.
  const reordered =
    'if [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]] || [ "$VERCEL_ENV" == "production" ]; then exit 1; else exit 0; fi';
  assert.equal(assertCanonicalCommand(reordered, ATA_PROJECT).ok, true);

  // `=` and `==`, `[ ]` and `[[ ]]` normalize to the same env term.
  const equivalentDemo =
    'if [[ "$VERCEL_ENV" = "production" ]]; then exit 1; else exit 0; fi';
  assert.equal(assertCanonicalCommand(equivalentDemo, DEMO_PROJECT).ok, true);
});

test("assertCanonicalCommand rejects an undeclared smuggled prefix — the #1497 exclusivity gap", () => {
  // This is the exact command from the issue: a valid ata/* rule with an
  // eighth, undeclared `hotfix/*` prefix OR'd in. A fixed BUILD/SKIP probe
  // matrix passed it clean because no probe ref hit `hotfix/*`. The structural
  // assertion must reject it BECAUSE the term is not in the canonical set —
  // regardless of which prefix is smuggled. If the assertion ever went vacuous
  // (accepted extra terms), result.ok would be true and this test would fail.
  const smuggled =
    'if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]] || [[ "$VERCEL_GIT_COMMIT_REF" == hotfix/* ]]; then exit 1; else exit 0; fi';

  const direct = assertCanonicalCommand(smuggled, ATA_PROJECT);
  assert.equal(direct.ok, false);
  assert.equal(direct.unsupported, false);
  assert.ok(
    direct.errors.some(
      (e) => e.includes("non-canonical term") && e.includes("ref == hotfix/*"),
    ),
    direct.errors.join("\n"),
  );

  const documented = checkDocumentedSources(sources({ ataCmd: smuggled }));
  assert.equal(documented.ok, false);
  assert.ok(
    documented.errors.some(
      (e) => e.includes("non-canonical term") && e.includes("ref == hotfix/*"),
    ),
    documented.errors.join("\n"),
  );
});

test("assertCanonicalCommand rejects any extra prefix, not just the one in the issue", () => {
  for (const extra of ["chore/*", "feat/*", "release/*", "atax/*"]) {
    const cmd =
      `if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]] || [[ "$VERCEL_GIT_COMMIT_REF" == ${extra} ]]; then exit 1; else exit 0; fi`;
    const result = assertCanonicalCommand(cmd, ATA_PROJECT);
    assert.equal(result.ok, false, `expected ${extra} to be rejected`);
    assert.ok(
      result.errors.some(
        (e) => e.includes("non-canonical term") && e.includes(`ref == ${extra}`),
      ),
      result.errors.join("\n"),
    );
  }
});

test("assertCanonicalCommand rejects the branch-only ATA rule (missing env == production)", () => {
  // Pre-#1490 shape: production would SKIP because the env term is gone.
  const branchOnly =
    'if [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]; then exit 1; else exit 0; fi';
  const result = assertCanonicalCommand(branchOnly, ATA_PROJECT);
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some(
      (e) => e.includes("missing the canonical term") && e.includes("env == production"),
    ),
    result.errors.join("\n"),
  );

  const documented = checkDocumentedSources(sources({ ataCmd: branchOnly }));
  assert.equal(documented.ok, false);
  assert.ok(
    documented.errors.some(
      (e) => e.includes("missing the canonical term") && e.includes("env == production"),
    ),
    documented.errors.join("\n"),
  );
});

test("assertCanonicalCommand rejects a repeated term", () => {
  const doubled =
    'if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]; then exit 1; else exit 0; fi';
  const result = assertCanonicalCommand(doubled, ATA_PROJECT);
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((e) => e.includes("repeats term")),
    result.errors.join("\n"),
  );
});

test("assertCanonicalCommand rejects inverted exit codes (fail-closed polarity)", () => {
  const inverted =
    'if [ "$VERCEL_ENV" == "production" ]; then exit 0; else exit 1; fi';
  const result = assertCanonicalCommand(inverted, DEMO_PROJECT);
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((e) => e.includes("non-canonical exit codes")),
    result.errors.join("\n"),
  );

  const documented = checkDocumentedSources(sources({ demoCmd: inverted }));
  assert.equal(documented.ok, false);
  assert.ok(
    documented.errors.some((e) => e.includes("non-canonical exit codes")),
    documented.errors.join("\n"),
  );
});

test("checkDocumentedSources fails when the demo command grows an ata/* exception", () => {
  // demo canonical is {env == production}; ATA_CMD adds ref == ata/*.
  const result = checkDocumentedSources(sources({ demoCmd: ATA_CMD }));
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some(
      (e) =>
        e.includes(DEMO_PROJECT) &&
        e.includes("non-canonical term") &&
        e.includes("ref == ata/*"),
    ),
    result.errors.join("\n"),
  );
});

test("unsupported ignore-command form fails closed (cannot evaluate is not a pass)", () => {
  const weird = 'if [ "$VERCEL_ENV" != "preview" ]; then exit 1; else exit 0; fi';
  const parsed = parseIgnoreCommand(weird);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.unsupported, true);

  const evaled = assertCanonicalCommand(weird, ATA_PROJECT);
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

test("non-shell (non-ASCII) whitespace fails closed — no fail-open normalization (#1497 review)", () => {
  // A U+00A0 non-breaking space between `if` and `[` in the otherwise
  // canonical demo command. JS `\s`-based normalization would fold it to an
  // ASCII space and model the command as canonical, but bash cannot tokenize
  // it (`syntax error near unexpected token then`). The guard must reject it,
  // or checkLiveProjects would green-light a malformed live Vercel command.
  const nbsp = "\u00a0"; // U+00A0 non-breaking space
  const smuggled =
    `if${nbsp}[ "$VERCEL_ENV" == "production" ]; then exit 1; else exit 0; fi`;

  const parsed = parseIgnoreCommand(smuggled);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.unsupported, true);
  assert.match(parsed.reason ?? "", /non-shell|non-ascii|whitespace/i);

  assert.equal(assertCanonicalCommand(smuggled, DEMO_PROJECT).ok, false);

  // Reachable through the live path.
  return checkLiveProjects({
    token: "unit-test",
    fetchProject: async (project) => ({
      commandForIgnoringBuildStep: project === ATA_PROJECT ? ATA_CMD : smuggled,
      autoExposeSystemEnvs: true,
    }),
  }).then((live) => {
    assert.equal(live.ok, false);
    assert.ok(
      live.errors.some((e) => /cannot evaluate/i.test(e)),
      live.errors.join("\n"),
    );
  });
});

test("ASCII whitespace variants still normalize and parse", () => {
  // Extra ASCII spaces and a CRLF line break must remain acceptable.
  const spaced =
    'if   [ "$VERCEL_ENV" == "production" ]   ;  then  exit 1;  else  exit 0;  fi';
  assert.equal(parseIgnoreCommand(spaced).ok, true);
  assert.equal(assertCanonicalCommand(spaced, DEMO_PROJECT).ok, true);

  const crlf =
    'if [ "$VERCEL_ENV" == "production" ];\r\nthen exit 1; else exit 0; fi';
  assert.equal(parseIgnoreCommand(crlf).ok, true);
  assert.equal(assertCanonicalCommand(crlf, DEMO_PROJECT).ok, true);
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

  const evaled = assertCanonicalCommand(quotedAta, ATA_PROJECT);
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

test("checkLiveProjects evaluates live commands with the structural oracle", async () => {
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
  assert.equal(ok.terms.ata.length, CANONICAL_TERMS.ata.length);
  assert.equal(ok.terms.demo.length, CANONICAL_TERMS.demo.length);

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

  // Live ATA setting drifts to the demo rule: missing ref == ata/* term.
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
    drifted.errors.some(
      (e) =>
        e.includes(`${ATA_PROJECT} live`) &&
        e.includes("missing the canonical term") &&
        e.includes("ref == ata/*"),
    ),
    drifted.errors.join("\n"),
  );

  // Live ATA setting smuggles in an undeclared prefix: rejected loudly.
  const smuggledLive = await checkLiveProjects({
    token: "unit-test",
    fetchProject: async (project) => ({
      commandForIgnoringBuildStep:
        project === ATA_PROJECT
          ? 'if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]] || [[ "$VERCEL_GIT_COMMIT_REF" == hotfix/* ]]; then exit 1; else exit 0; fi'
          : DEMO_CMD,
      autoExposeSystemEnvs: true,
    }),
  });
  assert.equal(smuggledLive.ok, false);
  assert.ok(
    smuggledLive.errors.some(
      (e) => e.includes("non-canonical term") && e.includes("ref == hotfix/*"),
    ),
    smuggledLive.errors.join("\n"),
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
