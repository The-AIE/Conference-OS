# How work merges: the two-agent rule

Owner-approved operating policy. It replaces the 2026-12-28 version of this
file. Where another document in this repository asks for more than this file
does before a merge to `main`, this file wins.

Any two different frontier agents can take a change from issue to `main`
without waiting on anyone else. One writes. The other reviews. Today the two
are Claude and Codex, and they swap roles change by change.

## What a merge needs

This is the whole list. Nothing outside it blocks a merge to `main`.

1. **Green required checks on the exact head.** `quality`,
   `build-e2e-required` and `DCO`. A schema change also needs the Neon schema
   rehearsal jobs CI starts for it. A skipped or missing required check is not
   a pass.
2. **One passing review of the exact head from an agent that wrote none of
   it.** See "The review" below.
3. **No standing FAIL** on that head from any trusted reviewer.
4. **The pull request is ready, not a draft,** and links an issue the owner
   opened.

`merge-on-green` checks all four and merges. Schema, authorization, payments
and other Tier C changes use the same list. Their extra care is in the tests
and the Neon rehearsal, not in a second approval.

These are **not** required, and no agent may ask for them as a condition of
merging:

- the owner's approval or a personal schema decision
- a commit authored or pushed by a particular GitHub App
- a review from one particular reviewer, including the Mac mini reviewer
- a second review after one has passed
- a rerun of a check that is already green on the unchanged head

## Who wrote it

Every commit names its author in an `Agent-Vendor` trailer. The commit hook
adds it. An agent that applies another agent's patch adds that agent's trailer
too, or credits it with `Co-authored-by` or `Patch-Author`.

A Claude or Codex review counts only when that vendor appears on none of the
pull request's commits. A commit with no trailer has an unknown author, so
neither of them can pass the pull request until the commit is replaced by
one that has it. A FAIL from either still blocks while the author is unknown.
A person's own commits need a trailer for the same reason;
`Agent-Vendor: human` is fine.

Three other things leave the author unknown even when every commit is tagged:
GitHub could not return the commit list, the list does not end at the head
being checked because a push landed mid-check, or the pull request has 250 or
more commits. For the first two, run the check again; it passes once GitHub
returns a list that ends at the head being checked. For the third, split the
pull request or ask the Mac mini reviewer.

Do not rewrite a commit's `Agent-Vendor` trailer after a review. A Claude or
Codex review that carries forward from an earlier head is judged against the
commits that head had when it was reviewed. A carried PASS counts only when
the reviewer's vendor is on neither that head nor the current one. A carried
FAIL goes by the reviewed head alone, and still blocks when that head's
authors cannot be read.

The Mac mini reviewer is checked differently. It comments under its own
account, so it is independent whenever that account did not open the pull
request and is neither the author nor the committer GitHub shows for its head
commit. It does not read trailers and can still review a pull request that
has none.

The trailer goes in the last paragraph of the commit message, where the hook
puts it. One commit needs none: the merge GitHub makes when an App asks it to
update a branch. GitHub refuses that request when the merge conflicts, so the
commit adds nothing of its own. A merge made any other way needs a trailer,
including a conflict resolved in the web editor.

## The review

The reviewer reads the diff at the exact head and posts one comment through its
own GitHub App. The comment ends with a verdict and the evidence block:

```text
VERDICT: PASS

<!-- review-evidence:v1
head-sha: <the full 40-character head SHA>
result: pass
-->
```

Use `VERDICT: FAIL` and `result: fail` to block. The trusted reviewers are
listed in `.github/review-evidence-trust.json`: the Claude App, the ChatGPT
Codex Connector, and the Mac mini independent reviewer. Any one of them that
did not write the change is enough.

Rules for the reviewer:

- **Decide.** Every review ends in PASS or FAIL. A comment with neither is a
  note, and notes do not block.
- **FAIL only for a defect in this change.** Name the file, the failing case
  and how to reproduce it. A wrong result, a security or privacy hole, a broken
  migration, or a missing test for changed behavior are defects.
- **Everything else is a follow-up.** Scope the change did not claim, a wider
  refactor, a preference, or more evidence for something already proven goes in
  a new issue. It does not hold this merge.
- **Do not add process.** A reviewer cannot require a step this file does not
  list.
- **Three rounds at most.** If the third review still fails, the writer splits
  the change, or pushes a change that answers the finding and asks a
  different trusted reviewer to review the new head. That verdict stands.

Rules for the writer:

- Verify each finding against the code before acting. Fix real ones, answer
  wrong ones with what you traced.
- Answer a FAIL; do not route around it. Do not ask a second reviewer to pass
  the same code, and do not rebase or update the branch to shake a FAIL off.
  A FAIL is cleared by the reviewer who gave it or by a change that answers
  it. This is a rule for agents. What the gate itself does with an old
  verdict when the head moves is narrower and differs by reviewer type;
  `scripts/pr-review-evidence.mjs` and `scripts/pr-review-carryover.mjs` are
  the authority on that.
- A push needs a new review. Push fixes together, not one by one.
- Mark the pull request ready as soon as checks are green. A draft says the
  work is unfinished and nothing else.

## Keep it moving

Work never waits in silence. One confirmed writer per change; overlapping
schema changes go one at a time.

| Stuck on | After | Do this |
| --- | --- | --- |
| A review that has not arrived | 30 minutes | Ask another trusted reviewer that did not write the change |
| A green pull request with no independent review of its head | 2 hours | The hourly `Independent review overdue` workflow opens one issue listing them and closes it when none wait. Start the reviewer that is offline |
| A failing check | Right away | Find the cause and fix it. One rerun at most. If `main` is red too, fix `main` first |
| A change waiting on another change | Right away | Start the next unblocked issue in its own worktree |
| A question only the owner can answer | Right away | Ask it once as a single yes or no, then work on something else |
| A writer that has gone quiet | 60 minutes | Confirm it stopped, then take over its branch and say so on the issue |

## What stays with the owner

Agents prepare these completely and then ask once. They never do them alone.

- Applying a migration to production, and promoting a release
- A schema change that renames, drops or rewrites existing data
- Real customer email or text, live ticket sales, refunds, new spending
- Credentials, access and repository settings
- Anything that cannot be undone
- Changes to this file, `AGENTS.md`, `.github/review-evidence-trust.json`,
  the review and merge scripts, and every CI workflow under `.github/`. The
  owner merges those by hand, and `merge-on-green` refuses to merge a pull
  request that touches any of them (#953). They still need a passing review
  first. `scripts/pr-risk-classifier.mjs` holds the exact file list in
  `ownerMergeFiles`.

## Reporting

At each checkpoint say what merged (SHA), what is open and who has it, and what
is waiting on the owner. Separate what was verified upstream, on a preview and
live. Report a failure as a failure.
