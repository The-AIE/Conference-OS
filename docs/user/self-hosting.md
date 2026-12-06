# Minimal self-hosting rehearsal

ConferenceOS requires Node.js 22 and PostgreSQL 16. Replace every uppercase placeholder below with the value for your installation before running a command.

## 1. Local PostgreSQL without administrator rights

Any PostgreSQL 16 database works. This local rehearsal uses PostgreSQL client programs on `PATH`, a POSIX shell on Linux or macOS, a data directory owned by your user, and the deliberately non-default loopback port `55432`.

### Trusted client addresses and reverse proxies

This rehearsal binds PostgreSQL to loopback; for the app, leave `VERCEL` unset when self-hosting and set `TRUSTED_PROXY_HOPS` only to the exact number of trusted proxies that append the real socket peer.

1. `initdb -D "$PWD/.postgres-data" -A trust`

   A new PostgreSQL cluster should be initialized under `.postgres-data` without requiring an administrator account; use it only for local rehearsal.

2. `pg_ctl -D "$PWD/.postgres-data" -l "$PWD/.postgres.log" -o "-h 127.0.0.1 -p 55432" start`

   PostgreSQL should report that the server started on loopback port `55432`.

3. `createdb -h 127.0.0.1 -p 55432 conference_os_local`

   The command should create the unambiguous local database `conference_os_local`.

4. `cp .env.example .env`

   A gitignored `.env` should be created from the repository template.

5. `vi .env`

   Save `.env` with `DATABASE_URL="postgresql://127.0.0.1:55432/conference_os_local"` and the other required settings from `.env.example`.

6. `unset DATABASE_URL`

   The current shell should no longer be able to override the database selected in `.env`.

7. `npx prisma migrate deploy`

   Prisma should read `.env` and apply the repository's committed migrations to `conference_os_local`.

## 2. Sign-in and sample data

### Authentication and roles

Organizer sign-in requires Clerk keys: a real installation uses a production Clerk instance, while Clerk development keys are only for local and demo use. The account-free Demo Mode is a read-only preview and does not provide organizer access.

### Seeding a database you control

1. `npm run seed:demo`

   The existing demo seeder should populate the isolated database selected in `.env`, including the `conferenceos-demo` event, without creating a Clerk administrator account.

2.

   ```bash
   npm run auth:boundary:check
   ```

   The repository's authentication boundary check should report `clerk-import-boundary: OK`.

## 3. Upgrade a self-hosted install

### Upgrade discipline

Use the real production database name in every database command; never rehearse an upgrade against a database whose identity you have not checked. The service name below is an example for a user-level systemd installation.

1. `systemctl --user stop conference-os`

   The application service should be stopped before the backup and migration.

2. `pg_dump -Fc --dbname='postgresql://USER@HOST:PORT/DATABASE' --file=conference-os-before-upgrade.dump`

   A custom-format backup of the explicitly named production database should be written to `conference-os-before-upgrade.dump`.

3. `git fetch --tags origin`

   Git should fetch current commits and release tags without changing the checked-out revision.

4. `git checkout --detach RELEASE_TAG_OR_COMMIT`

   `HEAD` should now identify the exact reviewed release tag or full commit you intend to run.

5. `npm ci`

   The dependencies locked by that revision should be installed.

6. `DATABASE_URL='postgresql://USER@HOST:PORT/DATABASE' npx prisma migrate deploy`

   Prisma should apply only committed migrations to the same explicitly named database that you backed up; this is the repository's self-hosted migration command.

7. `SOURCE_COMMIT="$(git rev-parse --verify 'HEAD^{commit}')" npm run build`

   The production build should complete for the checked-out commit.

8. `SOURCE_COMMIT="$(git rev-parse --verify 'HEAD^{commit}')" npm start`

   The production server should start with `SOURCE_COMMIT`, the non-Vercel runtime setting added for self-hosted commit reporting, set to a full 40-character commit SHA; run the next check in another terminal.

9. `curl -sS http://127.0.0.1:3000/api/status`

   The JSON `commitSha` should equal the full commit from `git rev-parse`, and
   `version` should be its first seven characters; `SOURCE_COMMIT` is
   operator-supplied metadata and must also be set by a service manager when it
   starts the app.

## 4. Back up and restore

### Database and schema safety

Restore into a new database so the rehearsal cannot overwrite the source. Use the same custom-format backup procedure for regular backups.

The shared maintenance database policy serves the migration ledger, rehearsal rollback, DSAR index verifier, disposable-stamp guard, and rehearsal initializer; Node clients verify the certificate chain and the URL's DNS name or IP address, while Prisma subprocesses translate validated URLs to `sslmode=require&sslaccept=strict`, so no separate Prisma URL is required.

1. `pg_dump -Fc --dbname='postgresql://USER@HOST:PORT/SOURCE_DATABASE' --file=conference-os-restore-test.dump`

   A custom-format backup should be created from the explicitly named source
   database.

2. `createdb --host=HOST --port=PORT --username=USER conference_os_restore_test`

   A separate, empty database named `conference_os_restore_test` should be
   created on the intended PostgreSQL server.

3. `pg_restore --no-owner --no-privileges --dbname='postgresql://USER@HOST:PORT/conference_os_restore_test' conference-os-restore-test.dump`

   The backup should restore into only `conference_os_restore_test`, without
   copying ownership or privilege grants.

4. `vi .env`

   Save `.env` with
   `DATABASE_URL="postgresql://USER@HOST:PORT/conference_os_restore_test"`,
   explicitly naming the restored database.

5. `unset DATABASE_URL`

   The exported shell variable should be absent: the app reads `.env`, but an
   exported shell `DATABASE_URL` overrides it.

6. `SOURCE_COMMIT="$(git rev-parse --verify 'HEAD^{commit}')" npm start`

   The app should start against the restored database selected in `.env`; run the remaining checks in another terminal.

7. `psql --dbname='postgresql://USER@HOST:PORT/conference_os_restore_test' --command='SELECT count(*) FROM "Event";'`

   The event count should match the source database's known pre-backup count.

8. `curl -I http://127.0.0.1:3000/events/KNOWN_PUBLIC_SLUG`

   A public event slug known to exist in the backup should return a successful
   page response from the restored installation.

When you are done and have stopped the restored app, drop the test database with
`dropdb --host=HOST --port=PORT --username=USER conference_os_restore_test`; confirm the target name before doing so.

## 5. Preserve keys

Retain the exact `SECRETS_ENCRYPTION_KEY` and signing secret (`NEXTAUTH_SECRET`
or `CLERK_SECRET_KEY`) across every upgrade and restore; see the
[break-glass key guidance](../runbooks/break-glass.md#2-secrets_encryption_key-is-the-true-single-point-of-failure).
