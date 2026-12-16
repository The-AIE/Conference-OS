/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// Run sequentially in a disposable checkout; restore each file even when a proof fails.
const service = 'src/lib/services/sponsorship.ts';
const mapper = 'src/lib/services/sponsorship-action-result.ts';
const fields = 'src/lib/bounded-error-fields.ts';
const suites = ['sponsorship-public-outcomes', 'sponsor-public-rejections', 'sponsorship-action-privacy', 'retry-action-privacy', 'serializable-write-results', 'task-collab-authz', 'delete-event-attachment-cleanup'];
const run = () => spawnSync('npx', ['vitest', 'run', '--maxWorkers=2', ...suites.map(name => `tests/unit/${name}.test.ts`)], { encoding: 'utf8', timeout: 60_000 });
const replace = (source, from, to) => { assert.ok(source.includes(from), `Missing mutation anchor: ${from}`); return source.replaceAll(from, to); };
const mutations = [
  ...['tierAssigned', 'boothAssigned', 'existingBooth', 'boothAllowance', 'boothReserved', 'boothTaken', 'addonUnavailable', 'addonSoldOut', 'addonPurchased', 'tierCapacity', 'sponsorPresent', 'offerAllowance'].map(key => [key, service, s => replace(s, `sponsorshipPublicError.${key}`, '(() => new Error("private"))')]),
  ['canonical retry class', 'src/lib/prisma-retry.ts', s => replace(s, 'throw appError("ERR_API_006");', 'throw new Error("Request conflicts with current resource state");')],
  ['canonical action mapping', mapper, s => replace(s, "error.code === 'ERR_API_006'", "error.code === 'ERR_API_005'")],
  ['unique race mapping', 'src/lib/services/sponsorship-public-errors.ts', s => replace(s, "error.code === 'P2002'", "error.code === 'P2999'")],
  ['non-retrying transaction mapping', 'src/lib/services/sponsorship-public-errors.ts', s => replace(s, 'if (isPrismaSerializationConflict(error))', 'if (false)')],
  ['event identifiers', 'src/app/(admin)/organizer/events/[slug]/settings/actions/lifecycle.ts', s => replace(s, "{ name: 'UnrelatedForeignKeyPreventsDeletion', code: 'ERR_DB_002' }", "{ name: 'UnrelatedForeignKeyPreventsDeletion', code: 'ERR_DB_002', eventId }")],
  ...[['mention', 'Task note mention fan-out failed (note already saved):', 'note.id'], ['note', 'Task note activity record lost (note already saved, no retry queue exists):', 'note.id'], ['attachment', 'Task attachment-removed activity record lost (attachment already deleted, no retry queue exists):', 'attachment.id']].map(([name, marker, id]) => [name + ' identifiers', 'src/app/(admin)/organizer/events/[slug]/projects/task-collab-actions.ts', s => replace(s, `log.error('${marker}', undefined, boundedErrorFields(error));`, `log.error('${marker}', undefined, { ...boundedErrorFields(error), subjectId: ${id} });`)]),
  ['generic fallback', mapper, s => replace(s, "error: 'Something went wrong'", "error: error instanceof Error ? error.message : 'private'")],
  ['Prisma lookalikes', mapper, s => replace(s, 'error instanceof Prisma.PrismaClientKnownRequestError ? mapDatabaseError(error) : null', 'mapDatabaseError(error)')],
  ['bounded classification', fields, s => replace(s, "const code = ['P1001'", "const code = ['P2999'")],
  ['identifier-free log', fields, s => replace(s, "return { name: error instanceof Error ? 'Error' : 'Unknown', code: 'UNKNOWN' };", "return { name: error instanceof Error ? 'Error' : 'Unknown', code: 'UNKNOWN', payload: error };")],
  ['action logging wiring', 'src/app/(admin)/organizer/events/[slug]/projects/actions.ts', s => replace(s, "log.error('createProjectAction failed:', undefined, boundedErrorFields(error));", "log.error('createProjectAction failed:');")],
  ['retired branch removed', mapper, s => replace(s, 'if (error instanceof BoothRetiredError)', 'if (false)')],
  ['retired branch recursive', mapper, s => replace(replace(s, 'AppError, mapDatabaseError', 'AppError, appError, mapDatabaseError'), 'return { success: false, error: BOOTH_RETIRED_ERROR_MESSAGE };', "return sponsorshipActionFailure(appError('ERR_API_001', { message: BOOTH_RETIRED_ERROR_MESSAGE }));")],
];
const baseline = run();
assert.equal(baseline.status, 0, baseline.stdout + baseline.stderr);
for (const [name, path, mutate] of mutations) {
  const original = readFileSync(path, 'utf8');
  try {
    writeFileSync(path, mutate(original));
    const result = run(), output = result.stdout + result.stderr;
    assert.notEqual(result.status, 0, `${name}: survived`);
    assert.equal(result.signal, null, `${name}: process failure is not a kill`);
    assert.match(output, /AssertionError/, `${name}: must fail an assertion, not loading or syntax\n${output}`);
    process.stdout.write(`KILLED ${name}\n`);
  } finally { writeFileSync(path, original); }
}
process.stdout.write(`${mutations.length}/${mutations.length} isolated mutations killed\n`);
