/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const report = `${root}.settlement-mutation-result.json`;
const invoice = 'src/lib/payments/ticket-invoice.ts';
const identity = 'src/lib/payments/invoice-identity.ts';
const refund = 'src/lib/payments/rejected-payment-refund.ts';
const suite = 'tests/integration/invoice-settlement-foundation.integration.ts';
const cases = [
  ['capture receipt refunds', 'src/lib/payments/invoice-capture-refund.ts', 'const invoiceId = receipt[0].entityId;', 'return []; const invoiceId = receipt[0].entityId;', 'funded capture refund'],
  ['bounded capture skew', 'src/lib/payments/invoice-lifecycle.ts', 'Date.now() + 60_000', 'Date.now()', 'small future capture|capture clock boundary'],
  ['rejection reason', refund, 'invoiceRefundReason.parse(state.reason ?? subject.reason)', "'invoice_capture_rejected'", 'actual reason|invoice reason allowlist'],
  ['fresh failure deadline', refund, "state.stripeRefundId === refund.id && state.refundStatus === 'failed' && typeof state.retryAt === 'number'", "typeof state.retryAt === 'number'", 'transport recovery starts'],
  ['identity consumers', invoice, 'if (identityFailure)', 'if (false)', 'identity authority'],
  ['provider identity', identity, 'current.data.id !== incoming.data.id', 'false', 'identity authority'],
  ['collection method', identity, "current.data.collection_method !== 'send_invoice'", 'false', 'identity authority'],
  ['metadata identity', identity, "&& metadata?.[key] !== value", '&& false', 'identity authority'],
  ['environment', identity, "current.data.livemode !== undefined &&", 'false &&', 'identity authority'],
  ['paid history', invoice, "!['open', 'canceled'].includes(payment.status)", 'true', 'selects a covering'],
  ['uncollectible release', invoice, "invoice.status !== 'void'", "invoice.status !== 'void' && invoice.status !== 'uncollectible'", 'uncollectible then paid'],
  ['terminal binding', invoice, "order.stripeInvoiceId !== invoice.id", 'false', 'bound .* follows'],
  ['legacy receipt', invoice, '!payload.refundIdempotencyScope ||', 'false ||', 'historical successful audit'],
  ['manual mismatch', invoice, "return reconcile('invoice_amount_or_currency');", 'return;', 'durable manual review'],
  ['retry boundary', refund, 'Date.now() < state.retryAt', 'false', 'durable failed refunds'],
  ['retry exhaustion', refund, 'const retryLimit = 3', 'const retryLimit = 30', 'durable failed refunds'],
  ['capture deadline', refund, '(capturedAt + 7 * 86400)', '(capturedAt + 70 * 86400)', 'retry capture age'],
  ['capture key', refund, 'ticket-invoice-${session.id}-${paymentIntent}', 'ticket-invoice-${session.id}', 'distinct captures never'],
  ['pending read failure', refund, '!refund && state.stripeRefundId', 'false', 'a read failure|stale post-deadline'],
];

function run(pattern) {
  const result = spawnSync('npx', ['vitest', 'run', '--maxWorkers=2', '--config', 'vitest.integration.config.ts', suite, '-t', pattern, '--reporter=json', `--outputFile=${report}`], {
    cwd: root, encoding: 'utf8', env: { ...process.env, COS_REQUIRE_POSTGRES: '1' }, maxBuffer: 8 * 1024 * 1024,
  });
  const data = JSON.parse(readFileSync(report, 'utf8'));
  unlinkSync(report);
  if (result.signal || data.numRuntimeErrorTestSuites) throw new Error('Mutation proof had a runtime failure');
  return { code: result.status, failed: data.testResults.flatMap(row => row.assertionResults).filter(row => row.status === 'failed') };
}

const selected = process.argv[2] === undefined ? cases : cases.filter(row => row[0] === process.argv[2]);
if (!selected.length) throw new Error('Unknown settlement mutation');
if (run('.*').code !== 0) throw new Error('Mutation baseline failed');
for (const [name, path, before, after, pattern] of selected) {
  const original = readFileSync(`${root}${path}`, 'utf8');
  if (!original.includes(before)) throw new Error(`Mutation location is not unique: ${name}`);
  let result;
  try {
    let mutated = original.replaceAll(before, after);
    if (name === 'terminal binding') mutated = mutated.replace("if (local.ticketOrder.stripeInvoiceId !== invoice.id) return rejectEvidence('unbound_invoice');", '');
    writeFileSync(`${root}${path}`, mutated);
    result = run(pattern);
  } finally {
    writeFileSync(`${root}${path}`, original);
  }
  if (result.code === 0 || !result.failed.some(row => row.failureMessages.some(message => /AssertionError|expected|instead of resolving/i.test(message)))) throw new Error(`Mutation survived: ${name}: ${JSON.stringify(result)}`);
  if (name === 'identity consumers') for (const status of ['paid', 'void', 'uncollectible']) {
    if (!result.failed.some(row => row.fullName.includes(`signal: ${status} `))) throw new Error(`Consumer mutation survived: ${status}`);
  }
  console.log(`KILLED ${name}: ${result.failed.length} assertions`);
}
if (run('.*').code !== 0) throw new Error('Restored source failed');
console.log('All settlement mutations killed; restored source passed.');
