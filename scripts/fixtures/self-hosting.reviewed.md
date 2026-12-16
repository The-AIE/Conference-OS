# Minimal self-hosting rehearsal

ConferenceOS requires Node.js 22. Production baseline is PostgreSQL 16; PostgreSQL 15+ is supported only for local development. Replace every uppercase placeholder with an installation-specific value before running a command.

## 1. Local PostgreSQL without administrator rights

This rehearsal requires PostgreSQL 16 client/server programs on `PATH`, OpenSSL, and a POSIX shell on Linux or macOS. Before creating any password or database state, run `initdb --version` and confirm that it reports PostgreSQL 16. On Debian/Ubuntu, server programs are commonly not on `PATH`; run `export PATH="/usr/lib/postgresql/16/bin:$PATH"` in that shell and then re-check with `initdb --version`. The rehearsal keeps the password-authenticated cluster in a private temporary directory, outside the checkout and version control, and binds it only to loopback port `55432`.

### Trusted client addresses and reverse proxies

Leave `VERCEL` unset when self-hosting. Set `TRUSTED_PROXY_HOPS` only to the exact number of trusted proxies that append the real socket peer, and only when the origin is reachable only through that complete trusted proxy chain. A bypass or shorter path lets a caller supply the `X-Forwarded-For` value used for rate limits and request attribution. Follow the [rate-limiting proxy rule](../runbooks/rate-limiting.md#trusted-client-ip).

For public-origin detection and custom-domain routing, `VERCEL=1` or a positive
`TRUSTED_PROXY_HOPS` also enables `X-Forwarded-Host` and `X-Forwarded-Proto`.
Every trusted proxy must preserve the edge's single public host (including any
non-default port) and `http`/`https` protocol values; the edge must overwrite
client-supplied values. Header lists and malformed values fail closed. With no
trusted proxy configured, these forwarded headers are ignored and the request
Host and protocol are used. For example, a trusted proxy terminating public
`https://www.example.org` must send these headers even when its upstream uses HTTP:
`X-Forwarded-Host: www.example.org` and `X-Forwarded-Proto: https`.

**Upgrade behavior change:** previously, custom-domain routing used
`X-Forwarded-Host` unconditionally. With the default `TRUSTED_PROXY_HOPS=0`,
nginx/Caddy/ALB installations whose public host exists only in that header can
now lose custom-domain routing. After TLS termination, the direct protocol may
also be HTTP even when Host is preserved; the derived HTTP origin cannot classify
a public HTTPS logo as CSP `self`. The application keeps ignoring untrusted
forwarding and emits the non-fatal `untrusted_forwarding_ignored` configuration
warning at most once per process when either forwarded host or protocol header
arrives. The warning contains no request values or identifiers.

