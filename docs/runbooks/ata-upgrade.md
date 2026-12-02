# Pinned-install upgrade runbook

This runbook covers the repository's legacy `ata` install key because upgrade scripts still expose it. It does not identify a customer, production domain, hosting account, database endpoint, or record type. Use it only for an install in `config/install-database-map.json`; hosted-service access and Production promotion remain operator actions.

- The seed and purge scripts use shared production-host checks. Those
  checks refuse a production fingerprint unless `SEED_FORCE` is exactly
  `"1"`. That override is a deliberate, owner-only authorization for a
  destructive production run, never a routine default; scripts using this
  contract proceed without reading a disposable-database stamp. For scripts
  that consult the stamp, a matching stamp can authorize only a non-production
  target refused by the strict guard. It cannot unlock a known production host.

## 1. Preconditions

- The target commit is reviewed and passes the repository gates.
- The install map contains the intended install and controlled apply branch.
- A separate nonproduction database is available for rehearsal.
- Provider credentials are supplied at runtime and are not written to files or command history.
- The operator has read [`tenant-upgrade-pipeline.md`](./tenant-upgrade-pipeline.md) and [`pinned-install-promotion.md`](./pinned-install-promotion.md).

The repository consistency guard expects this ignored-build fixture. It builds Production deployments and rehearsal branches under `ata/*` while skipping other previews.

<!-- ata-preview-rule:conference-os-ata -->
```sh
if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]; then exit 1; else exit 0; fi
```

Verify the checked-in copies with `node scripts/ata-preview-rule.mjs`.

## 2. Rehearse the exact commit

Start with a dry run:

```bash
node scripts/rehearse-install-upgrade.mjs ata <target-sha> --dry-run
```

When an operator has supplied the required provider access, create a named rehearsal:

```bash
node scripts/rehearse-install-upgrade.mjs ata <target-sha> --name <name>
```

The command uses an `ata/*` branch, resolves the Preview deployment's database, and checks that the rehearsal is isolated from every protected production fingerprint. Stop if database identity cannot be proven.

During the rehearsal:

1. Confirm migration history is consistent with `prisma/migrations/`.
2. Run the additive drift check and `prisma migrate deploy` on the rehearsal database only.
3. Exercise sign-in, the changed workflow, and affected integrations in a non-contacting test mode.
4. Record the exact commit and pass/fail evidence without endpoints, record contents, or credentials.

Delete or retire temporary provider resources through the provider's normal operator process after evidence is captured.

## 3. Rehearsal cleanup and CLI fallback

Use [tenant upgrade pipeline §1](./tenant-upgrade-pipeline.md#1-resolve-a-deployments-database_url) for Preview credential resolution. The worktree must be attached to the same branch used to resolve the branch-specific Preview database:

```bash
set -eu
git worktree add <worktree-path> <git-branch>
cd <worktree-path>
test "$(git rev-parse HEAD)" = "$(git rev-parse <target-sha>)"
expected_host="$(node scripts/resolve-deployment-database-url.mjs --project <vercel-project> --branch <git-branch> --target preview --host-only)"
test -n "$expected_host"
vercel link --yes --project <vercel-project> --scope <team-scope>
deployment_url="$(vercel deploy --yes --scope <team-scope>)"
actual_host="$(node scripts/resolve-deployment-database-url.mjs "$deployment_url" --host-only)"
test -n "$actual_host"
test "$actual_host" = "$expected_host"
```

The branch-attached worktree gives Preview resolution and deployment the same branch context, while the SHA check binds the fallback to the reviewed commit. Run this from a control checkout where `<git-branch>` is not already checked out in another worktree. `vercel link` binds the intended project and team. Deploy must never receive `-p`, `--public`, or `--project`; project selection belongs only on the preceding link command. This invariant does not depend on an unpinned CLI's version-specific aliases.

This is the delayed-webhook workaround; never change build rules or promote that Preview. Accept evidence only when the deployment's actual database host matches the host resolved in that branch-attached worktree. The procedure neither requests nor prints Production credentials. An unrecognized Preview host is printed. Afterward, record sanitized evidence and delete the deployment, database branch, and worktree.

## 4. Promote

Preview the promotion first:

```bash
node scripts/promote-install.mjs --site ata --target <tag-or-sha> --dry-run
```

Promotion must use the same commit that passed rehearsal. Follow [`pinned-install-promotion.md`](./pinned-install-promotion.md), including its freeze, migration, health, rollback, and evidence requirements.

Before promotion, use an operator-reviewed, install-specific bootstrap for the
Organization singleton. Supply tenant values from the private operator
inventory; do not run demo seed commands. Set `IMAGE_REMOTE_HOSTS` to every
approved legacy image origin still referenced by the install. This runbook
intentionally embeds neither organization identifiers nor image hostnames.

Do not promote when:

- the target differs from the rehearsed commit;
- the rehearsal resolved to an unknown or protected database;
- required migrations are destructive or missing;
- authentication or the changed user flow was not exercised; or
- the rollback target is unknown.

## 5. Roll back

Promote the previous known-good application commit. Database migrations are additive and are not rolled back automatically. A schema correction requires a new forward migration rehearsed through the same process.

## 6. Compatibility notes

- Save-the-date follows status, not a special slug (#288); announcements require `COMING_SOON` or `PUBLISHED`.
- Removed tenant social-kit assets and stored URLs are not migrated (#290); host and update them downstream.
