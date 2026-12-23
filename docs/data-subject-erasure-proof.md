# PostgreSQL erasure concurrency proof

The 24-case Vitest suite exercises the merged P5 orchestration, admission, pass,
and verification modules against committed migrations. It calls
`erasure-orchestration.ts` directly; activation of that module through the public
entry is separate work. Run the same integration configuration as CI:

```sh
npx prisma generate
COS_REQUIRE_POSTGRES=1 npx vitest run --config vitest.integration.config.ts --reporter=verbose
```

`tests/integration/data-subject-concurrency.integration.ts` is collected by the
existing integration job. No workflow or configuration change is required.
The shared `describeWithPostgres` harness owns a throwaway PostgreSQL server,
loopback port, database, migration deployment, and teardown. It does not use an
ambient database URL. PostgreSQL server binaries are required. The proof checks
applied migration names and checksums against the repository migration files.

The cases run in declaration order with a shared synthetic fixture so the final
case can inspect bookkeeping left by every timeline. Each run uses a unique
prefix. Cleanup deletes fixture rows in foreign-key order and service-generated
receipts linked to fixture requests, then checks for leftovers. Cleanup runs
after success and failure; cleanup or disconnect failures fail the suite.
Assertion differences and Prisma parameters are replaced with a fixed error and,
when available, the test's source line. Output reports migration fingerprint,
case titles and results, query and transaction counts, conflicts, and timings.
It does not print subject identifiers or keyed subject references.

Only the external identity-provider lookup methods are substituted. Prisma,
PostgreSQL, and service calls are real. Each proof client has a one-connection
pool. Query events increment a counter without printing SQL or parameters.
The wrapper rejects root-client queries during its transaction callback and
bounds per-case queries and transaction duration. Competing writes use a second
client. Serialization failures are real PostgreSQL conflicts mapped to P2034.
Simultaneous admissions use barriers to establish both snapshots before insert;
retries refresh provider evidence.

The admission timelines cover an unverified address claim followed by provider
verification and a refused second mailbox, the reverse/delayed address order,
simultaneous read-before-insert, same-address and verified-account exclusion,
and retry exhaustion. They inspect the actual persisted claim and unchanged
first-request evidence, prove rollback, and admit the second mailbox after the
first completes. The refreshed claim can be account-keyed while erasure scope
remains limited by the initial verified ownership.

The erasure timelines cover both TicketOrder parties and financial preservation,
registration expiry fields, retained phone-only rows and their answers, dirty
answers under erased parents, same-event volunteer profiles, catalog-only
subjects, shared configuration and foreign-row preservation, actor logs, legacy
receipts, unverified-account exclusion, serialization retry and exhaustion,
ownership transfer, stale claims, waiver insertion, new profiles, post-commit
insertion, dirty third verification, final receipt rollback, and stable reruns.
Restart cases discard observations, disconnect clients, and resume from stored
rows. The before-commit case throws at the database callback boundary.

The bookkeeping scan rejects plaintext fixture email, name, and phone in
attributable process receipts and ledgers, including JSON keys. Ordinary actor
logs are checked for email and phone removal; arbitrary name-only prose is
outside the matcher contract. Subject keys in the request ledger are product
claim state; proof telemetry does not copy them.

What is not proven: a provider link created after the transaction reads provider
ownership is external to PostgreSQL and cannot be serialized by its locks. This
suite does not prove that external window, OS process-kill recovery, public-entry
activation, external-processor deletion, or prevention of later product writes.
Completion proves a clean verification snapshot. The separate coverage planner
proof owns index plans, token-size limits, Unicode/locale parity, and ICU checks;
the per-field unit oracle remains independent.
