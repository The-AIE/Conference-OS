# Automated merge cadence

`scripts/merge-on-green.mjs` requires an authenticated independent-review PASS
for the exact current pull-request head, for every risk class. CodeRabbit
approval remains subject to the existing review rules and is never sufficient
alone. Required checks, risk capabilities, author and linked-issue eligibility,
base freshness, and existing review rejections still apply. Drafts do not merge.

The captain evaluates review evidence with `scripts/pr-review-evidence.mjs`
and `.github/review-evidence-trust.json`. Its additional merge-only evaluation
accepts only the configured `aie-independent-review[bot]` comment provider and
no carried-forward heads. A PASS from an older head, including one with proven
identical content, does not satisfy this requirement. Labels and commit
statuses cannot substitute for the comment.

The selected authenticated exact-head comment must contain the existing
`review-evidence:v1` block with a full `head-sha` and `result: pass`, plus at least
one standalone `VERDICT: PASS` line. Multiple reviewer verdict lines are
supported, but every verdict line must say PASS. Missing, empty, FAIL,
REQUEST_CHANGES, or conflicting verdicts block. The trusted evaluator chooses
the latest valid evidence comment for that provider and head; its existing
rejection and implementer-separation rules remain in effect.

## How verdicts are published

GitHub issue-comment payloads authenticate this provider through all three
configured fields: actor `aie-independent-review[bot]`,
`performed_via_github_app.id` 5189740, and app slug `aie-independent-review`.
The evaluator also requires the reviewer to be distinct from the implementer
and to have the capability for the risk class. Typing the bot's name into a
comment does not authenticate it.

An existing [app-authenticated comment on PR #634](https://github.com/The-AIE/Conference-OS/pull/634#issuecomment-7461998032)
contains Grok and Claude verdicts followed by the evidence block. The read-only
comment API confirms the actor and app metadata. This demonstrates that an
external publisher posts through the app; the repository does not contain
that publisher's credential acquisition or lane integration.

An authorized publisher must pin the SHA reviewed, obtain the review verdict,
recheck that the PR still has that head, and post the verdict and matching
`review-evidence:v1` block through the app installation identity. A non-PASS
verdict must use `result: fail`; it must not be omitted or replaced with a PASS.
The publisher should verify the returned GitHub actor and app metadata.

The checked-in `grok-routine-review.yml` workflow runs advisory reviews using
the workflow identity. Its optional `GROK_REVIEW_TOKEN` path in
`scripts/grok-review.mjs` checks an actor via `/user` and posts a marker-only
PASS. That path does not establish app authentication, publish non-PASS
evidence, or pin the head before review. It is not proof that release lanes
can publish exact-head verdicts through the app.

Issue #645 criterion 7 therefore needs owner/coordinator confirmation of the
external app publisher and its lane integration. The recommendation is an
owner-managed posting service or short-lived installation credential scoped
to this repository and PR comment writes, kept outside coder lanes. No app
credential, permission, repository setting, or trust-policy change is included
in this repository fix.
