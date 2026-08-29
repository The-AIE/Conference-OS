# Lane spec — #1706: expected idempotency-claim duplicate logs prisma:error

Worktree: `~/Code/cos-lane-1706-idem-noise` (branch `lane/1706-idem-claim-noise`, based on origin/main @ ab76dc57).
Work ONLY in this worktree. Do NOT commit, push, or touch any other checkout.

## Context (The-AIE/conference-os#1706)

`src/lib/idempotency.ts` implements the atomic claim: `prisma.idempotencyClaim.create()` where the (scope, idempotencyKey) unique-constraint violation (P2002) IS the designed "already claimed" signal — the code catches it and proceeds correctly. But the Prisma client is configured to log errors, so every duplicate delivery in production emits:

```
prisma:error Invalid `prisma.idempotencyClaim.create()` invocation:
Unique constraint failed on the fields: (`scope`, `idempotencyKey`)
```

at error level. Observed on Vercel 2026-08-29 during a legitimate webhook duplicate-delivery race — three error-level lines for correct behavior. This will trip log-based alerting.

## Required change

Make the claim-taken path silent at the Prisma-engine log level while preserving the claim semantics EXACTLY (atomic lock, canonical payload binding / requestHash 409, CLAIMED staleness reclaim, FAILED reclaim, COMPLETED replay-with-stored-result).

Preferred mechanism: replace the claim insert with a conflict-free write — `prisma.idempotencyClaim.createMany({ data: [...], skipDuplicates: true })` (ON CONFLICT DO NOTHING; count 0 ⇒ claim taken), then fetch the existing row with `findUnique` on the (scope, idempotencyKey) compound key to run the existing taken-path logic (payload-hash comparison, status branching). If `createMany`'s `skipDuplicates` skips on ANY unique constraint rather than specifically ours, verify the model has only the one compound unique (check `prisma/schema.prisma` — read-only) and note it. If this mechanism can't preserve some semantic (e.g. a transaction wrapping you find in the code), pick the closest alternative that keeps P2002 from reaching the Prisma logger and explain the choice.

Do NOT change the Prisma client's global log configuration — other P2002s elsewhere are real bugs and must keep logging.

## Tests
The file has an existing test suite (find with `rg -l "withIdempotency" tests/`). All existing tests MUST pass unmodified — they define the contract. Add one test asserting the duplicate-claim path performs no `create()` call that would raise P2002 (assert via the mock: duplicate goes through createMany/findUnique, or whatever mechanism you chose).

## Constraints
- `src/lib/idempotency.ts` only (plus its test file).
- Insertions-minimal; do not reformat; no new dependencies; no schema changes.

## Gates (from THIS worktree, report full output)
```
npm install
npx tsc --noEmit
npm run lint -- --quiet (or repo lint script)
npx vitest run <idempotency test file(s)>
```

## Report back
- Unified diff (`git diff`)
- Gate outputs verbatim tail
- Any semantic trade-off you had to make and why