For an origin isolated behind exactly one trusted proxy, set
`TRUSTED_PROXY_HOPS=1`; for exactly two, set `TRUSTED_PROXY_HOPS=2`; for a longer
chain, use its exact positive hop count. Apply the overwrite/preserve rules above
for a single public host and protocol, and ensure each trusted proxy appends the
real socket peer to `X-Forwarded-For`. Setting this value does not make a
bypassable origin safe: first block direct access and shorter paths around the
complete trusted chain. See the [upgrade note](../../CHANGELOG.md#unreleased).

Middleware overwrites CSP origin metadata on matched requests. Logo actions
ignore that raw header and recompute from Host and explicitly trusted forwarding;
missing authority/protocol inputs fall back to the configured install origin.
This uses the same isolated-origin trust requirement above.

1. `npm ci`

   Install the revision's locked dependencies before invoking Prisma or `tsx` scripts.

2. `LOCAL_PG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/conference-os-pg.XXXXXX")" && chmod 700 "$LOCAL_PG_DIR"`

   Keep this shell open for the remaining local steps. Never move the password-authenticated cluster into the repository or commit it.

3. Generate a credential without displaying it, protect both password files before populating them, and require SCRAM authentication from initialization onward:

   ```bash
   LOCAL_PG_PASSWORD_FILE="$LOCAL_PG_DIR/initdb-password"
   LOCAL_PGPASSFILE="$LOCAL_PG_DIR/pgpass"
   install -m 600 /dev/null "$LOCAL_PG_PASSWORD_FILE"
   install -m 600 /dev/null "$LOCAL_PGPASSFILE"
   LOCAL_PG_PASSWORD="$(openssl rand -hex 32)"
   printf '%s\n' "$LOCAL_PG_PASSWORD" > "$LOCAL_PG_PASSWORD_FILE"
   printf '127.0.0.1:55432:*:conference_os:%s\n' "$LOCAL_PG_PASSWORD" > "$LOCAL_PGPASSFILE"
   initdb -D "$LOCAL_PG_DIR/data" -A scram-sha-256 --pwfile="$LOCAL_PG_PASSWORD_FILE" --username=conference_os
   export PGPASSFILE="$LOCAL_PGPASSFILE"
   LOCAL_DATABASE_URL="postgresql://conference_os:${LOCAL_PG_PASSWORD}@127.0.0.1:55432/conference_os_local"
   unset LOCAL_PG_PASSWORD
   ```

   The random hexadecimal password is carried only in private files and shell state. It is not placed in a client argument, command output, log, or tracked file.

4. `pg_ctl -D "$LOCAL_PG_DIR/data" -l "$LOCAL_PG_DIR/postgres.log" -o "-h 127.0.0.1 -p 55432 -k \"$LOCAL_PG_DIR\"" start`

5. `createdb -h 127.0.0.1 -p 55432 --username=conference_os conference_os_local`

6. `cp .env.example .env`

7. Edit `.env` and set `DATABASE_URL="postgresql://conference_os:LOCAL_DATABASE_PASSWORD@127.0.0.1:55432/conference_os_local"`, replacing `LOCAL_DATABASE_PASSWORD` with the value in the protected `LOCAL_PG_PASSWORD_FILE`. Set `PGPASSFILE="ABSOLUTE_PATH_TO_LOCAL_PGPASSFILE"` to the protected file created in step 3 so every maintenance terminal can authenticate without putting the password in client arguments. Also set `NEXT_PUBLIC_APP_URL` and the other required settings from `.env.example`. Do not display the password while transferring it, and never commit `.env`.

8. `unset DATABASE_URL && npx prisma migrate deploy`

   Prisma loads `.env` through `prisma.config.ts` and applies the committed migrations to `conference_os_local`. The commands below that need a database do not all load `.env`, so they receive an explicit URL.

## 2. Sign-in and sample data

### Authentication and roles

A real installation uses a matched Clerk Production instance (`pk_live_` and `sk_live_`), not development keys. Set `NEXT_PUBLIC_APP_ENV=production`; without the temporary `ALLOW_CLERK_TEST_KEYS=1` override, that marker makes the application refuse Clerk development keys. Account-free Demo Mode is a read-only preview and does not provide organizer access.

### Seeding a database you control

The loopback database above is safe by default. For any other disposable database you control, stamp it before seeding. The normal stamp path requires no rows in the counted event, registration, ticket-order, virtual-registration, or CRM-contact tables; use it while the disposable database is new and empty.

1. `DATABASE_URL='DISPOSABLE_DATABASE_URL' npm run db:stamp-disposable`
2. `DATABASE_URL='DISPOSABLE_DATABASE_URL' npm run db:stamp-disposable -- --status`

   Status changes nothing. A restored, branched, or otherwise copied stamp does not count when its connection target differs.

3. `DATABASE_URL='DISPOSABLE_DATABASE_URL' npm run db:stamp-disposable -- --remove`

   Removal deletes only the stamp. It stops the stamp from authorizing stamp-aware seed and purge scripts; it does not remove other data.

Use the existing-data path only for a fixture database you have verified is disposable. Replace `DISPOSABLE_DATABASE_HOST` with the exact host printed by the refusal.

4. `DATABASE_URL='DISPOSABLE_DATABASE_URL' npm run db:stamp-disposable -- --existing-data --confirm-target DISPOSABLE_DATABASE_HOST`

   Stamping refuses protected or known production hosts, `VERCEL_ENV=production`, and ambiguous connection targets; a stamp cannot override those refusals.

5. `CONFERENCEOS_DATABASE_IDENTIFIERS="$(tr -d '\n' < config/database-identifiers.example.json)" DATABASE_URL="$LOCAL_DATABASE_URL" npm run seed:demo`

   The demo seeder receives the authenticated loopback rehearsal URL from shell state and populates only its fictional `conferenceos-demo` event; it does not create a Clerk administrator. A remote disposable database must first satisfy the stamping rules in [Deployment](../DEPLOYMENT.md#production-refuses-disposable-databases-295); never stamp or seed production.

6. `npm run auth:boundary:check`

   The implemented success line is exactly `Clerk import boundary: PASS`.

Stop the local server when finished with `pg_ctl -D "$LOCAL_PG_DIR/data" stop` before removing its private temporary directory, which also removes both local password files.

## Upgrade and restore a local install

1. Stop the development server with Ctrl-C before changing the checkout or database.

Keep environment files unchanged throughout these steps. Each phase rejects libpq selectors in all Next.js environment-file variants before application or Prisma reloads; `PGPASSFILE` remains the explicitly selected private password file. No environment file is edited by these checks.

2. Load the local settings, create a private backup directory outside the checkout, and write a custom-format dump:

   ```bash
   unset DATABASE_URL
   set -a
   . ./.env || { set +a; exit 1; }
   set +a
   unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE PGTARGETSESSIONATTRS PGSSLROOTCERT PGSSLCERTMODE PGGSSDELEGATION PGSSLCERT PGSSLKEY PGSSLCRL PGSSLCRLDIR PGREQUIRESSL PGGSSENCMODE PGSSLNEGOTIATION PGCHANNELBINDING PGREQUIREAUTH PGSYSCONFDIR PGCONNECT_TIMEOUT PGAPPNAME PGSSLCOMPRESSION PGSSLSNI PGSSLMINPROTOCOLVERSION PGSSLMAXPROTOCOLVERSION PGGSSLIB PGKRBSRVNAME PGREQUIREPEER PGCLIENTENCODING PGDATESTYLE PGTZ PGGEQO PGLOCALEDIR PGLOADBALANCEHOSTS PGOAUTHISSUER PGOAUTHCLIENTID PGOAUTHCLIENTSECRET PGOAUTHSCOPE
   node --input-type=module -e 'import { readFileSync } from "node:fs"; import { assertLocalEnvironment, assertLocalEnvironmentText } from "./scripts/lib/local-restore-contract.mjs"; assertLocalEnvironment(process.env); for (const mode of ["", ".development", ".production", ".test"]) for (const local of ["", ".local"]) { try { assertLocalEnvironmentText(readFileSync(`.env${mode}${local}`, "utf8")); } catch (error) { if (error.code !== "ENOENT") process.exit(1); } }' || exit 1
   test -n "${DATABASE_URL:-}" || exit 1
   LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"
   LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"
   test -r "$PGPASSFILE" || exit 1
   install -d -m 700 ../conference-os-local-backup || exit 1
   pg_dump --format=custom --dbname="$LOCAL_LIBPQ_URL" --file=../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1
   ```

3. Preserve Next.js's generated `AGENTS.md` update, fetch and check out the target commit, install its locked dependencies, and load the same local settings:

   ```bash
   git diff --quiet -- AGENTS.md || git stash push -- AGENTS.md || exit 1
   git fetch origin || exit 1
   git checkout --detach TARGET_COMMIT || exit 1
   npm ci || exit 1
   unset DATABASE_URL
   set -a
   . ./.env || { set +a; exit 1; }
   set +a
   unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE PGTARGETSESSIONATTRS PGSSLROOTCERT PGSSLCERTMODE PGGSSDELEGATION PGSSLCERT PGSSLKEY PGSSLCRL PGSSLCRLDIR PGREQUIRESSL PGGSSENCMODE PGSSLNEGOTIATION PGCHANNELBINDING PGREQUIREAUTH PGSYSCONFDIR PGCONNECT_TIMEOUT PGAPPNAME PGSSLCOMPRESSION PGSSLSNI PGSSLMINPROTOCOLVERSION PGSSLMAXPROTOCOLVERSION PGGSSLIB PGKRBSRVNAME PGREQUIREPEER PGCLIENTENCODING PGDATESTYLE PGTZ PGGEQO PGLOCALEDIR PGLOADBALANCEHOSTS PGOAUTHISSUER PGOAUTHCLIENTID PGOAUTHCLIENTSECRET PGOAUTHSCOPE
   node --input-type=module -e 'import { readFileSync } from "node:fs"; import { assertLocalEnvironment, assertLocalEnvironmentText } from "./scripts/lib/local-restore-contract.mjs"; assertLocalEnvironment(process.env); for (const mode of ["", ".development", ".production", ".test"]) for (const local of ["", ".local"]) { try { assertLocalEnvironmentText(readFileSync(`.env${mode}${local}`, "utf8")); } catch (error) { if (error.code !== "ENOENT") process.exit(1); } }' || exit 1
   test -n "${DATABASE_URL:-}" || exit 1
   ```

   `npm run seed` and `npm run bootstrap` do not load `.env` themselves; the explicit shell export above supplies their settings.

4. Clear ambient libpq selectors and recheck environment files in this terminal, reload the checked `.env`, and validate the source URL against the shared local identity policy: host `127.0.0.1`, port `55432`, user `conference_os`, database `conference_os_local`. The binding must succeed before the migration-ledger rename preflight or migration deploy. Run the preflight against the complete application URL, deploy the committed migrations only if it succeeds, then start the upgraded development server. Run these commands in one terminal:

   ```bash
   unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE PGTARGETSESSIONATTRS PGSSLROOTCERT PGSSLCERTMODE PGGSSDELEGATION PGSSLCERT PGSSLKEY PGSSLCRL PGSSLCRLDIR PGREQUIRESSL PGGSSENCMODE PGSSLNEGOTIATION PGCHANNELBINDING PGREQUIREAUTH PGSYSCONFDIR PGCONNECT_TIMEOUT PGAPPNAME PGSSLCOMPRESSION PGSSLSNI PGSSLMINPROTOCOLVERSION PGSSLMAXPROTOCOLVERSION PGGSSLIB PGKRBSRVNAME PGREQUIREPEER PGCLIENTENCODING PGDATESTYLE PGTZ PGGEQO PGLOCALEDIR PGLOADBALANCEHOSTS PGOAUTHISSUER PGOAUTHCLIENTID PGOAUTHCLIENTSECRET PGOAUTHSCOPE
   node --input-type=module -e 'import { readFileSync } from "node:fs"; import { assertLocalEnvironment, assertLocalEnvironmentText } from "./scripts/lib/local-restore-contract.mjs"; assertLocalEnvironment(process.env); for (const mode of ["", ".development", ".production", ".test"]) for (const local of ["", ".local"]) { try { assertLocalEnvironmentText(readFileSync(`.env${mode}${local}`, "utf8")); } catch (error) { if (error.code !== "ENOENT") process.exit(1); } }' || exit 1
   unset DATABASE_URL
   set -a
   . ./.env || { set +a; exit 1; }
   set +a
   unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE PGTARGETSESSIONATTRS PGSSLROOTCERT PGSSLCERTMODE PGGSSDELEGATION PGSSLCERT PGSSLKEY PGSSLCRL PGSSLCRLDIR PGREQUIRESSL PGGSSENCMODE PGSSLNEGOTIATION PGCHANNELBINDING PGREQUIREAUTH PGSYSCONFDIR PGCONNECT_TIMEOUT PGAPPNAME PGSSLCOMPRESSION PGSSLSNI PGSSLMINPROTOCOLVERSION PGSSLMAXPROTOCOLVERSION PGGSSLIB PGKRBSRVNAME PGREQUIREPEER PGCLIENTENCODING PGDATESTYLE PGTZ PGGEQO PGLOCALEDIR PGLOADBALANCEHOSTS PGOAUTHISSUER PGOAUTHCLIENTID PGOAUTHCLIENTSECRET PGOAUTHSCOPE
   node --input-type=module -e 'import { readFileSync } from "node:fs"; import { assertLocalEnvironment, assertLocalEnvironmentText } from "./scripts/lib/local-restore-contract.mjs"; assertLocalEnvironment(process.env); for (const mode of ["", ".development", ".production", ".test"]) for (const local of ["", ".local"]) { try { assertLocalEnvironmentText(readFileSync(`.env${mode}${local}`, "utf8")); } catch (error) { if (error.code !== "ENOENT") process.exit(1); } }' || exit 1
   test -n "${DATABASE_URL:-}" || exit 1
   node --input-type=module -e 'import { resolveLocalRestoreUrl } from "./scripts/lib/local-restore-contract.mjs"; try { resolveLocalRestoreUrl(process.env.DATABASE_URL); } catch { process.exit(1); }' || exit 1
   DATABASE_URL="$DATABASE_URL" node --input-type=module -e 'import { connectAndApplyLedgerRenames } from "./scripts/migration-ledger-renames.mjs"; await connectAndApplyLedgerRenames(process.env.DATABASE_URL);' || exit 1
   npx prisma migrate deploy || exit 1
   EXPECTED_COMMIT="$(git rev-parse HEAD)" || exit 1
   SOURCE_COMMIT="$EXPECTED_COMMIT" npm run dev -- --hostname 127.0.0.1
   ```

   Then run these checks from a second terminal in the same checkout:

   ```bash
   unset DATABASE_URL
   set -a
   . ./.env || { set +a; exit 1; }
   set +a
   unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE PGTARGETSESSIONATTRS PGSSLROOTCERT PGSSLCERTMODE PGGSSDELEGATION PGSSLCERT PGSSLKEY PGSSLCRL PGSSLCRLDIR PGREQUIRESSL PGGSSENCMODE PGSSLNEGOTIATION PGCHANNELBINDING PGREQUIREAUTH PGSYSCONFDIR PGCONNECT_TIMEOUT PGAPPNAME PGSSLCOMPRESSION PGSSLSNI PGSSLMINPROTOCOLVERSION PGSSLMAXPROTOCOLVERSION PGGSSLIB PGKRBSRVNAME PGREQUIREPEER PGCLIENTENCODING PGDATESTYLE PGTZ PGGEQO PGLOCALEDIR PGLOADBALANCEHOSTS PGOAUTHISSUER PGOAUTHCLIENTID PGOAUTHCLIENTSECRET PGOAUTHSCOPE
   node --input-type=module -e 'import { readFileSync } from "node:fs"; import { assertLocalEnvironment, assertLocalEnvironmentText } from "./scripts/lib/local-restore-contract.mjs"; assertLocalEnvironment(process.env); for (const mode of ["", ".development", ".production", ".test"]) for (const local of ["", ".local"]) { try { assertLocalEnvironmentText(readFileSync(`.env${mode}${local}`, "utf8")); } catch (error) { if (error.code !== "ENOENT") process.exit(1); } }' || exit 1
   test -n "${DATABASE_URL:-}" || exit 1
   LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"
   test -r "$PGPASSFILE" || exit 1
   EXPECTED_COMMIT="$(git rev-parse HEAD)" || exit 1
   STATUS_JSON="$(curl --fail --silent --show-error http://127.0.0.1:3111/api/status)" || exit 1
   printf '%s\n' "$STATUS_JSON" | jq -e --arg expected "$EXPECTED_COMMIT" '.commitSha == $expected' || exit 1
   test "$(psql --no-psqlrc --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command="SELECT \"firstName\" || ' ' || \"lastName\" FROM \"Registration\" WHERE \"firstName\" = 'Ada' AND \"lastName\" = 'Attendee' LIMIT 1;")" = 'Ada Attendee' || exit 1
   ```

   `/api/status` reports the running commit only when the server was started with the `SOURCE_COMMIT` shown in these upgrade steps; otherwise it reports the package version.

5. Stop the upgraded development server with Ctrl-C, restore the dump into a separate local database, and start the application against that restore on port `3112`:

   An existing cluster needs the same `*` database entry in its local password file.

   ```bash
   unset DATABASE_URL
   set -a
   . ./.env || { set +a; exit 1; }
   set +a
   unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE PGTARGETSESSIONATTRS PGSSLROOTCERT PGSSLCERTMODE PGGSSDELEGATION PGSSLCERT PGSSLKEY PGSSLCRL PGSSLCRLDIR PGREQUIRESSL PGGSSENCMODE PGSSLNEGOTIATION PGCHANNELBINDING PGREQUIREAUTH PGSYSCONFDIR PGCONNECT_TIMEOUT PGAPPNAME PGSSLCOMPRESSION PGSSLSNI PGSSLMINPROTOCOLVERSION PGSSLMAXPROTOCOLVERSION PGGSSLIB PGKRBSRVNAME PGREQUIREPEER PGCLIENTENCODING PGDATESTYLE PGTZ PGGEQO PGLOCALEDIR PGLOADBALANCEHOSTS PGOAUTHISSUER PGOAUTHCLIENTID PGOAUTHCLIENTSECRET PGOAUTHSCOPE
   node --input-type=module -e 'import { readFileSync } from "node:fs"; import { assertLocalEnvironment, assertLocalEnvironmentText } from "./scripts/lib/local-restore-contract.mjs"; assertLocalEnvironment(process.env); for (const mode of ["", ".development", ".production", ".test"]) for (const local of ["", ".local"]) { try { assertLocalEnvironmentText(readFileSync(`.env${mode}${local}`, "utf8")); } catch (error) { if (error.code !== "ENOENT") process.exit(1); } }' || exit 1
   test -n "${DATABASE_URL:-}" || exit 1
   LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"
   LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"
   test -r "$PGPASSFILE" || exit 1
   if test "$(psql --no-psqlrc --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command="SELECT 1 FROM pg_database WHERE datname = 'conference_os_restore_test';")" = 1; then echo "Restore database already exists; inspect it or run the recovery block before retrying." >&2; exit 1; fi
   createdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1
   LOCAL_RESTORE_URL="$(node --input-type=module -e 'import { resolveLocalRestoreUrl } from "./scripts/lib/local-restore-contract.mjs"; try { process.stdout.write(resolveLocalRestoreUrl(process.env.DATABASE_URL)); } catch { process.exit(1); }')" || exit 1
   DATABASE_URL="$LOCAL_RESTORE_URL" node --input-type=module -e 'import { createPrismaClient } from "./scripts/lib/prisma-client.mjs"; const db = createPrismaClient(process.env.DATABASE_URL); try { const [target] = await db.$queryRawUnsafe("SELECT current_database() AS database, current_user AS username, host(inet_server_addr()) AS hostname, inet_server_port()::text AS port"); if (target?.hostname !== "127.0.0.1" || target?.port !== "55432" || target?.username !== "conference_os" || target?.database !== "conference_os_restore_test") process.exitCode = 1; } finally { await db.$disconnect(); }' || exit 1
   test "$(psql --no-psqlrc --dbname="$LOCAL_RESTORE_LIBPQ_URL" --tuples-only --no-align --command='SELECT current_database(), current_user, host(inet_server_addr()), inet_server_port();')" = 'conference_os_restore_test|conference_os|127.0.0.1|55432' || exit 1
   pg_restore --exit-on-error --no-owner --no-privileges --dbname="$LOCAL_RESTORE_LIBPQ_URL" ../conference-os-local-backup/conference-os-before-upgrade.dump || exit 1
   SOURCE_COMMIT="$EXPECTED_COMMIT" DATABASE_URL="$LOCAL_RESTORE_URL" npx next dev -p 3112 --hostname 127.0.0.1
   ```

   In a second terminal, confirm the running commit and restored registration while port `3112` is live:

   ```bash
   unset DATABASE_URL
   set -a
   . ./.env || { set +a; exit 1; }
   set +a
   unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE PGTARGETSESSIONATTRS PGSSLROOTCERT PGSSLCERTMODE PGGSSDELEGATION PGSSLCERT PGSSLKEY PGSSLCRL PGSSLCRLDIR PGREQUIRESSL PGGSSENCMODE PGSSLNEGOTIATION PGCHANNELBINDING PGREQUIREAUTH PGSYSCONFDIR PGCONNECT_TIMEOUT PGAPPNAME PGSSLCOMPRESSION PGSSLSNI PGSSLMINPROTOCOLVERSION PGSSLMAXPROTOCOLVERSION PGGSSLIB PGKRBSRVNAME PGREQUIREPEER PGCLIENTENCODING PGDATESTYLE PGTZ PGGEQO PGLOCALEDIR PGLOADBALANCEHOSTS PGOAUTHISSUER PGOAUTHCLIENTID PGOAUTHCLIENTSECRET PGOAUTHSCOPE
   node --input-type=module -e 'import { readFileSync } from "node:fs"; import { assertLocalEnvironment, assertLocalEnvironmentText } from "./scripts/lib/local-restore-contract.mjs"; assertLocalEnvironment(process.env); for (const mode of ["", ".development", ".production", ".test"]) for (const local of ["", ".local"]) { try { assertLocalEnvironmentText(readFileSync(`.env${mode}${local}`, "utf8")); } catch (error) { if (error.code !== "ENOENT") process.exit(1); } }' || exit 1
   test -n "${DATABASE_URL:-}" || exit 1
   LOCAL_RESTORE_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_restore_test"
   test -r "$PGPASSFILE" || exit 1
   EXPECTED_COMMIT="$(git rev-parse HEAD)" || exit 1
   STATUS_JSON="$(curl --fail --silent --show-error http://127.0.0.1:3112/api/status)" || exit 1
   printf '%s\n' "$STATUS_JSON" | jq -e --arg expected "$EXPECTED_COMMIT" '.commitSha == $expected' || exit 1
   test "$(psql --no-psqlrc --dbname="$LOCAL_RESTORE_LIBPQ_URL" --tuples-only --no-align --command="SELECT \"firstName\" || ' ' || \"lastName\" FROM \"Registration\" WHERE \"firstName\" = 'Ada' AND \"lastName\" = 'Attendee' LIMIT 1;")" = 'Ada Attendee' || exit 1
   ```

   After both checks succeed, return to the restore-server terminal and stop it with Ctrl-C. Wait for that command to exit, then run this cleanup block in the second terminal. It first confirms port `3112` is closed and then drops exactly the disposable restore database. After a failed restore, inspect the partial restore and use this same recovery block before retrying step 5; it never drops `conference_os_local`:

   ```bash
   node --input-type=module -e 'import { connect } from "node:net"; const socket = connect(3112, "127.0.0.1").once("connect", () => process.exit(1)).once("error", () => process.exit(0)); socket.setTimeout(2000, () => process.exit(1));' || exit 1
   unset DATABASE_URL
   set -a
   . ./.env || { set +a; exit 1; }
   set +a
   unset PGHOST PGHOSTADDR PGPORT PGDATABASE PGUSER PGPASSWORD PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE PGTARGETSESSIONATTRS PGSSLROOTCERT PGSSLCERTMODE PGGSSDELEGATION PGSSLCERT PGSSLKEY PGSSLCRL PGSSLCRLDIR PGREQUIRESSL PGGSSENCMODE PGSSLNEGOTIATION PGCHANNELBINDING PGREQUIREAUTH PGSYSCONFDIR PGCONNECT_TIMEOUT PGAPPNAME PGSSLCOMPRESSION PGSSLSNI PGSSLMINPROTOCOLVERSION PGSSLMAXPROTOCOLVERSION PGGSSLIB PGKRBSRVNAME PGREQUIREPEER PGCLIENTENCODING PGDATESTYLE PGTZ PGGEQO PGLOCALEDIR PGLOADBALANCEHOSTS PGOAUTHISSUER PGOAUTHCLIENTID PGOAUTHCLIENTSECRET PGOAUTHSCOPE
   node --input-type=module -e 'import { readFileSync } from "node:fs"; import { assertLocalEnvironment, assertLocalEnvironmentText } from "./scripts/lib/local-restore-contract.mjs"; assertLocalEnvironment(process.env); for (const mode of ["", ".development", ".production", ".test"]) for (const local of ["", ".local"]) { try { assertLocalEnvironmentText(readFileSync(`.env${mode}${local}`, "utf8")); } catch (error) { if (error.code !== "ENOENT") process.exit(1); } }' || exit 1
   test -n "${DATABASE_URL:-}" || exit 1
   LOCAL_LIBPQ_URL="postgresql://conference_os@127.0.0.1:55432/conference_os_local"
   test -r "$PGPASSFILE" || exit 1
   test "$(psql --no-psqlrc --dbname="$LOCAL_LIBPQ_URL" --tuples-only --no-align --command='SELECT current_database();')" = 'conference_os_local' || exit 1
   dropdb --maintenance-db="$LOCAL_LIBPQ_URL" conference_os_restore_test || exit 1
   ```

6. The following managed-production section is for a service-managed production installation and does not apply to this local path.

## 3. Upgrade a self-hosted install

### Upgrade discipline

The commands below use Bash and a Linux-specific `systemctl --user` service named `conference-os`; adapt the service-manager commands on other platforms. The unit must read a protected environment file outside the checkout. That file must retain the complete production `DATABASE_URL`, all configured keys, and the other runtime settings. Do not print or paste its contents into logs.

For any remote PostgreSQL URL, require TLS identity verification: include `sslmode=verify-full&sslrootcert=/absolute/path/to/trusted-ca.pem`, using the system or private CA that actually signs the server certificate. A URL may omit TLS only for the loopback-only local rehearsal. The complete application URL includes the exact database path and percent-encoded username and password; the examples keep it in `PRODUCTION_DATABASE_URL` without displaying it. The standalone PostgreSQL clients instead use a password-free URL with the same exact database, username, host, port, and TLS options, plus a protected libpq password file. Never print either the complete URL or password-file contents, paste them into logs, enable shell tracing, or put a password in a command argument.

The shared maintenance policy serves the migration ledger, rehearsal rollback, DSAR index verifier, disposable-stamp guard, and rehearsal initializer. Its Node clients verify the certificate chain and the URL's DNS name or IP address, while its Prisma subprocesses translate validated URLs to `sslmode=require&sslaccept=strict`, so no separate Prisma URL is required. That policy does not configure standalone `psql`, `pg_dump`, `createdb`, `pg_restore`, or `dropdb`; configure their libpq password-file authentication explicitly as described below.

1. Load the unit's complete protected URL into `PRODUCTION_DATABASE_URL` using the installation's secret manager. Set `PRODUCTION_LIBPQ_URL` to the password-free form of that URL, preserving the exact production database path and `sslmode=verify-full` identity-verification options. Create the password file with restrictive permissions before the secret manager writes the matching `hostname:port:database:username:password` record. In password-file fields, escape `:` as `\:` and `\` as `\\`; do not URL-encode those fields.

   ```bash
   LIBPQ_AUTH_DIR="$(mktemp -d "${TMPDIR:-/tmp}/conference-os-libpq.XXXXXX")"
   chmod 700 "$LIBPQ_AUTH_DIR"
   PGPASSFILE="$LIBPQ_AUTH_DIR/pgpass"
   install -m 600 /dev/null "$PGPASSFILE"
   # Populate PGPASSFILE from the secret manager without printing its contents.
   export PGPASSFILE
   ```

2. Enter a maintenance window. Stop the managed service, background workers, scheduled jobs, and every other process that can write to this database. Confirm no writer remains before continuing; the commands below assume `conference-os` is the only HTTP service.

   ```bash
   systemctl --user stop conference-os || { echo "conference-os did not stop; stop the upgrade." >&2; exit 1; }
   test "$(systemctl --user show conference-os --property=LoadState --value)" = loaded || { echo "conference-os is not loaded; stop the upgrade." >&2; exit 1; }
   test "$(systemctl --user show conference-os --property=ActiveState --value)" = inactive || { echo "conference-os is not inactive; stop the upgrade." >&2; exit 1; }
   if ss -H -ltn 'sport = :3000' | grep -q .; then
     echo "A listener remains on 127.0.0.1:3000; stop every writer before continuing." >&2
     exit 1
   fi
   ```

   Confirm the stop command succeeds and the named unit is loaded and inactive. The separate socket check refuses a remaining local listener without interpreting a curl timeout, transport error, or HTTP status as shutdown proof. These checks do not discover separately managed processes, so the operator must still stop and account for every background worker, scheduled job, and other writer.

3. While all writers remain stopped, verify both URLs select the same exact target, verify the expected source database, record its event count, and create the backup. A private directory protects the archive from the instant `pg_dump` creates it. Run this complete block in the same upgrade shell: its single failure boundary removes a partial archive and exits on any directory, identity, query, count, or dump failure. Do not check out, install, migrate, build, or restart anything unless the entire block exits zero.

   ```bash
   UPGRADE_BACKUP=""
   {
     UPGRADE_BACKUP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/conference-os-backup.XXXXXX")" &&
     chmod 700 "$UPGRADE_BACKUP_DIR" &&
     UPGRADE_BACKUP="$UPGRADE_BACKUP_DIR/conference-os-before-upgrade-$(date -u +%Y%m%dT%H%M%SZ).dump" &&
     node --input-type=module -e 'try { const applicationUrl = new URL(process.env.PRODUCTION_DATABASE_URL); const libpqUrl = new URL(process.env.PRODUCTION_LIBPQ_URL); const target = (url) => ({ protocol: url.protocol, username: url.username, hostname: url.hostname, port: url.port || "5432", pathname: url.pathname, searchParams: [...url.searchParams].sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv)) }); const sameTarget = JSON.stringify(target(applicationUrl)) === JSON.stringify(target(libpqUrl)); if (!applicationUrl.password || libpqUrl.password || !sameTarget) process.exit(1); } catch { process.exit(1); }' &&
     test "$(psql --dbname="$PRODUCTION_LIBPQ_URL" --tuples-only --no-align --command='SELECT current_database();')" = 'EXPECTED_PRODUCTION_DATABASE' &&
     SOURCE_EVENT_COUNT="$(psql --dbname="$PRODUCTION_LIBPQ_URL" --tuples-only --no-align --command='SELECT count(*) FROM "Event";')" &&
     test -n "$SOURCE_EVENT_COUNT" &&
     pg_dump -Fc --dbname="$PRODUCTION_LIBPQ_URL" --file="$UPGRADE_BACKUP"
   } || {
     if test -n "$UPGRADE_BACKUP"; then rm -f -- "$UPGRADE_BACKUP"; fi
     echo "Backup prerequisites or dump failed; stop the upgrade." >&2
     exit 1;
   }
   ```

   The URL comparison emits no values. It requires the protected application URL to contain a password, the libpq URL to omit one, and their protocol, encoded username, hostname, effective port, encoded database path, and complete sorted parameter set to match exactly. An encoded slash and a path slash remain different targets.

4. Check out the reviewed release and install its locked dependencies:

   ```bash
   git fetch --tags origin
   git checkout --detach RELEASE_TAG_OR_COMMIT
   npm ci
   EXPECTED_COMMIT="$(git rev-parse --verify 'HEAD^{commit}')"
   ```

5. Run the repository's migration-ledger preflight, then translate that same complete protected URL through the repository's Prisma maintenance policy before deploying committed migrations:

   ```bash
   DATABASE_URL="$PRODUCTION_DATABASE_URL" node --input-type=module -e 'import { connectAndApplyLedgerRenames } from "./scripts/migration-ledger-renames.mjs"; await connectAndApplyLedgerRenames(process.env.DATABASE_URL);'
   PRISMA_DATABASE_URL="$(
     DATABASE_URL="$PRODUCTION_DATABASE_URL" node --input-type=module -e 'import { prismaDatabaseUrl } from "./scripts/lib/maintenance-database-policy.mjs"; process.stdout.write(prismaDatabaseUrl(process.env.DATABASE_URL));'
   )"
   DATABASE_URL="$PRISMA_DATABASE_URL" npx prisma migrate deploy
   unset PRISMA_DATABASE_URL
   ```

   The preflight safely reconciles the two historical volunteer migration directory names before Prisma decides what is pending. The policy preserves strict certificate and hostname verification for Prisma by translating libpq's `sslmode=verify-full` and private CA setting to Prisma's required `sslmode=require`, `sslaccept=strict`, and `sslcert` parameters. The complete URLs remain in environment or shell variables rather than command arguments or output. Do not pass the raw production URL to the Prisma child, and do not replace this sequence with `prisma db push`.

6. Build with the same database selection:

   ```bash
   DATABASE_URL="$PRODUCTION_DATABASE_URL" SOURCE_COMMIT="$EXPECTED_COMMIT" npm run build
   ```

7. In the managed unit's protected environment file, keep `DATABASE_URL` equal to `PRODUCTION_DATABASE_URL`, preserve every configured key named below, set `SOURCE_COMMIT` to `EXPECTED_COMMIT`, and remove `VERCEL_GIT_COMMIT_SHA`. Then return the managed service to operation:

   ```bash
   systemctl --user daemon-reload
   systemctl --user restart conference-os
   systemctl --user is-active --quiet conference-os
   ```

8. Query the selected database separately, then check the managed service:

   ```bash
   test "$(psql --dbname="$PRODUCTION_LIBPQ_URL" --tuples-only --no-align --command='SELECT current_database();')" = 'EXPECTED_PRODUCTION_DATABASE'
   curl -sS http://127.0.0.1:3000/api/status | jq -e --arg expected "$EXPECTED_COMMIT" '.commitSha == $expected and .version == ($expected[0:7])'
   ```

   `VERCEL_GIT_COMMIT_SHA takes precedence over SOURCE_COMMIT`, which is why it must be absent for this self-hosted check. The status response confirms operator-supplied commit metadata; it does not prove which database the service uses. Database identity comes from the protected managed-service configuration and the explicit `psql` check.

## 4. Back up and restore

### Database and schema safety

Use a separate database and an isolated foreground port. Do not edit `.env`, `.env.local`, `.env.production`, or the managed service's protected environment file. These steps reuse the source backup and `SOURCE_EVENT_COUNT` archived while every writer was stopped above, so validation compares the restore with that archived source state. For a standalone restore drill, first quiesce every writer, then record the count and run `pg_dump` in that order while they remain stopped.

1. Create the empty restore database through the protected source connection. Add an exact `conference_os_restore_test` record to the already protected `PGPASSFILE`, then set `RESTORE_LIBPQ_URL` to a password-free URL with the same remote TLS verification while naming only `conference_os_restore_test`. Load a separate complete application URL for that database into `RESTORE_DATABASE_URL` for the isolated server; do not pass it to a standalone PostgreSQL client.

   ```bash
   createdb --maintenance-db="$PRODUCTION_LIBPQ_URL" conference_os_restore_test
   test "$(psql --dbname="$RESTORE_LIBPQ_URL" --tuples-only --no-align --command='SELECT current_database();')" = 'conference_os_restore_test' || { echo "Restore database identity check failed; do not restore." >&2; exit 1; }
   ```

2. Restore and verify the archived source row count against that explicit target. `--exit-on-error` and the failure guard stop at the first restore error and exit before row-count validation or server startup.

   ```bash
   pg_restore --exit-on-error --no-owner --no-privileges --dbname="$RESTORE_LIBPQ_URL" "$UPGRADE_BACKUP" || { echo "Restore failed; do not validate or start the server." >&2; exit 1; }
   test "$(psql --dbname="$RESTORE_LIBPQ_URL" --tuples-only --no-align --command='SELECT count(*) FROM "Event";')" = "$SOURCE_EVENT_COUNT"
   ```

3. Prove the isolated port is unused, then start a foreground verification server on IPv4 loopback with the restore database selection:

   ```bash
   ! curl --silent --fail --max-time 2 http://127.0.0.1:3101/api/status
   env -u VERCEL_GIT_COMMIT_SHA DATABASE_URL="$RESTORE_DATABASE_URL" SOURCE_COMMIT="$EXPECTED_COMMIT" npm start -- -p 3101 --hostname 127.0.0.1
   ```

   `--hostname 127.0.0.1` prevents the restored-data server from listening on non-loopback interfaces. Shell `DATABASE_URL` overrides every Next.js environment file. Run the next checks in another terminal that has the same non-secret `EXPECTED_COMMIT`; the first terminal remains attached to the isolated server.

4. Check commit metadata and a public event known to exist in the backup:

   ```bash
   curl -sS http://127.0.0.1:3101/api/status | jq -e --arg expected "$EXPECTED_COMMIT" '.commitSha == $expected'
   curl --fail --head http://127.0.0.1:3101/events/KNOWN_PUBLIC_SLUG
   ```

5. Stop the foreground server with Ctrl-C, confirm port `3101` no longer answers, and only then remove the explicit test target:

   ```bash
   ! curl --silent --fail --max-time 2 http://127.0.0.1:3101/api/status
   dropdb --maintenance-db="$PRODUCTION_LIBPQ_URL" conference_os_restore_test
   unset RESTORE_LIBPQ_URL
   unset RESTORE_DATABASE_URL
   ```

The production checkout and managed-service configuration were never changed by this restore rehearsal, so cleanup cannot leave them pointing at the dropped database.

## 5. Preserve keys

Across every upgrade and restore, retain the exact values of `SECRETS_ENCRYPTION_KEY` and every configured signing fallback: `NEXTAUTH_SECRET`, `CLERK_SECRET_KEY`, `CONFIRMATION_TOKEN_SECRET`, `EVENT_ACCESS_SECRET`, `COMM_PREFERENCE_TOKEN_SECRET`, `TEST_MODE_SECRET`, and any other configured feature-specific signing secret. Losing or rotating a fallback can invalidate existing ciphertext, links, sessions, or capabilities. See the [break-glass key guidance](../runbooks/break-glass.md#2-secrets_encryption_key-is-the-true-single-point-of-failure).
