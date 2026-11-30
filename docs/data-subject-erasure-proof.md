# PostgreSQL erasure proof

The standalone proof exercises the public erasure entry and internal pass and
verification boundaries against committed migrations. The default Vitest config
collects only unit/spec tests; `vitest.integration.config.ts` explicitly excludes
this standalone entry. Run it explicitly with `tsx` from the repository root:

```sh
npm ci
npx prisma generate
# Set DATABASE_URL to the disposable loopback database described below.
npx prisma migrate deploy
node --conditions=react-server --import tsx tests/integration/data-subject-erasure.integration.ts
```

The URL must name `dsar_coverage_proof` on `127.0.0.1`, use a PostgreSQL scheme,
and have no query parameters. The existing planner-proof CI step creates this
database with `initdb`, `pg_ctl`, and `createdb`. Do not use a production database
or `prisma db push`. The erasure proof checks every applied migration name and
checksum against the committed migration files before creating fixtures.

Each run uses a unique synthetic prefix. Cleanup deletes fixture rows in foreign
key order and service-generated receipts linked to fixture requests, then checks
for leftovers. Cleanup runs after success and failure; a failed assertion,
cleanup, or disconnect produces a nonzero exit. Unexpected errors print source
locations without their messages or database parameters. Output reports the head
SHA, migration fingerprint, case names, pass/fail, SQL-query and transaction counts,
and timings; it does not print subject identifiers or keyed subject references.

The fixture substitutes only the external identity provider's lookup methods.
All discovery, erasure, receipt, ledger, and transaction operations use real
Prisma clients. Each client has a one-connection pool. Query events increment a counter without printing SQL or parameters. The wrapper rejects a root
query during its transaction callback and bounds per-case queries and transaction
duration. Coordinated competing writes use a second client. Serialization errors
are PostgreSQL conflicts mapped by Prisma to P2034; the proof does not construct
fake P2034 exceptions. Simultaneous admission uses barriers so both transactions
read before the first commits; the second retries with refreshed provider evidence.

Cases cover both TicketOrder parties, all three registration expiry columns,
phone-only registration, dirty answers on erased parents, same-event volunteer
profiles, catalog-only subjects, config and foreign-row preservation, actor logs,
legacy nested/key/plaintext receipts, unverified account exclusion, retries and
exhaustion, ownership transfer, stale claims, waiver insertion, new profiles,
post-commit insertion, dirty third verification, final receipt rollback, and stable
reruns. Restart cases discard the pass observation, disconnect its client, and
resume with stored rows and a new client or public invocation. The before-commit
case throws at the database callback boundary to force rollback. These are
controlled boundary failures, not an operating-system process-kill test.

The bookkeeping scan covers attributable process receipts and ledgers, including
JSON keys, and rejects the fixture's plaintext email, name, and phone. Ordinary
subject-actor audit payloads are checked for email and phone removal; arbitrary
name-only prose is outside the matcher contract. Config and unrelated actors'
rows are explicitly preserved. Completion proves a clean verification snapshot;
it does not prevent later product writes or delete data at external processors.

The separate coverage planner proof owns index plans, receipt-token size limits,
Unicode/locale parity, and ICU availability. This erasure proof does not replace
that proof or the independent per-field unit oracle. CI wiring is delivered on a
separate branch so this code change does not modify workflows.
