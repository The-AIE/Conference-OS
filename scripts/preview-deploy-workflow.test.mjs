/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { dump, load } from 'js-yaml';
import {
  PREVIEW_SMOKE_CANCEL_REPLACEABLE_STATES,
  PREVIEW_SMOKE_CANCEL_TERMINAL_STATES,
  PREVIEW_SMOKE_CONCURRENCY_GROUP_EXPR,
  PREVIEW_SMOKE_STATUS_CONTEXT,
  latestCommitStatusState,
  previewSmokeCancelDecision,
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

const FIXTURES = new URL(
  '../tests/fixtures/workflow-contract-1522/',
  import.meta.url,
);

async function loadPreviewSmokeWorkflow() {
  return load(await readFile(WORKFLOW, 'utf8'));
}

function loadFixtureYaml(name) {
  return readFileSync(new URL(name, FIXTURES), 'utf8');
}

function previewSmokeJob(doc) {
  const job = doc?.jobs?.['preview-smoke'];
  assert.ok(job, 'missing jobs.preview-smoke');
  assert.ok(Array.isArray(job.steps) && job.steps.length > 0, 'missing preview-smoke steps');
  return job;
}

function stepByName(job, name) {
  const step = job.steps.find((entry) => entry.name === name);
  assert.ok(step, `missing step ${name}`);
  return step;
}

function checkoutStep(job) {
  const step = job.steps.find((entry) => entry.uses === 'actions/checkout@v7');
  assert.ok(step, 'missing actions/checkout@v7');
  return step;
}

function assertStepHasNoIf(step, label) {
  assert.equal(
    Object.hasOwn(step ?? {}, 'if'),
    false,
    `${label} must have no if: (unconditional step); got if: ${JSON.stringify(step?.if)}`,
  );
}

function dumpStep(step) {
  return dump(step ?? {}, { lineWidth: -1, noRefs: true });
}

const CHECKOUT_REGION_FORBIDDEN = Object.freeze([
  /github\.event_name == 'workflow_dispatch' && github\.sha/,
  /github\.sha/,
  /github\.event\.inputs/,
  /github\.event\.deployment\.sha/,
]);

function assertCheckoutInstallRegion(steps, start, endExclusive) {
  assert.ok(start >= 0, 'missing actions/checkout@v7');
  assert.ok(endExclusive > start, 'Install dependencies must follow checkout');
  for (let i = start; i < endExclusive; i += 1) {
    const step = steps[i];
    const surface = dumpStep(step);
    const label = `preview-smoke steps[${i}] (${step?.name ?? step?.uses ?? 'unnamed'}) in checkout→install region`;
    for (const pattern of CHECKOUT_REGION_FORBIDDEN) {
      assert.doesNotMatch(surface, pattern, `${label} matches ${pattern}`);
    }
  }
}

function assertReadinessPlaywrightRegion(steps, start, endExclusive) {
  assert.ok(start >= 0, 'missing readiness-step marker');
  assert.ok(endExclusive > start, 'readiness markers missing or out of order');
  for (let i = start; i < endExclusive; i += 1) {
    const step = steps[i];
    const surface = dumpStep(step);
    const label = `preview-smoke steps[${i}] (${step?.name ?? 'unnamed'}) in readiness→Playwright region`;
    assert.doesNotMatch(
      surface,
      /--location(?:-trusted)?\b/,
      `${label} uses curl --location`,
    );
    assert.doesNotMatch(
      surface,
      /(?:^|[\s"'=])-[A-Za-z]*L[A-Za-z]*/m,
      `${label} uses curl -L / combined short options`,
    );
  }
}

function assertAuthorizeBeforeSecret(doc) {
  const job = previewSmokeJob(doc);
  const names = job.steps.map((entry) => entry.name);
  const uses = job.steps.map((entry) => entry.uses);
  const authorize = names.indexOf('Authorize deployed source before secret use');
  const requireSecret = names.indexOf('Require protection-bypass secret');
  const checkout = uses.indexOf('actions/checkout@v7');
  assert.ok(authorize >= 0, 'missing Authorize deployed source before secret use');
  assert.ok(requireSecret > authorize, 'require-secret must follow authorize');
  assert.ok(checkout > authorize, 'checkout must follow authorize');
  const auth = job.steps[authorize];
  assertStepHasNoIf(auth, 'Authorize deployed source before secret use');
  assertStepHasNoIf(job.steps[requireSecret], 'Require protection-bypass secret');
  assert.ok(auth.env?.DEPLOYMENT_REPOSITORY_URL, 'DEPLOYMENT_REPOSITORY_URL');
  assert.match(String(auth.env?.DEPLOYMENT_CREATOR ?? ''), /deployment\.creator\.login/);
  assert.match(auth.run ?? '', /vercel\[bot\]/);
  assert.match(auth.run ?? '', /\.head\.repo\.full_name != \$repo/);
  assert.doesNotMatch(
    String(job.steps[checkout].with?.ref ?? ''),
    /github\.event\.deployment\.sha/,
  );
}

function assertSecretCheckoutDefaultBranch(doc) {
  const job = previewSmokeJob(doc);
  const checkout = checkoutStep(job);
  const checkoutIndex = job.steps.indexOf(checkout);
  const install = job.steps.findIndex((entry) => entry.name === 'Install dependencies');
  assert.ok(install > checkoutIndex, 'Install dependencies must follow checkout');
  assertStepHasNoIf(checkout, 'secret-bearing actions/checkout@v7');
  const ref = String(checkout.with?.ref ?? '');
  assert.match(
    ref,
    /github\.event\.repository\.default_branch/,
  );
  assert.doesNotMatch(
    ref,
    /github\.event_name == 'workflow_dispatch' && github\.sha/,
  );
  assert.doesNotMatch(ref, /github\.sha/);
  assert.doesNotMatch(ref, /github\.event\.inputs/);
  assert.doesNotMatch(ref, /github\.event\.deployment\.sha/);
  assertCheckoutInstallRegion(job.steps, checkoutIndex, install);
}

function assertReadinessNoFollowRedirect(doc) {
  const job = previewSmokeJob(doc);
  const readiness = job.steps.find((entry) =>
    String(entry.name ?? '').startsWith('Wait for preview to answer'),
  );
  assert.ok(readiness, 'missing readiness-step marker');
  const smoke = stepByName(job, 'Preview-deploy Playwright smoke');
  const readinessIndex = job.steps.indexOf(readiness);
  const smokeIndex = job.steps.indexOf(smoke);
  assert.ok(
    smokeIndex > readinessIndex,
    'readiness markers missing or out of order',
  );
  assertStepHasNoIf(readiness, 'Wait for preview to answer');
  assert.doesNotMatch(readiness.run ?? '', /--location(?:-trusted)?\b/);
  assert.doesNotMatch(readiness.run ?? '', /(?:^|[\s"'=])-[A-Za-z]*L[A-Za-z]*/m);
  assertReadinessPlaywrightRegion(job.steps, readinessIndex, smokeIndex);
}

function hostAllowlistPattern(run) {
  const match = String(run ?? '').match(/\[\[\s*"\$HOST"\s*=~\s*(\S+)\s*\]\]/);
  assert.ok(match, 'Resolve preview base URL must contain [[ "$HOST" =~ PATTERN ]]');
  return match[1];
}

function bashEreMatch(pattern, value) {
  return spawnSync(
    'bash',
    ['-c', '[[ "$1" =~ $2 ]]; exit $?', 'bash', value, pattern],
    { encoding: 'utf8' },
  );
}

/**
 * True when `pattern` has a `|` at ERE group depth 0. POSIX bracket
 * expressions do not treat `\` as an escape: a leading `]` (or `^]`) is
 * literal, and the next `]` terminates the class. `\[` / `\|` outside a
 * class remain escaped.
 */
// The canonical host allowlist is ONE anchored ERE; a legitimate Vercel hostname
// never contains `|`. Any `|` — top-level, grouped `(a|b)`, or a literal inside a
// bracket expression — is a way to widen the allowlist past the single canonical
// branch, so reject the character outright. This deliberately avoids parsing ERE
// bracket expressions (POSIX classes `[[:lower:]]`, collating `[[.x.]]`,
// equivalence `[[=x=]]`, leading `]`, backslash-not-an-escape): a hand-rolled ERE
// lexer kept hiding a top-level `|` behind one more bracket edge case (#1528).
// "No `|` at all" is both simpler and strictly stronger.
function hostPatternHasAlternation(pattern) {
  return pattern.includes('|');
}

const CANONICAL_VERCEL_HOSTS_ACCEPTED = Object.freeze([
  'conference-os-vercel-git-fix-1522-the-aie.vercel.app',
  'conference-os-vercel-abc123def-the-aie.vercel.app',
]);
const CANONICAL_VERCEL_HOSTS_REJECTED = Object.freeze([
  'conference-os-vercel.attacker.example',
  'conference-os-vercel-git-x-the-aie.vercel.app.evil.com',
  'evil.conference-os-vercel-git-x-the-aie.vercel.app',
  'xconference-os-vercel-git-x-the-aie.vercel.app',
  'conference-os-demo-git-x-the-aie.vercel.app',
]);

function assertCanonicalVercelHost(doc) {
  const job = previewSmokeJob(doc);
  const resolve = stepByName(job, 'Resolve preview base URL');
  assertStepHasNoIf(resolve, 'Resolve preview base URL');
  const pattern = hostAllowlistPattern(resolve.run);
  assert.doesNotMatch(pattern, /\(\?[!<=:]/);
  assert.ok(
    pattern.startsWith('^') && pattern.endsWith('$'),
    `host allowlist ERE must be anchored with ^...$; got ${JSON.stringify(pattern)}`,
  );
  // A second ^...$ alternative stays string-anchored and can match every
  // current sample while still admitting an extra host. Fail closed.
  assert.equal(
    hostPatternHasAlternation(pattern),
    false,
    `host allowlist ERE must not contain any alternation (a bare or bracketed |); got ${JSON.stringify(pattern)}`,
  );
  for (const host of CANONICAL_VERCEL_HOSTS_ACCEPTED) {
    const allowed = bashEreMatch(pattern, host);
    assert.equal(
      allowed.status,
      0,
      `canonical host ${host} must match; stderr=${allowed.stderr}`,
    );
  }
  for (const host of CANONICAL_VERCEL_HOSTS_REJECTED) {
    const denied = bashEreMatch(pattern, host);
    assert.notEqual(
      denied.status,
      0,
      `host ${host} must be rejected by the preview allowlist`,
    );
  }
}

test('preview smoke authorizes the deployed source before secret use', async () => {
  const workflow = await readFile(WORKFLOW, 'utf8');
  const doc = load(workflow);
  assertAuthorizeBeforeSecret(doc);
  assert.match(workflow, /DEPLOYMENT_REPOSITORY_URL/);
  assert.match(workflow, /DEPLOYMENT_CREATOR.*\n[\s\S]*vercel\[bot\]/);
  assert.match(workflow, /\.head\.repo\.full_name != \$repo/);
  assert.match(
    workflow,
    /github\.event\.repository\.default_branch/,
  );
});

test('secret-bearing checkout is always default-branch code', async () => {
  const workflow = await readFile(WORKFLOW, 'utf8');
  assertSecretCheckoutDefaultBranch(load(workflow));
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

  // Reject every curl redirect form, including --location, -L, and
  // combined short options such as -fsSL / -LfsS. Scan the whole step
  // (not one line) so a continued `curl \` / `-L` split still fails.
  assertReadinessNoFollowRedirect(load(workflow));
  const readinessStart = workflow.indexOf('Wait for preview to answer');
  const readinessEnd = workflow.indexOf('Preview-deploy Playwright smoke');
  assert.ok(readinessStart >= 0, 'missing readiness-step marker');
  assert.ok(
    readinessEnd > readinessStart,
    'readiness markers missing or out of order',
  );
  const readinessRegion = workflow.slice(readinessStart, readinessEnd);
  assert.doesNotMatch(readinessRegion, /--location(?:-trusted)?\b/);
  assert.doesNotMatch(readinessRegion, /(?:^|[\s"'=])-[A-Za-z]*L[A-Za-z]*/m);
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
  const playwright = stepByName(
    previewSmokeJob(load(workflow)),
    'Preview-deploy Playwright smoke',
  );
  assertStepHasNoIf(playwright, 'Preview-deploy Playwright smoke');
  assert.equal(playwright['continue-on-error'], undefined);
});

test('lane stays scoped to the canonical conference-os-vercel Preview', async () => {
  const workflow = await readFile(WORKFLOW, 'utf8');
  assert.match(workflow, /conference-os-vercel/);
  assert.match(
    workflow,
    /\^conference-os-vercel-\[a-z0-9-\]\+-the-aie\\\.vercel\\\.app\$/,
  );
  assert.match(workflow, /secrets\.VERCEL_AUTOMATION_BYPASS_SECRET/);
  assertCanonicalVercelHost(load(workflow));
});

/**
 * Map GitHub context paths used in the workflow concurrency expression
 * and the preview-smoke job `if:` onto helper event fields. Unknown
 * paths fail the test so a new operand cannot silently skip the
 * computed-behaviour check.
 *
 * The evaluators below are independent interpreters of the YAML/constant
 * expressions: they do not call previewSmokeConcurrencyGroup or
 * previewSmokeJobRuns. String equality of PREVIEW_SMOKE_CONCURRENCY_GROUP_EXPR
 * / PREVIEW_SMOKE_IF_EXPR against YAML only catches unilateral drift;
 * evaluation catches coordinated drift where YAML and the exported
 * constant change together while the helper's composition logic diverges.
 */
const GITHUB_CONTEXT_TO_EVENT_FIELD = Object.freeze({
  'github.event.deployment.sha': 'sha',
  'github.run_id': 'runId',
  'github.event.deployment_status.environment': 'statusEnvironment',
  'github.event.deployment.environment': 'deploymentEnvironment',
  'github.event.deployment_status.state': 'state',
  'github.event.deployment_status.target_url': 'targetUrl',
});

/**
 * Whitespace-normalized pin of jobs['preview-smoke'].if. Catches unilateral
 * YAML drift; the run/skip matrix below catches coordinated drift.
 */
export const PREVIEW_SMOKE_IF_EXPR =
  "github.event.deployment_status.state == 'success' && github.event.deployment.environment != 'Production' && github.event.deployment_status.environment != 'Production' && ( contains(github.event.deployment.environment, 'Preview') || contains(github.event.deployment_status.environment, 'Preview') || startsWith(github.event.deployment.environment, 'preview') || startsWith(github.event.deployment_status.environment, 'preview') ) && ( contains(github.event.deployment.environment, 'conference-os-vercel') || contains(github.event.deployment_status.environment, 'conference-os-vercel') || contains(github.event.deployment_status.target_url, 'conference-os-vercel') )";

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

function resolvePreviewSmokeIfContext(path, event) {
  const field = GITHUB_CONTEXT_TO_EVENT_FIELD[path];
  if (!field) {
    throw new Error(`unmapped GitHub context path in preview-smoke if expression: ${path}`);
  }
  const value = event[field];
  if (value === undefined || value === null) return '';
  return value;
}

function tokenizePreviewSmokeIfExpr(source) {
  const tokens = [];
  const re = /\s*(==|!=|&&|\|\||!|\(|\)|,|'[^']*'|[A-Za-z_][A-Za-z0-9_.]*)/y;
  let pos = 0;
  const text = source.trim();
  while (pos < text.length) {
    re.lastIndex = pos;
    const match = re.exec(text);
    if (!match) {
      throw new Error(
        `unsupported token in preview-smoke if expression: ${JSON.stringify(text.slice(pos))}`,
      );
    }
    tokens.push(match[1]);
    pos = re.lastIndex;
  }
  if (tokens.length === 0) {
    throw new Error('empty preview-smoke if expression');
  }
  return tokens;
}

/**
 * Independent fail-closed interpreter of jobs['preview-smoke'].if.
 * Does not call previewSmokeJobRuns. Throws on any unmapped context
 * path or unsupported token — never returns a default.
 *
 * Models GitHub's documented case-insensitive string equality for
 * `==` / `!=` and the documented case-insensitive `contains` /
 * `startsWith` (locale-independent `toLowerCase()`; operands here are
 * ASCII). Throws rather than guessing on operand types it does not
 * model: anything that is not a string-to-string comparison, including
 * GitHub's number-coercion path for mixed types.
 *
 * @param {unknown} expr
 * @param {object} event
 * @returns {boolean}
 */
function evaluatePreviewSmokeIfExpr(expr, event) {
  if (typeof expr === 'boolean') {
    return expr;
  }
  if (typeof expr !== 'string' || !expr.trim()) {
    throw new Error(
      `Unsupported preview-smoke if expression type: ${expr === undefined || expr === null ? String(expr) : typeof expr}`,
    );
  }

  let source = expr.trim();
  const wrapped = source.match(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/);
  if (wrapped) {
    source = wrapped[1].trim();
  }

  const tokens = tokenizePreviewSmokeIfExpr(source);
  let i = 0;
  const peek = () => tokens[i];
  const eat = (expected) => {
    const token = tokens[i];
    if (expected !== undefined && token !== expected) {
      throw new Error(
        `Expected ${expected} got ${JSON.stringify(token)} in preview-smoke if expression`,
      );
    }
    if (token === undefined) {
      throw new Error('unexpected end of preview-smoke if expression');
    }
    i += 1;
    return token;
  };

  const parseOr = () => {
    let left = parseAnd();
    while (peek() === '||') {
      eat('||');
      const right = parseAnd();
      left = githubExprTruthy(left) || githubExprTruthy(right);
    }
    return left;
  };
  const parseAnd = () => {
    let left = parseEq();
    while (peek() === '&&') {
      eat('&&');
      const right = parseEq();
      left = githubExprTruthy(left) && githubExprTruthy(right);
    }
    return left;
  };
  const parseEq = () => {
    let left = parseUnary();
    while (peek() === '==' || peek() === '!=') {
      const op = eat();
      const right = parseUnary();
      if (typeof left !== 'string' || typeof right !== 'string') {
        const leftType = left === null ? 'null' : typeof left;
        const rightType = right === null ? 'null' : typeof right;
        throw new Error(
          `preview-smoke if expression ${op} does not model ${leftType}/${rightType} operands; both sides must be strings`,
        );
      }
      const equal = left.toLowerCase() === right.toLowerCase();
      left = op === '==' ? equal : !equal;
    }
    return left;
  };
  const parseUnary = () => {
    if (peek() === '!') {
      eat('!');
      return !githubExprTruthy(parseUnary());
    }
    return parseAtom();
  };
  const parseAtom = () => {
    if (peek() === '(') {
      eat('(');
      const value = parseOr();
      eat(')');
      return value;
    }
    const token = peek();
    if (token === undefined) {
      throw new Error('unexpected end of preview-smoke if expression');
    }
    if (token.startsWith("'")) {
      eat();
      return token.slice(1, -1);
    }
    if (token === 'true') {
      eat();
      return true;
    }
    if (token === 'false') {
      eat();
      return false;
    }
    if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(token)) {
      throw new Error(
        `unsupported token in preview-smoke if expression: ${JSON.stringify(token)}`,
      );
    }
    eat();
    if (peek() === '(') {
      if (token !== 'contains' && token !== 'startsWith') {
        throw new Error(
          `unsupported function in preview-smoke if expression: ${token}`,
        );
      }
      eat('(');
      const search = parseOr();
      eat(',');
      const item = parseOr();
      eat(')');
      const haystack = String(search).toLowerCase();
      const needle = String(item).toLowerCase();
      if (token === 'contains') {
        return haystack.includes(needle);
      }
      return haystack.startsWith(needle);
    }
    return resolvePreviewSmokeIfContext(token, event);
  };

  const value = parseOr();
  if (i !== tokens.length) {
    throw new Error(
      `Trailing tokens ${JSON.stringify(tokens.slice(i))} in preview-smoke if expression`,
    );
  }
  return githubExprTruthy(value);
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
    siblingSuccess,
    sameProjectFailure,
    sameProjectInProgress,
    sameProjectQueued,
    cases,
  };
}

function assertPreviewSmokeJobIf(doc) {
  const job = previewSmokeJob(doc);
  const {
    canonicalSuccess,
    siblingSuccess,
    sameProjectFailure,
    sameProjectInProgress,
    sameProjectQueued,
  } = previewSmokeGroupingFixtures();

  const rows = [
    {
      name: 'canonical Preview conference-os-vercel success',
      event: canonicalSuccess,
      runs: true,
    },
    {
      name: 'canonical state=failure',
      event: sameProjectFailure,
      runs: false,
    },
    {
      name: 'canonical state=error',
      event: { ...canonicalSuccess, state: 'error' },
      runs: false,
    },
    {
      name: 'canonical state=pending',
      event: { ...canonicalSuccess, state: 'pending' },
      runs: false,
    },
    {
      name: 'canonical state=in_progress',
      event: sameProjectInProgress,
      runs: false,
    },
    {
      name: 'canonical state=queued',
      event: sameProjectQueued,
      runs: false,
    },
    {
      name: 'deployment.environment=Production',
      event: { ...canonicalSuccess, deploymentEnvironment: 'Production' },
      runs: false,
    },
    {
      name: 'deployment_status.environment=Production',
      event: { ...canonicalSuccess, statusEnvironment: 'Production' },
      runs: false,
    },
    {
      name: 'sibling conference-os-demo success without canonical discriminator',
      event: siblingSuccess,
      runs: false,
    },
    {
      name: 'status environment PREVIEW with conference-os-vercel target_url',
      event: {
        ...canonicalSuccess,
        statusEnvironment: 'PREVIEW',
        targetUrl: 'https://conference-os-vercel-git-x-the-aie.vercel.app',
      },
      runs: true,
    },
    {
      name: 'status environment Preview – Conference-OS-Vercel',
      event: {
        ...canonicalSuccess,
        statusEnvironment: 'Preview – Conference-OS-Vercel',
      },
      runs: true,
    },
  ];

  for (const row of rows) {
    assert.equal(
      evaluatePreviewSmokeIfExpr(job.if, row.event),
      row.runs,
      `${row.name}: preview-smoke if must ${row.runs ? 'run' : 'skip'}`,
    );
  }

  assert.equal(
    String(job.if).replace(/\s+/g, ' ').trim(),
    PREVIEW_SMOKE_IF_EXPR,
  );
}

test('preview-smoke job if is evaluated fail-closed on a run/skip matrix', async () => {
  assertPreviewSmokeJobIf(await loadPreviewSmokeWorkflow());
});

test("preview-smoke if interpreter models GitHub case-insensitive string == and throws on unmodeled operand types", () => {
  assert.equal(
    evaluatePreviewSmokeIfExpr("'failure' == 'FAILURE'", {}),
    true,
  );
  assert.equal(
    evaluatePreviewSmokeIfExpr("'failure' != 'FAILURE'", {}),
    false,
  );
  assert.equal(
    evaluatePreviewSmokeIfExpr("contains('PREVIEW', 'preview')", {}),
    true,
  );
  assert.equal(
    evaluatePreviewSmokeIfExpr("startsWith('PREVIEW-foo', 'preview')", {}),
    true,
  );
  assert.equal(
    evaluatePreviewSmokeIfExpr("contains('Conference-OS-Vercel', 'conference-os-vercel')", {}),
    true,
  );
  assert.throws(
    () => evaluatePreviewSmokeIfExpr("true == 'true'", {}),
    /preview-smoke if expression == does not model boolean\/string operands; both sides must be strings/,
  );
  assert.throws(
    () => evaluatePreviewSmokeIfExpr("false != 'false'", {}),
    /preview-smoke if expression != does not model boolean\/string operands; both sides must be strings/,
  );
});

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

  const run = String(cancelled.run ?? '');
  const getIdx = run.indexOf('commits/$DEPLOYED_SHA/statuses?per_page=100');
  const postIdx = run.indexOf('--method POST');
  assert.ok(
    getIdx >= 0,
    'cancelled-status step must GET list-commit-statuses before writing',
  );
  assert.ok(postIdx > getIdx, 'GET must precede POST');
  assert.match(
    run,
    /select\(\.context == "preview-smoke"\)/,
  );
  assert.match(run, /case "\$current" in/);
  assert.match(run, /^\s*pending\)/m);
  assert.match(run, /^\s*success\|failure\|error\)/m);
  assert.match(run, /-f state="error"/);
  assert.match(run, /-f context="preview-smoke"/);
  assert.doesNotMatch(run, /-f state="success"/);
  assert.doesNotMatch(run, /-f state="failure"/);

  const descriptionArg = run.match(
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

/**
 * Quote a value for embedding in a bash single-quoted string.
 *
 * @param {unknown} value
 * @returns {string}
 */
function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/**
 * Execute the cancelled-status step's `run` script against a mocked `gh`.
 * GET returns `currentState` (already jq-extracted). POST is recorded.
 * This is the executed write, not a regex stand-in for it.
 *
 * @param {string} run
 * @param {{ currentState?: string, getFail?: boolean }} [opts]
 * @returns {{ rc: number, posts: string, posted: boolean, stdout: string }}
 */
function runCancelledStatusScript(run, { currentState = '', getFail = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'preview-smoke-cancel-'));
  const postLog = join(dir, 'posts.log');
  const wrapper = join(dir, 'wrap.sh');
  writeFileSync(postLog, '');
  writeFileSync(
    wrapper,
    [
      `POST_LOG=${shellQuote(postLog)}`,
      'GH_REPO=owner/repo',
      `DEPLOYED_SHA=${'a'.repeat(40)}`,
      'TARGET_URL=https://example.test/run/1',
      `CURRENT_STATE=${shellQuote(currentState)}`,
      `GH_GET_FAIL=${getFail ? '1' : '0'}`,
      'gh() {',
      '  if [ "${1:-}" = api ] && [ "${2:-}" = --method ]; then',
      '    printf "%s\\n" "$*" >> "$POST_LOG"',
      '    return 0',
      '  fi',
      '  if [ "${1:-}" = api ]; then',
      '    if [ "$GH_GET_FAIL" = 1 ]; then',
      '      return 1',
      '    fi',
      '    printf "%s" "$CURRENT_STATE"',
      '    return 0',
      '  fi',
      '  echo "unexpected gh: $*" >&2',
      '  return 1',
      '}',
      run,
    ].join('\n'),
  );
  try {
    let stdout = '';
    let rc = 0;
    try {
      stdout = execFileSync('bash', [wrapper], { encoding: 'utf8' });
    } catch (error) {
      rc = typeof error.status === 'number' ? error.status : 1;
      stdout = `${error.stdout ?? ''}${error.stderr ?? ''}`;
    }
    const posts = readFileSync(postLog, 'utf8');
    return { rc, posts, posted: Boolean(posts.trim()), stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('preview-smoke cancel decision never overwrites a terminal verdict', () => {
  assert.deepEqual([...PREVIEW_SMOKE_CANCEL_REPLACEABLE_STATES], ['pending']);
  assert.deepEqual(
    [...PREVIEW_SMOKE_CANCEL_TERMINAL_STATES],
    ['success', 'failure', 'error'],
  );
  for (const state of PREVIEW_SMOKE_CANCEL_REPLACEABLE_STATES) {
    assert.equal(previewSmokeCancelDecision(state), 'write-error');
  }
  for (const state of PREVIEW_SMOKE_CANCEL_TERMINAL_STATES) {
    assert.equal(previewSmokeCancelDecision(state), 'leave');
  }
  assert.equal(previewSmokeCancelDecision(null), 'refuse');
  assert.equal(previewSmokeCancelDecision(undefined), 'refuse');
  assert.equal(previewSmokeCancelDecision(''), 'refuse');
  assert.equal(previewSmokeCancelDecision('cancelled'), 'refuse');
  assert.equal(PREVIEW_SMOKE_STATUS_CONTEXT, 'preview-smoke');
});

test('latest preview-smoke status is the newest matching context, fail-closed otherwise', () => {
  assert.equal(
    latestCommitStatusState(
      [
        { context: 'ci', state: 'pending' },
        { context: 'preview-smoke', state: 'success' },
        { context: 'preview-smoke', state: 'pending' },
      ],
      'preview-smoke',
    ),
    'success',
  );
  assert.equal(
    previewSmokeCancelDecision(
      latestCommitStatusState(
        [
          { context: 'preview-smoke', state: 'success' },
          { context: 'preview-smoke', state: 'pending' },
        ],
        PREVIEW_SMOKE_STATUS_CONTEXT,
      ),
    ),
    'leave',
  );
  assert.equal(
    previewSmokeCancelDecision(
      latestCommitStatusState(
        [{ context: 'preview-smoke', state: 'pending' }],
        PREVIEW_SMOKE_STATUS_CONTEXT,
      ),
    ),
    'write-error',
  );
  assert.equal(latestCommitStatusState(null, 'preview-smoke'), null);
  assert.equal(latestCommitStatusState({}, 'preview-smoke'), null);
  assert.equal(latestCommitStatusState([], 'preview-smoke'), null);
  assert.equal(
    latestCommitStatusState(
      [{ context: 'preview-smoke', state: '' }],
      'preview-smoke',
    ),
    null,
  );
  assert.equal(
    previewSmokeCancelDecision(latestCommitStatusState(null, 'preview-smoke')),
    'refuse',
  );
});

test('cancelled-status publisher POSTs error only over pending, never over success', async () => {
  const workflow = await loadPreviewSmokeWorkflow();
  const cancelled = workflow.jobs['preview-smoke'].steps.find(
    (step) => step.name === 'Publish deployed-SHA cancelled status',
  );
  assert.ok(cancelled, 'missing Publish deployed-SHA cancelled status step');
  const run = String(cancelled.run ?? '');

  const pending = runCancelledStatusScript(run, { currentState: 'pending' });
  assert.equal(pending.rc, 0, pending.stdout);
  assert.equal(pending.posted, true);
  assert.match(pending.posts, /-f state=error\b|-f state="error"/);
  assert.doesNotMatch(pending.posts, /-f state="success"|-f state=success\b/);
  assert.doesNotMatch(pending.posts, /-f state="failure"|-f state=failure\b/);

  const success = runCancelledStatusScript(run, { currentState: 'success' });
  assert.equal(success.rc, 0, success.stdout);
  assert.equal(
    success.posted,
    false,
    'cancellation must not overwrite an established success',
  );

  const failure = runCancelledStatusScript(run, { currentState: 'failure' });
  assert.equal(failure.rc, 0, failure.stdout);
  assert.equal(failure.posted, false);

  const errorState = runCancelledStatusScript(run, { currentState: 'error' });
  assert.equal(errorState.rc, 0, errorState.stdout);
  assert.equal(errorState.posted, false);

  const unresolved = runCancelledStatusScript(run, { currentState: '' });
  assert.notEqual(unresolved.rc, 0, unresolved.stdout);
  assert.equal(unresolved.posted, false);

  const getFail = runCancelledStatusScript(run, { getFail: true });
  assert.notEqual(getFail.rc, 0, getFail.stdout);
  assert.equal(getFail.posted, false);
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

test('rejects #1522 fixtures that fool YAML-as-text locators or the wrong regex engine', () => {
  const decoyAuthorize = loadFixtureYaml('pd1-decoy-comment.yml');
  const authorizeComment = decoyAuthorize.indexOf(
    'Authorize deployed source before secret use',
  );
  const requireComment = decoyAuthorize.indexOf(
    'Require protection-bypass secret',
  );
  assert.ok(authorizeComment > 0);
  assert.ok(requireComment > authorizeComment);
  assert.throws(
    () => assertAuthorizeBeforeSecret(load(decoyAuthorize)),
    /require-secret must follow authorize/,
  );

  assert.throws(
    () => assertAuthorizeBeforeSecret(load(loadFixtureYaml('pd1-hard-disable.yml'))),
    /must have no if/,
  );

  assert.throws(
    () =>
      assertAuthorizeBeforeSecret(
        load(loadFixtureYaml('pd1-hard-disable-secret.yml')),
      ),
    /must have no if/,
  );

  const { canonicalSuccess } = previewSmokeGroupingFixtures();

  const disabledJob = previewSmokeJob(load(loadFixtureYaml('pd0-job-disabled.yml')));
  assert.equal(
    evaluatePreviewSmokeIfExpr(disabledJob.if, canonicalSuccess),
    false,
    'pd0-job-disabled: canonical Preview success must skip preview-smoke',
  );
  assert.notEqual(
    String(disabledJob.if).replace(/\s+/g, ' ').trim(),
    PREVIEW_SMOKE_IF_EXPR,
  );

  const shortcircuitJob = previewSmokeJob(
    load(loadFixtureYaml('pd0-job-shortcircuit.yml')),
  );
  assert.equal(
    evaluatePreviewSmokeIfExpr(shortcircuitJob.if, canonicalSuccess),
    false,
    'pd0-job-shortcircuit: canonical Preview success must skip preview-smoke',
  );
  assert.notEqual(
    String(shortcircuitJob.if).replace(/\s+/g, ' ').trim(),
    PREVIEW_SMOKE_IF_EXPR,
  );

  assert.throws(
    () =>
      assertSecretCheckoutDefaultBranch(
        load(loadFixtureYaml('pd2-hard-disable-checkout.yml')),
      ),
    /must have no if/,
  );

  const decoyReadiness = loadFixtureYaml('pd5-decoy-comment.yml');
  const readinessComment = decoyReadiness.indexOf('Wait for preview to answer');
  const smokeComment = decoyReadiness.indexOf('Preview-deploy Playwright smoke');
  assert.ok(readinessComment > 0);
  assert.ok(smokeComment > readinessComment);
  assert.doesNotMatch(
    decoyReadiness.slice(readinessComment, smokeComment),
    /--location(?:-trusted)?\b/,
  );
  assert.throws(
    () => assertReadinessNoFollowRedirect(load(decoyReadiness)),
    /-[A-Za-z]*L[A-Za-z]*/,
  );

  assert.throws(
    () => assertReadinessNoFollowRedirect(load(loadFixtureYaml('pd5-hard-disable.yml'))),
    /must have no if/,
  );

  const invalidHost = load(loadFixtureYaml('pd8-invalid-bash-ere.yml'));
  const pattern = hostAllowlistPattern(
    previewSmokeJob(invalidHost).steps[0].run,
  );
  const grepInvalid = bashEreMatch(
    pattern,
    'conference-os-vercel-git-fix-1522-the-aie.vercel.app',
  );
  assert.notEqual(grepInvalid.status, 0);
  assert.throws(() => assertCanonicalVercelHost(invalidHost));
});

test('rejects a #1522 fixture whose host allowlist ERE is an unanchored substring', () => {
  const fixture = loadFixtureYaml('pd8-unanchored-host-ere.yml');
  const doc = load(fixture);
  const pattern = hostAllowlistPattern(previewSmokeJob(doc).steps[0].run);
  assert.equal(pattern, 'conference-os-vercel');
  assert.match(
    fixture,
    /\^conference-os-vercel-\[a-z0-9-\]\+-the-aie\\\.vercel\\\.app\$/,
  );
  const attacker = bashEreMatch(
    pattern,
    'conference-os-vercel.attacker.example',
  );
  assert.equal(attacker.status, 0, attacker.stderr);
  assert.throws(
    () => assertCanonicalVercelHost(doc),
    /host allowlist ERE must be anchored/,
  );
});

test('rejects a #1528 fixture whose host allowlist ERE has a second anchored alternative', () => {
  const fixture = loadFixtureYaml('pd8-alternation-host-ere.yml');
  const doc = load(fixture);
  const pattern = hostAllowlistPattern(previewSmokeJob(doc).steps[0].run);
  assert.ok(
    pattern.startsWith('^') && pattern.endsWith('$'),
    `pd8-alternation-host-ere pattern must stay string-anchored; got ${JSON.stringify(pattern)}`,
  );
  for (const host of CANONICAL_VERCEL_HOSTS_ACCEPTED) {
    const allowed = bashEreMatch(pattern, host);
    assert.equal(
      allowed.status,
      0,
      `canonical host ${host} must match the widened ERE; stderr=${allowed.stderr}`,
    );
  }
  for (const host of CANONICAL_VERCEL_HOSTS_REJECTED) {
    const denied = bashEreMatch(pattern, host);
    assert.notEqual(
      denied.status,
      0,
      `host ${host} must still miss the sample reject list after widening`,
    );
  }
  const extra = bashEreMatch(pattern, 'conference-os-vercel.evil.example');
  assert.equal(
    extra.status,
    0,
    `widened ERE must admit the extra host; stderr=${extra.stderr}`,
  );
  assert.throws(
    () => assertCanonicalVercelHost(doc),
    /host allowlist ERE must not contain any alternation (a bare or bracketed |)/,
  );
});

test('hostPatternHasAlternation rejects a POSIX bracket-escape top-level | bypass', () => {
  const bypass =
    String.raw`^conference-os-vercel-[a-z0-9-]+-the-aie\.vercel\.app[x\]{0}$|^conference-os-vercel\.evil\.example$`;
  assert.equal(
    hostPatternHasAlternation(bypass),
    true,
    'backslash inside [...] is not an ERE escape; first ] ends the class so | is top-level',
  );
  assert.equal(
    hostPatternHasAlternation('(a|b)'),
    true,
    'any | (even grouped) is a widening vector for a host allowlist and is rejected',
  );
  assert.equal(
    hostPatternHasAlternation('[]]|x'),
    true,
    'POSIX leading ] is literal; the next ] ends the class',
  );
  assert.equal(
    hostPatternHasAlternation('[^]]|x'),
    true,
    'POSIX ^] is a negated literal ]; the next ] ends the class',
  );
  for (const host of CANONICAL_VERCEL_HOSTS_ACCEPTED) {
    const allowed = bashEreMatch(bypass, host);
    assert.equal(
      allowed.status,
      0,
      `bypass still matches canonical host ${host}; stderr=${allowed.stderr}`,
    );
  }
  const extra = bashEreMatch(bypass, 'conference-os-vercel.evil.example');
  assert.equal(
    extra.status,
    0,
    `bypass must admit the extra host; stderr=${extra.stderr}`,
  );
});
