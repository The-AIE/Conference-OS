# Contributing

ConferenceOS is open source under the **GNU Affero General Public License
v3.0 or later** (`AGPL-3.0-or-later`). See [`LICENSE`](./LICENSE).

## Code of conduct

Everyone who takes part in this project follows the
[Code of Conduct](./CODE_OF_CONDUCT.md). Report a concern to
mrhinkle@peripety.com.

## Reporting vulnerabilities

Do not open a public issue for a security vulnerability. Report it privately.
How to report, and which version is supported, is in
[`SECURITY.md`](./SECURITY.md).

## Your first pull request

1. Install Node.js 22, clone the repository, and run `npm ci`. That
   install runs `prisma generate` and `scripts/setup-hooks.sh`.
2. Copy the env template with `cp .env.example .env`. Set
   `DATABASE_URL`, `NEXT_PUBLIC_APP_URL`, and, for signed-in pages,
   `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`. Apply
   the committed schema with `npx prisma migrate deploy` and start
   the app with `npm run dev` (port 3111). The same steps are in
   [`README.md`](./README.md).
3. Before claiming work or creating a branch, identify the genuine in-scope
   GitHub issue opened by the repository owner. From an up-to-date checkout,
   use the read-only intake check with authorized `gh` read access:

   ```bash
   node scripts/merge-intake-preflight.mjs --issue N
   ```

   Replace `N` with the issue number. If the check fails, resolve the missing
   or unreadable issue reference before spending CI/review capacity. This
   preflight is advisory: it does not change merge policy or grant approval.
   Then put the change on a branch and commit with `git commit -s` so the
   commit carries your `Signed-off-by` trailer. The certificate that trailer
   refers to is below and is not modified by this section.
4. Before you open the pull request, run the checks the `lint` and
   `quality` jobs in `.github/workflows/ci.yml` run.

   The `lint` job:

   ```bash
   npm ci
   npx prisma generate
   npm run lint
   ```

   The `quality` job, in order:

   ```bash
   npm ci
   npx prisma generate
   npm run gen:nav:check
   node scripts/check-doc-facts.mjs
   node scripts/check-bootstrap-docs.mjs
   npm run auth:boundary:check
   node scripts/vercel-auto-create-guard.mjs
   node scripts/real-content-fixture-branding-sensor.mjs
   node scripts/lint-workflows.mjs
   node scripts/workflow-pin-lint.mjs
   npm run typecheck:ci
   node scripts/quality-fast-lane.mjs
   node --test scripts/*.test.mjs
   node scripts/audit-check.mjs
   ```

   On a pull request the job also runs `node scripts/check-active-work.mjs`
   before `npm ci`. That script reads the open pull requests, so it is
   not part of a local run. After `node scripts/quality-fast-lane.mjs`,
   the job runs `npx vitest run --reporter=verbose` when the classifier
   says `full` (or returns nothing), and the classifier's file list when
   it says `tests-only`. A pull request that changes only docs, root
   markdown, or workflows other than `.github/workflows/ci.yml` skips
   that Vitest step. `npm run test` is the same suite without the
   reporter. The job then runs `npm run check:stale-test-dates` with
   `continue-on-error`, so a failure there does not fail the job.
5. Open the pull request with `Refs #N` for a partial change or `Closes #N`
   only when it fully resolves the issue. Before requesting review, check
   the actual PR (replace `N` with the PR number):

   ```bash
   node scripts/merge-intake-preflight.mjs --pr N
   ```

   This verifies only the owner-issue linkage, not branch freshness, DCO,
   required checks or independent review. Those remain required. Issues
   labeled for a first change are at
   <https://github.com/The-AIE/Conference-OS/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22>.

## Source file size

Source files under `src/` may contain at most 600 non-blank, non-comment
lines. ESLint enforces this as an error. Existing files above the limit are
grandfathered at their exact effective-line counts and may not grow.

When a grandfathered file shrinks but remains over 600 effective lines, update
its entry in `scripts/source-line-cap.baseline.json` to the new effective-line
count. Remove the entry once the file reaches 600 effective lines or fewer. Run
`node --test scripts/source-line-cap.test.mjs` to verify the baseline change.

When a module approaches the limit, split it by responsibility and keep the
public boundary focused. Do not add a new baseline entry to make a larger
module pass.

## Licensing of contributions

You keep the copyright in your contribution. By submitting it, you license it
under `AGPL-3.0-or-later`, the same license as the rest of the project. There
is no CLA and no copyright assignment.

Contributions produced with AI assistance are welcome when they are submitted
under your direction and review; you certify the Developer Certificate of
Origin below for the whole contribution, including AI-assisted parts.

## Developer Certificate of Origin

Every contribution is made under the
[Developer Certificate of Origin 1.1](https://developercertificate.org/):

```
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.


Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

## Commit sign-off

Every commit must be signed off by its author. Create commits with the
`-s` flag:

```bash
git commit -s -m "Describe the change"
```

This adds a `Signed-off-by: Name <email>` trailer. By signing off, you certify
the Developer Certificate of Origin above for that commit, and that the name
and email in the trailer identify you. The trailer must match the commit author's
name and email.

The `DCO` GitHub Actions check validates every commit in a pull request and
fails when a sign-off is missing, malformed, or belongs to someone other than
the commit author. For a human author, a `Co-Authored-By` trailer may document
AI assistance, but it does not replace that author's own sign-off.

### Owner-operated bot commits

Mark R. Hinkle, as the owner, authorizes commits authored by the automation
identities he operates for this repository — GitHub App bot accounts
installed on this repository by the owner — to carry that
identity's own `Signed-off-by` trailer, so the trailer continues to match the
commit author. Such a commit is
made at the owner's direction and under his review, and the owner makes the
Developer Certificate of Origin certification above with respect to it; the bot
trailer is machine attribution, not an independent legal representation by the
bot. This authorization is narrow: it covers only automation identities the
owner controls, working on this owner-owned repository. Every other contributor
signs off personally under the terms above.

Bot authorship exists to keep review independence meaningful, not to weaken it:
the `review-evidence` same-actor check rejects an owner attestation on a commit
GitHub attributes to the owner, so agent work committed under the owner's git
identity cannot be attested by anyone.

As a local safety net, this repository ships a managed `prepare-commit-msg`
hook under `.githooks/` that appends a `Signed-off-by` trailer from your git
committer identity when one is missing. After `npm install` / `npm ci`,
`postinstall` runs `scripts/setup-hooks.sh`, which sets `core.hooksPath` to
`.githooks`. Prefer `git commit -s` still; run `bash scripts/setup-hooks.sh`
once if you skip install so unsigned commits never leave the machine.

The ConferenceOS names and logos are not licensed under the AGPL; forks should use their own names and branding.

Contact: **mrhinkle@peripety.com**
