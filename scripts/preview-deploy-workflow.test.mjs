/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { load } from 'js-yaml';
import {
  PREVIEW_SMOKE_CONCURRENCY_GROUP_EXPR,
  previewSmokeConcurrencyGroup,
  previewSmokeJobRuns,
  previewSmokeJobsContend,
} from './preview-smoke-concurrency.mjs';

const WORKFLOW = new URL(
  '../.github/workflows/preview-deploy-smoke.yml',
  import.meta.url,
);
const CONFIG = new URL('../playwright.preview.config.ts', import.meta.url);
const DEFAULT_CONFIG = new URL('../playwright.config.ts', import.meta.url);
const SETUP = new URL(
  '../tests/preview-deploy/global-setup.ts',
  import.meta.url,
);
const ROUTES = new URL('../tests/preview-deploy/routes.spec.ts', import.meta.url);
const CHECKOUT = new URL(
  '../tests/preview-deploy/checkout.spec.ts',
  import.meta.url,
);
const HELPERS = new URL('../tests/preview-deploy/helpers.ts', import.meta.url);

async function loadPreviewSmokeWorkflow() {
  return load(await readFile(WORKFLOW, 'utf8'));
}

test('preview smoke authorizes the deployed source before secret use', async () => {
  const workflow = await readFile(WORKFLOW, 'utf8');
  const authorize = workflow.indexOf('Authorize deployed source before secret use');
  const requireSecret = workflow.indexOf('Require protection-bypass secret');
  const checkout = workflow.indexOf('uses: actions/checkout@v7');

  assert.ok(authorize > 0);
  assert.ok(requireSecret > authorize);
  assert.ok(checkout > authorize);
  assert.match(workflow, /DEPLOYMENT_REPOSITORY_URL/);
  assert.match(workflow, /DEPLOYMENT_CREATOR.*\n[\s\S]*vercel\[bot\]/);
  assert.match(workflow, /\.head\.repo\.full_name != \$repo/);
  assert.match(
    workflow,
    /github\.event\.repository\.default_branch/,
  );
  assert.doesNotMatch(
    workflow.slice(checkout, workflow.indexOf('Install dependencies')),
    /ref: \$\{\{ github\.event\.deployment\.sha/,
  );
});

test('secret-bearing checkout is always default-branch code', async () => {
  const workflow = await readFile(WORKFLOW, 'utf8');
  const checkout = workflow.indexOf('uses: actions/checkout@v7');
  const install = workflow.indexOf('Install dependencies');
  assert.ok(checkout > 0);
  assert.ok(install > checkout);
  const checkoutBlock = workflow.slice(checkout, install);

  assert.match(
    checkoutBlock,
    /ref:\s*\$\{\{\s*github\.event\.repository\.default_branch\s*\}\}/,
  );
  assert.doesNotMatch(
    checkoutBlock,
    /github\.event_name == 'workflow_dispatch' && github\.sha/,
  );
  assert.doesNotMatch(checkoutBlock, /github\.sha/);
  assert.doesNotMatch(checkoutBlock, /github\.event\.inputs/);
  assert.doesNotMatch(checkoutBlock, /github\.event\.deployment\.sha/);
});

test('workflow_dispatch is absent so branch-authored YAML never runs with secrets', async () => {
  const workflow = await readFile(WORKFLOW, 'utf8');
  // GitHub executes workflow YAML from the dispatched ref. A
  // workflow_dispatch trigger would run branch-authored YAML with
  // VERCEL_AUTOMATION_BYPASS_SECRET regardless of checkout pinning.
  assert.doesNotMatch(workflow, /^\s*workflow_dispatch\s*:/m);
  assert.doesNotMatch(workflow, /github\.event\.inputs/);
  assert.doesNotMatch(workflow, /^\s*preview_url\s*:/m);
  assert.doesNotMatch(workflow, /^\s*preview_sha\s*:/m);
  assert.match(workflow, /^\s*deployment_status\s*:/m);
  assert.doesNotMatch(workflow, /^\s*on:\s*\n(?:[ \t]+.+\n)*[ \t]+workflow_dispatch\s*:/m);
});

test('preview smoke binds a named status to the deployed SHA', async () => {
  const workflow = await readFile(WORKFLOW, 'utf8');
  assert.match(workflow, /^\s*statuses: write$/m);
  assert.match(workflow, /statuses\/\$DEPLOYED_SHA/);
  assert.equal((workflow.match(/context="preview-smoke"/g) ?? []).length, 3);
  assert.match(workflow, /Publish deployed-SHA pending status/);
  assert.match(workflow, /Publish deployed-SHA final status/);
});

test('bypass secret is exchanged once and never follows Stripe off-origin', async () => {
  const [workflow, config, setup] = await Promise.all([
    readFile(WORKFLOW, 'utf8'),
    readFile(CONFIG, 'utf8'),
    readFile(SETUP, 'utf8'),
  ]);

  const readinessStart = workflow.indexOf('Wait for preview to answer');
  const readinessEnd = workflow.indexOf('Preview-deploy Playwright smoke');
  assert.ok(readinessStart >= 0, 'missing readiness-step marker');
  assert.ok(
    readinessEnd > readinessStart,
    'readiness markers missing or out of order',
  );

  const readiness = workflow.slice(readinessStart, readinessEnd);
  // Reject every curl redirect form, including --location, -L, and
  // combined short options such as -fsSL / -LfsS. Scan the whole step
  // (not one line) so a continued `curl \` / `-L` split still fails.
  assert.doesNotMatch(readiness, /--location(?:-trusted)?\b/);
  assert.doesNotMatch(readiness, /(?:^|[\s"'=])-[A-Za-z]*L[A-Za-z]*/m);
  assert.match(config, /globalSetup/);
  assert.match(config, /storageState: previewStorageStatePath\(\)/);
  assert.doesNotMatch(config, /^\s*extraHTTPHeaders\s*:/m);
  assert.match(setup, /maxRedirects: 0/);
  assert.match(setup, /extraHTTPHeaders/);
  assert.match(setup, /cookie\.domain/);
});

test('preview suite is isolated from the default playwright.config.ts testDir', async () => {
  const [config, defaultConfig] = await Promise.all([
    readFile(CONFIG, 'utf8'),
    readFile(DEFAULT_CONFIG, 'utf8'),
  ]);
  assert.match(config, /testDir:\s*'tests\/preview-deploy'/);
  assert.match(defaultConfig, /testDir:\s*'tests\/e2e'/);
  assert.doesNotMatch(defaultConfig, /preview-deploy/);
});

test('sensor coverage is not weakened: public routes plus Stripe test checkout', async () => {
  const [routes, checkout, helpers, workflow] = await Promise.all([
    readFile(ROUTES, 'utf8'),
    readFile(CHECKOUT, 'utf8'),
    readFile(HELPERS, 'utf8'),
    readFile(WORKFLOW, 'utf8'),
  ]);

  for (const path of [
    "'/'",
    "'/events'",
    "'/speakers'",
    "'/terms'",
    "'/privacy'",
    "'/status'",
    '`/events/${slug}`',
    '`/events/${slug}/schedule`',
    '`/events/${slug}/register`',
  ]) {
    assert.match(routes, new RegExp(path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }

  assert.match(checkout, /completeStripeTestCheckout/);
  assert.match(helpers, /4242424242424242/);
  assert.match(checkout, /skipLoud/);
  assert.match(checkout, /testInfo\.skip/);
  assert.doesNotMatch(checkout, /test\.skip\s*\(\s*true/);
  assert.match(checkout, /data-stripe-test-mode-banner/);
  assert.match(
    checkout,
    /No paid ticket[\s\S]*Stripe TEST-mode checkout was not exercised/,
  );
  assert.match(
    checkout,
    /Reached confirmation without Stripe Hosted Checkout/,
  );
  assert.doesNotMatch(
    checkout,
    /Selected ticket was free; confirmation reached without Stripe/,
  );
  assert.doesNotMatch(workflow, /^\s*continue-on-error\s*:/m);
  assert.match(workflow, /npx playwright test -c playwright\.preview\.config\.ts/);
});

test('lane stays scoped to the canonical conference-os-vercel Preview', async () => {
  const workflow = await readFile(WORKFLOW, 'utf8');
  assert.match(workflow, /conference-os-vercel/);
  assert.match(
    workflow,
    /\^conference-os-vercel-\[a-z0-9-\]\+-the-aie\\\.vercel\\\.app\$/,
  );
  assert.match(workflow, /secrets\.VERCEL_AUTOMATION_BYPASS_SECRET/);
});

/**
 * Map GitHub context paths used in the workflow concurrency expression
 * onto helper event fields. Unknown paths fail the test so a new
 * operand cannot silently skip the computed-behaviour check.
 *
 * The evaluator below is an independent interpreter of the YAML/constant
 * expression: it does not call previewSmokeConcurrencyGroup. String
 * equality of PREVIEW_SMOKE_CONCURRENCY_GROUP_EXPR against YAML only
 * catches unilateral drift; this catches coordinated drift where YAML
 * and the exported constant change together while the helper's
 * composition logic diverges.
 */
const GITHUB_CONTEXT_TO_EVENT_FIELD = Object.freeze({
  'github.event.deployment.sha': 'sha',
  'github.run_id': 'runId',
  'github.event.deployment_status.environment': 'statusEnvironment',
  'github.event.deployment.environment': 'deploymentEnvironment',
});

function githubExprTruthy(value) {
  return value !== null && value !== undefined && value !== '' && value !== false && value !== 0;
}

function evaluatePreviewSmokeConcurrencyExpr(expr, event) {
  return expr.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_, inner) => {
    const operands = inner.split('||').map((s) => s.trim()).filter(Boolean);
    for (const path of operands) {
      const field = GITHUB_CONTEXT_TO_EVENT_FIELD[path];
      if (!field) {
        throw new Error(`unmapped GitHub context path in concurrency expression: ${path}`);
      }
      const value = event[field];
      if (githubExprTruthy(value)) return String(value);
    }
    return '';
  });
}

function previewSmokeGroupingFixtures() {
  const sha = 'a'.repeat(40);
  const shaB = 'b'.repeat(40);
  const canonical = 'Preview – conference-os-vercel';
  const sibling = 'Preview – conference-os-demo';
  const runA = '111';
  const runB = '222';

  const canonicalSuccess = {
    sha,
    statusEnvironment: canonical,
    state: 'success',
    runId: runA,
  };
  const siblingSuccess = {
    sha,
    statusEnvironment: sibling,
    state: 'success',
    runId: runB,
  };
  const sameProjectRedeploy = {
    sha,
    statusEnvironment: canonical,
    state: 'success',
    runId: runB,
  };
  const sameProjectFailure = {
    sha,
    statusEnvironment: canonical,
    state: 'failure',
    runId: runB,
  };
  const sameProjectInProgress = {
    sha,
    statusEnvironment: canonical,
    state: 'in_progress',
    runId: runB,
  };
  const sameProjectQueued = {
    sha,
    statusEnvironment: canonical,
    state: 'queued',
    runId: runB,
  };
  const differentShaSameProject = {
    sha: shaB,
    statusEnvironment: canonical,
    state: 'success',
    runId: runB,
  };
  const missingStatusEnv = {
    sha,
    statusEnvironment: '',
    deploymentEnvironment: canonical,
    state: 'success',
    runId: runA,
  };
  const missingBothEnvs = {
    sha,
    statusEnvironment: '',
    deploymentEnvironment: '',
    state: 'success',
    runId: runA,
  };
  const missingBothEnvsOtherRun = {
    sha,
    statusEnvironment: '',
    deploymentEnvironment: '',
    state: 'success',
    runId: runB,
  };
  const caseFoldedCanonical = {
    sha,
    statusEnvironment: canonical.toLowerCase(),
    state: 'success',
    runId: runB,
  };
  const statusEnvBeatsDeploymentEnv = {
    sha,
    statusEnvironment: canonical,
    deploymentEnvironment: sibling,
    state: 'success',
    runId: runA,
  };

  const cases = [
    {
      name: 'same-SHA/different-project',
      a: canonicalSuccess,
      b: siblingSuccess,
      aKey: `preview-smoke-${sha}-${canonical}`,
      bKey: `preview-smoke-${sha}-${sibling}`,
      contend: false,
    },
    {
      name: 'same-project successor-success',
      a: canonicalSuccess,
      b: sameProjectRedeploy,
      aKey: `preview-smoke-${sha}-${canonical}`,
      bKey: `preview-smoke-${sha}-${canonical}`,
      contend: true,
    },
    {
      name: 'same-project successor-failure',
      a: canonicalSuccess,
      b: sameProjectFailure,
      aKey: `preview-smoke-${sha}-${canonical}`,
      bKey: `preview-smoke-${sha}-${canonical}`,
      contend: false,
    },
    {
      name: 'same-project successor-in_progress does not run the job',
      a: canonicalSuccess,
      b: sameProjectInProgress,
      aKey: `preview-smoke-${sha}-${canonical}`,
      bKey: `preview-smoke-${sha}-${canonical}`,
      contend: false,
    },
    {
      name: 'same-project successor-queued does not run the job',
      a: canonicalSuccess,
      b: sameProjectQueued,
      aKey: `preview-smoke-${sha}-${canonical}`,
      bKey: `preview-smoke-${sha}-${canonical}`,
      contend: false,
    },
    {
      name: 'different-SHA/same-project',
      a: canonicalSuccess,
      b: differentShaSameProject,
      aKey: `preview-smoke-${sha}-${canonical}`,
      bKey: `preview-smoke-${shaB}-${canonical}`,
      contend: false,
    },
    {
      name: 'missing-environment falls back rather than empty suffix',
      a: missingStatusEnv,
      b: missingBothEnvs,
      aKey: `preview-smoke-${sha}-${canonical}`,
      bKey: `preview-smoke-${sha}-${runA}`,
      contend: false,
    },
    {
      name: 'two missing-environment runs with different run ids do not contend',
      a: missingBothEnvs,
      b: missingBothEnvsOtherRun,
      aKey: `preview-smoke-${sha}-${runA}`,
      bKey: `preview-smoke-${sha}-${runB}`,
      contend: false,
    },
    {
      name: 'ASCII-case variants contend (sound for this domain; not an exact GitHub model)',
      a: canonicalSuccess,
      b: caseFoldedCanonical,
      aKey: `preview-smoke-${sha}-${canonical}`,
      bKey: `preview-smoke-${sha}-${canonical.toLowerCase()}`,
      contend: true,
    },
    {
      name: 'nonempty deployment_status.environment precedes nonempty deployment.environment',
      a: statusEnvBeatsDeploymentEnv,
      b: siblingSuccess,
      aKey: `preview-smoke-${sha}-${canonical}`,
      bKey: `preview-smoke-${sha}-${sibling}`,
      contend: false,
    },
  ];

  return {
    sha,
    canonical,
    canonicalSuccess,
    sameProjectFailure,
    sameProjectInProgress,
    sameProjectQueued,
    cases,
  };
}

test('preview-smoke concurrency is on the job, not the workflow', async () => {
  // These assertions check YAML structure and the group expression's
  // composition. GitHub's actual cancellation behaviour is not exercised.
  const source = await readFile(WORKFLOW, 'utf8');
  const workflow = await loadPreviewSmokeWorkflow();
  const job = workflow.jobs['preview-smoke'];

  assert.equal(workflow.concurrency, undefined);
  assert.doesNotMatch(source, /^concurrency:/m);
  assert.ok(job.concurrency, 'missing jobs.preview-smoke.concurrency');

  const group = String(job.concurrency.group ?? '');
  assert.equal(group.replace(/\s+/g, ' ').trim(), PREVIEW_SMOKE_CONCURRENCY_GROUP_EXPR);
  assert.match(group, /\$\{\{/);
  assert.match(
    group,
    /github\.event\.deployment_status\.environment\s*\|\|\s*github\.event\.deployment\.environment\s*\|\|\s*github\.run_id/,
  );
  assert.doesNotMatch(
    group,
    /^preview-smoke-\$\{\{\s*github\.event\.deployment\.sha\s*\|\|\s*github\.run_id\s*\}\}$/,
  );
  assert.equal(job.concurrency['cancel-in-progress'], true);
});

test('preview-smoke helper computed groups match evaluating the YAML expression', async () => {
  const workflow = await loadPreviewSmokeWorkflow();
  const yamlGroup = String(workflow.jobs['preview-smoke'].concurrency.group ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const { cases } = previewSmokeGroupingFixtures();
  const events = cases.flatMap((row) => [row.a, row.b]);

  for (const event of events) {
    const fromHelper = previewSmokeConcurrencyGroup(event);
    const fromYamlExpr = evaluatePreviewSmokeConcurrencyExpr(yamlGroup, event);
    const fromConstant = evaluatePreviewSmokeConcurrencyExpr(
      PREVIEW_SMOKE_CONCURRENCY_GROUP_EXPR,
      event,
    );
    assert.equal(
      fromHelper,
      fromYamlExpr,
      `helper vs YAML expression for ${JSON.stringify(event)}`,
    );
    assert.equal(
      fromHelper,
      fromConstant,
      `helper vs exported constant expression for ${JSON.stringify(event)}`,
    );
  }
});

test('preview-smoke comment lines contain the cancel-in-progress and run_id trade phrases', async () => {
  // Phrase presence in comments only — not a proof that the comments
  // are correct, and not a search of executable YAML.
  const collapsedComments = (await readFile(WORKFLOW, 'utf8'))
    .split('\n')
    .filter((line) => /^[ \t]*#/.test(line))
    .map((line) => line.replace(/^[ \t]*#[ \t]?/, ''))
    .join(' ')
    .replace(/\s+/g, ' ');
  assert.doesNotMatch(collapsedComments, /A genuine Playwright failure still stamps FAIL/);
  assert.doesNotMatch(collapsedComments, /The cancelling successor is itself a smoke/);
  assert.doesNotMatch(collapsedComments, /the latest run publishes/);
  assert.match(collapsedComments, /already-observed Playwright failure is not published/);
  assert.match(collapsedComments, /does not guarantee scheduling order/);
  assert.match(collapsedComments, /disables supersession/);
  assert.match(collapsedComments, /concurrent duplicate smokes/);
});

test('preview-smoke publish step uses !cancelled() so an already-cancelled job skips the step', async () => {
  // #1468 regression guard, not a #1495 detector: this passes on
  // unfixed YAML. It proves only that the final-status step still
  // uses !cancelled() and excludes always(). A job already cancelled
  // when the condition is evaluated skips the step. This does not
  // eliminate the race where cancellation arrives after the POST has
  // begun.
  const workflow = await loadPreviewSmokeWorkflow();
  const publish = workflow.jobs['preview-smoke'].steps.find(
    (step) => step.name === 'Publish deployed-SHA final status',
  );
  assert.ok(publish, 'missing Publish deployed-SHA final status step');
  assert.match(String(publish.if ?? ''), /!cancelled\(\)/);
  assert.doesNotMatch(String(publish.if ?? ''), /\balways\(\)/);
});

test('preview-smoke cancelled-status step terminalizes pending without a smoke verdict', async () => {
  const workflow = await loadPreviewSmokeWorkflow();
  const steps = workflow.jobs['preview-smoke'].steps;
  const cancelled = steps.find(
    (step) => step.name === 'Publish deployed-SHA cancelled status',
  );
  const playwrightIndex = steps.findIndex(
    (step) => step.name === 'Preview-deploy Playwright smoke',
  );
  const cancelledIndex = steps.findIndex(
    (step) => step.name === 'Publish deployed-SHA cancelled status',
  );

  assert.ok(cancelled, 'missing Publish deployed-SHA cancelled status step');
  assert.equal(
    String(cancelled.if ?? ''),
    "${{ cancelled() && steps.pending.outcome == 'success' }}",
  );
  assert.match(String(cancelled.if ?? ''), /\bcancelled\(\)/);
  assert.doesNotMatch(String(cancelled.if ?? ''), /!cancelled\(\)/);
  assert.match(
    String(cancelled.if ?? ''),
    /steps\.pending\.outcome == 'success'/,
  );
  assert.match(String(cancelled.run ?? ''), /-f state="error"/);
  assert.match(String(cancelled.run ?? ''), /-f context="preview-smoke"/);

  const descriptionArg = String(cancelled.run ?? '').match(
    /-f description=("[^"]*"|'[^']*'|[^\s\\]+)/,
  );
  assert.ok(descriptionArg, 'missing -f description= argument');
  assert.doesNotMatch(descriptionArg[1], /fail|failed/i);

  assert.ok(
    playwrightIndex >= 0,
    'missing Preview-deploy Playwright smoke step',
  );
  assert.ok(
    cancelledIndex > playwrightIndex,
    'cancelled-status step must be after Playwright so it is reached under cancellation',
  );
});

test('preview-smoke concurrency group strings compose the intended grouping', () => {
  // Verifies key composition from a simulated event payload. Does not
  // exercise GitHub Actions' scheduler or cancel-in-progress behaviour.
  const {
    canonicalSuccess,
    sameProjectFailure,
    sameProjectInProgress,
    sameProjectQueued,
    cases,
  } = previewSmokeGroupingFixtures();

  for (const row of cases) {
    const aKey = previewSmokeConcurrencyGroup(row.a);
    const bKey = previewSmokeConcurrencyGroup(row.b);
    assert.equal(aKey, row.aKey, `${row.name}: a key`);
    assert.equal(bKey, row.bKey, `${row.name}: b key`);
    assert.equal(
      previewSmokeJobsContend(row.a, row.b),
      row.contend,
      `${row.name}: contend`,
    );
    assert.doesNotMatch(aKey, /preview-smoke-[0-9a-f]{40}-$/);
    assert.doesNotMatch(bKey, /preview-smoke-[0-9a-f]{40}-$/);
  }

  assert.equal(previewSmokeJobRuns(canonicalSuccess), true);
  assert.equal(previewSmokeJobRuns(sameProjectFailure), false);
  assert.equal(previewSmokeJobRuns({ ...canonicalSuccess, state: 'error' }), false);
  assert.equal(previewSmokeJobRuns({ ...canonicalSuccess, state: 'pending' }), false);
  assert.equal(previewSmokeJobRuns(sameProjectInProgress), false);
  assert.equal(previewSmokeJobRuns(sameProjectQueued), false);
});
