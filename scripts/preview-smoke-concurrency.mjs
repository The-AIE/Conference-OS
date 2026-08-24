/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure composition of the preview-smoke job concurrency group.
 *
 * Mirrors the GitHub Actions expression on jobs.preview-smoke.concurrency
 * in `.github/workflows/preview-deploy-smoke.yml`. Tests that import this
 * helper verify the key's composition and (via YAML assertions) the
 * workflow's structure. They do not exercise GitHub Actions' actual
 * cancellation behaviour.
 *
 * The last-fallback `run_id` on both interpolations is intentional:
 * when sha or both environment discriminators are missing, the run
 * is isolated instead of sharing `preview-smoke-<sha>-` with every
 * project. That disables supersession for those payloads (different
 * run ids → different groups), which avoids unsafe cross-project
 * cancellation. The cost is concurrent duplicate smokes and a
 * possible final-status ordering race on the shared commit status.
 * Do not "fix" that by dropping the run_id fallback.
 */

/**
 * The workflow's concurrency.group expression, including GitHub's
 * `${{ }}` wrappers. Used to assert YAML structure matches this helper.
 */
export const PREVIEW_SMOKE_CONCURRENCY_GROUP_EXPR =
  'preview-smoke-${{ github.event.deployment.sha || github.run_id }}-${{ github.event.deployment_status.environment || github.event.deployment.environment || github.run_id }}';

/**
 * GitHub Actions `||`: first truthy operand. Empty string, null,
 * undefined, false, and 0 are falsy — matching how a missing
 * `deployment_status.environment` evaluates to `''` rather than
 * remaining unset.
 *
 * @param {...unknown} values
 * @returns {string}
 */
export function githubExprOr(...values) {
  for (const value of values) {
    if (value !== null && value !== undefined && value !== '' && value !== false && value !== 0) {
      return String(value);
    }
  }
  return '';
}

/**
 * @typedef {object} PreviewSmokeConcurrencyEvent
 * @property {string | null | undefined} [sha] github.event.deployment.sha
 * @property {string | null | undefined} [statusEnvironment] github.event.deployment_status.environment
 * @property {string | null | undefined} [deploymentEnvironment] github.event.deployment.environment
 * @property {string | number | null | undefined} [runId] github.run_id
 * @property {string | null | undefined} [state] github.event.deployment_status.state
 */

/**
 * Concurrency group string the workflow would evaluate for a simulated
 * `deployment_status` payload.
 *
 * @param {PreviewSmokeConcurrencyEvent} event
 * @returns {string}
 */
export function previewSmokeConcurrencyGroup(event) {
  const shaPart = githubExprOr(event.sha, event.runId);
  const envPart = githubExprOr(
    event.statusEnvironment,
    event.deploymentEnvironment,
    event.runId,
  );
  return `preview-smoke-${shaPart}-${envPart}`;
}

/**
 * Job-scope concurrency is acquired only when the job runs. The
 * preview-smoke `if` requires `deployment_status.state == success`, so
 * pending / in_progress / queued / failure / error events skip the job
 * and do not enter the group even when they would compute the same
 * group string.
 *
 * @param {PreviewSmokeConcurrencyEvent} event
 * @returns {boolean}
 */
export function previewSmokeJobRuns(event) {
  return event.state === 'success';
}

/**
 * Two events contend (same cancel-in-progress group) only when both
 * would run the job and they evaluate to the same group string.
 *
 * GitHub documents that concurrency groups are case-insensitive,
 * with an ASCII example; it specifies neither Unicode folding,
 * normalization, nor locale rules. This helper uses JavaScript
 * `toLowerCase()` (locale-insensitive Unicode Default Case
 * Conversion), which is not an exact model of GitHub's comparator.
 * For this domain the cased characters are all ASCII and the EN
 * DASH is uncased, so the comparison is sound here. Composed group
 * strings keep their original case; only contention is folded.
 *
 * @param {PreviewSmokeConcurrencyEvent} a
 * @param {PreviewSmokeConcurrencyEvent} b
 * @returns {boolean}
 */
export function previewSmokeJobsContend(a, b) {
  return (
    previewSmokeJobRuns(a) &&
    previewSmokeJobRuns(b) &&
    previewSmokeConcurrencyGroup(a).toLowerCase() ===
      previewSmokeConcurrencyGroup(b).toLowerCase()
  );
}

/**
 * Commit-status context the preview-smoke publishers write.
 * The cancelled-status jq filter and the three `-f context=` POSTs
 * must keep this spelling.
 */
export const PREVIEW_SMOKE_STATUS_CONTEXT = 'preview-smoke';

/**
 * GitHub commit-status states. A cancellation publisher may replace
 * only `pending`. `success` and `failure` are smoke verdicts; `error`
 * is the "no verdict established" terminal this publisher itself
 * writes. Overwriting any of those three is a false gate signal.
 */
export const PREVIEW_SMOKE_CANCEL_REPLACEABLE_STATES = Object.freeze(['pending']);
export const PREVIEW_SMOKE_CANCEL_TERMINAL_STATES = Object.freeze([
  'success',
  'failure',
  'error',
]);

/**
 * Newest-first GitHub statuses list → state for one context.
 * GitHub's list-commit-statuses endpoint returns newest first.
 * A non-array payload, a matching row with a non-string/empty
 * state, or no matching row is unresolved (`null`) — the writer
 * must refuse rather than guess.
 *
 * @param {unknown} statuses
 * @param {string} [context]
 * @returns {string | null}
 */
export function latestCommitStatusState(
  statuses,
  context = PREVIEW_SMOKE_STATUS_CONTEXT,
) {
  if (!Array.isArray(statuses)) return null;
  for (const entry of statuses) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.context !== context) continue;
    if (typeof entry.state === 'string' && entry.state !== '') {
      return entry.state;
    }
    return null;
  }
  return null;
}

/**
 * Whether the cancellation publisher may POST `error`.
 *
 * - `write-error` — current stamp is `pending`; this run may terminalize it.
 * - `leave` — a terminal verdict is already stamped; do not overwrite.
 * - `refuse` — current state cannot be resolved; do not write.
 *
 * @param {unknown} currentState
 * @returns {'write-error' | 'leave' | 'refuse'}
 */
export function previewSmokeCancelDecision(currentState) {
  if (currentState === 'pending') return 'write-error';
  if (
    currentState === 'success' ||
    currentState === 'failure' ||
    currentState === 'error'
  ) {
    return 'leave';
  }
  return 'refuse';
}
