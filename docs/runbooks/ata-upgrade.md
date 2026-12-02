# Pinned-install upgrade runbook

This runbook covers the repository's legacy `ata` install key because the
upgrade scripts still expose that key. It does not identify a customer,
production domain, hosting account, database endpoint, or the kind of records
stored by any deployment.

Use this only for an install present in `config/install-database-map.json`.
Hosted-service access and production promotion remain operator actions.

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
- Provider credentials are supplied at runtime and are not written to files or
  command history.
- The operator has read
  [`tenant-upgrade-pipeline.md`](./tenant-upgrade-pipeline.md) and
  [`pinned-install-promotion.md`](./pinned-install-promotion.md).

The repository consistency guard expects this ignored-build fixture. It builds
production deployments and rehearsal branches under `ata/*`, while skipping
other previews.

<!-- ata-preview-rule:conference-os-ata -->
```sh
if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]; then exit 1; else exit 0; fi
```

Verify the checked-in copies agree:

```bash
node scripts/ata-preview-rule.mjs
```

## 2. Rehearse the exact commit

Start with a dry run:

```bash
node scripts/rehearse-install-upgrade.mjs ata <target-sha> --dry-run
```

Then create a named rehearsal when an operator has supplied the required
provider access:

```bash
node scripts/rehearse-install-upgrade.mjs ata <target-sha> --name <name>
```

The command uses an `ata/*` branch, resolves the preview deployment's database,
and checks that the rehearsal is isolated from every protected production
fingerprint. Stop if database identity cannot be proven.

During the rehearsal:

1. Confirm migration history is consistent with `prisma/migrations/`.
2. Run the additive drift check and `prisma migrate deploy` on the rehearsal
   database only.
3. Exercise sign-in, the changed workflow, and any affected integration in a
   non-contacting test mode.
4. Record the exact commit and pass/fail evidence without recording endpoints,
   record contents, or credentials.

Delete or retire temporary provider resources through the provider's normal
operator process after evidence is captured.

## 3. Rehearsal cleanup and CLI fallback

Use [tenant upgrade pipeline §1](./tenant-upgrade-pipeline.md#1-resolve-a-deployments-database_url)
for credential resolution. It handles sensitive Production pull, sensitive
Preview pull, and CLI deploy with no branch env override:

```bash
set -eu
node scripts/resolve-deployment-database-url.mjs --project <vercel-project> --target production --allow-protected --host-only
expected_host="$(node scripts/resolve-deployment-database-url.mjs --project <vercel-project> --branch <git-branch> --target preview --host-only)"
test -n "$expected_host"
git worktree add --detach <worktree-path> <target-sha>
cd <worktree-path>
vercel link --yes --project <vercel-project> --scope <team-scope>
deployment_url="$(vercel deploy --yes --scope <team-scope>)"
actual_host="$(node scripts/resolve-deployment-database-url.mjs "$deployment_url" --host-only)"
test -n "$actual_host"
test "$actual_host" = "$expected_host"
```

The detached worktree binds the fallback to the reviewed commit, and `vercel
link` binds it to the intended project and team. `vercel deploy` does not accept
`--project`; run it from that linked directory with the intended scope. On
deploy `-p` means `--public`, not project selection, so never use it to choose
the project.
This is the delayed-webhook workaround; never change build rules or promote that Preview.
Accept evidence only when the deployment's actual database host matches the
host resolved before deployment. A protected Production fingerprint withholds
the URL and exits 2 unless `--allow-protected` is set; an unrecognized host is
printed. Afterward, record sanitized evidence and delete the deployment,
database branch, and detached worktree.

## 4. Promote

Preview the promotion first:

```bash
node scripts/promote-install.mjs --site ata --target <tag-or-sha> --dry-run
```

Promotion must use the same commit that passed rehearsal. Follow the prompts in
[`pinned-install-promotion.md`](./pinned-install-promotion.md), including its
freeze, migration, health, rollback, and evidence requirements.

Do not promote when:

- the target differs from the rehearsed commit;
- the rehearsal resolved to an unknown or protected database;
- required migrations are destructive or missing;
- authentication or the changed user flow was not exercised; or
- the rollback target is unknown.

## 5. Roll back

Application rollback means promoting the previous known-good application
commit. Database migrations are additive and are not rolled back automatically.
If a release needs a schema correction, ship a new forward migration and
rehearse it through the same process.

## 6. Compatibility notes

- Save-the-date follows status, not a special slug (#288); announcements require `COMING_SOON` or `PUBLISHED`.
- Removed tenant social-kit assets and stored URLs are not migrated (#290); host and update them downstream.
