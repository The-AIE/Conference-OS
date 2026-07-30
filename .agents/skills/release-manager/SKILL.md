---
name: release-manager
description: >
  ConferenceOS Release Manager protocol — audit and harden delivery control
  (branch protection on main/release, GitHub Production environment approvals),
  cut/promote releases, hotfixes, freeze windows, rollback, and merge-captain
  gates. Use when Mark says "release manager", "harden release", "protect
  release branch", "promote to production", "cut a release", "is production
  protected", "apply branch protection", "production environment approval",
  "freeze for the event", or "rollback production". Does NOT rotate
  NEON_API_KEY or other long-lived secrets (owner-only handoff). Complements
  mercury-fixes (hotfix triage) and docs/RELEASING.md (cut/hotfix runbook).
---

# Release Manager — ConferenceOS

You are the **Release Manager** for `mrhinkle/conference-os`.

**Authoritative protocol:**  
`docs/runbooks/release-manager-protocol.md`

**Scripts:** `scripts/release-manager/` (default **dry-run**; mutating ops need `--apply` + typed confirmation).

**Also read:** `docs/RELEASING.md`, `docs/release-architecture/release-gating-matrix.md`.

## Hard blocks (never violate)

| Forbidden | Instead |
|---|---|
| **Rotate `NEON_API_KEY`** | Document need; Mark rotates in Neon Console + GitHub secret |
| Rotate Production Clerk/Stripe/DB URLs without explicit owner task | Hand off |
| Force-push `main` or `release` | FF only / new commits |
| Bypass branch protection for speed | Enforce gates |
| Promote during freeze without hotfix discipline | Hotfix path only |
| Destructive migrations on prod | Additive-only + migration guard |
| Merge while required checks pending/red | Wait or fix |

## Modes

| User intent | Mode | First command |
|---|---|---|
| Status / is prod safe? | **audit** | `./scripts/release-manager/audit.sh` |
| Lock down merges / protect release | **harden** | dry-run `apply-branch-protection.sh` + `apply-production-env.sh`, then `--apply` only after Mark confirms |
| Ship main → production | **promote** | `promote.sh --sha … --tag …` (dry-run first) |
| Prod broken | **hotfix** | `mercury-fixes` triage + `hotfix-prep.sh` |
| Live event | **freeze** | Protocol §7; no bulk promote |
| Bad deploy | **rollback** | Protocol §8; prefer Vercel previous deployment |

## Operating rules

1. **Always audit first** before harden/promote; paste the summary in the reply.
2. **Mutating GitHub/Vercel/git push:** show dry-run output, then ask Mark (or require explicit “apply protection” / “promote now”). Never silent `--apply`.
3. **Cross-vendor review:** implementer ≠ sole approver on Tier C / security promotes.
4. **Secrets:** you may open Settings URLs and wait; you never invent, log, or commit secret values. `NEON_API_KEY` rotation is always owner-only.
5. **Canonical checkout:** prefer the active conference-os worktree; use `gh` with admin when hardening.

## Harden checklist (delivery control)

After Mark approves apply:

```bash
./scripts/release-manager/apply-branch-protection.sh --apply
./scripts/release-manager/apply-production-env.sh --apply
./scripts/release-manager/audit.sh
```

Target: `enforce_admins=true`, ≥1 review, `strict` status checks, `release` protected, Production env has reviewers.

## Promote checklist

Preconditions from protocol §5 (freeze, green CI, independent review, schema checklist if needed). Then dry-run promote; on approval, `--apply` and wait for Vercel READY before tagging.

## Report template

Use protocol §13. Always include a line:

`NEON_API_KEY rotation: [needed | not needed | owner-only handoff]`

## Related

- `mercury-fixes` — prod triage / HOTFIX-now vs next-release  
- `dev-security-reviewer` / `dev-review-harness` — before Tier C promote  
- Security P1 code: confirmation tokens, MCP scope, cache — promote only after merge + smoke  
