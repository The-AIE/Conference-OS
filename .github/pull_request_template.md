## Issue

<!-- Use Closes #N only if this PR fully resolves the genuine owner-opened issue; otherwise use Refs #N. A private ticket alias is not sufficient. Before claiming work, verify the issue with node scripts/merge-intake-preflight.mjs --issue N; before requesting review, verify the actual PR with --pr N. If no qualifying issue exists, ask for one before spending CI/review capacity. This is an intake check, not merge approval. -->

Refs #

## Change

- Describe the delivered outcome.

## Risk and overlap

- Tier: A / B / C
- Implementer platform (metadata only; not authenticated identity):
- Reviewer platform (metadata only; not authenticated identity):
- Active-work claim: <exact-claim-slug>
- Isolation: dedicated worktree / isolated hosted checkout (choose one)
- Overlapping open PRs or hot files: none / explain
- Schema or production-data impact: none / explain
  - If schema or `prisma/migrations/**`: complete
    [migration safety checklist](../docs/release-architecture/migration-safety-checklist.md)
    (#460) and paste the PR snippet from that doc

## Exact-head verification

- Head SHA:
- [ ] `npx prisma generate`
- [ ] `npm run typecheck:ci`
- [ ] `npm run build`
- [ ] Focused tests added/run where warranted
- [ ] DCO, quality, and build-e2e checks are green
- [ ] Canonical `conference-os-vercel` preview is READY and exercised
- [ ] Exact-head review passed: a maintainer, or an automated reviewer the maintainers have configured, approved the final head
- [ ] Machine `review-evidence` status is green through a configured trusted comment or explicit owner attestation
- `review-evidence` status and authenticated evidence URL:
- Gate provider/reviewer identity (metadata only):
- [ ] Separate correctness/adversarial review completed by a different reviewer; Tier C domain review also completed when required
- Correctness/adversarial reviewer identity (metadata only) and result URL:

## After merge

- [ ] Verify the exact merge commit is READY as the `main` integration Preview
- [ ] Confirm PR closure will release the open-PR-body claim
- [ ] Delete the merged task branch/worktree; preserve `wip/*` snapshots

## After release promotion

- [ ] If this change is promoted, verify the exact `release` SHA is READY in Production
- [ ] For a schema release, verify the guarded Production migration log and zero drift
