# Release Manager scripts

Executable companion to [`docs/runbooks/release-manager-protocol.md`](../../docs/runbooks/release-manager-protocol.md).

| Script | Mode | Mutates? |
|---|---|---|
| `audit.sh` | audit | No |
| `apply-branch-protection.sh` | harden | Only with `--apply` |
| `apply-production-env.sh` | harden | Only with `--apply` |
| `promote.sh` | promote | Only with `--apply` |
| `hotfix-prep.sh` | hotfix | Creates local branch |
| `forward-port.sh` | hotfix | Only with `--apply` |

## Hard block

**Never rotate `NEON_API_KEY` from these scripts.** That stays owner-only.

## Prerequisites

- `gh` authenticated with **admin** on `mrhinkle/conference-os` for harden/promote
- `jq`, `git`
- Clean understanding of freeze window before promote

## Quick start

```bash
./scripts/release-manager/audit.sh
./scripts/release-manager/apply-branch-protection.sh          # dry-run
./scripts/release-manager/apply-branch-protection.sh --apply  # write
./scripts/release-manager/apply-production-env.sh --apply
./scripts/release-manager/audit.sh                            # verify
```
