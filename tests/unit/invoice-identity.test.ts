/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from 'vitest';
import { deliveredInvoiceIdentity, validateInvoiceIdentity } from '@/lib/payments/invoice-identity';

const local = { id: 'invoice', ticketOrderId: 'order', ticketOrder: { eventId: 'event', stripeInvoiceId: 'in_fixture' as string | null } };
const metadata = { ticketInvoiceId: 'invoice', ticketOrderId: 'order', eventId: 'event' };
const delivered = { id: 'in_fixture', metadata };
const provider = { ...delivered, collection_method: 'send_invoice', livemode: false };
afterEach(() => vi.unstubAllEnvs());

it.each([null, {}, { id: '' }, { id: 'in_private@example.com' }, { id: 'in_ok', metadata: { eventId: 1 } }])('malformed identity fails before lookup: %j', value => {
  expect(deliveredInvoiceIdentity(value).success).toBe(false);
});

it('bound legacy metadata may be absent; recovery needs complete matching metadata on both objects', () => {
  vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic');
  expect(validateInvoiceIdentity({ id: delivered.id }, { ...provider, metadata: undefined }, local)).toBeNull();
  expect(validateInvoiceIdentity({ id: delivered.id }, { ...provider, metadata: null }, local)).toBeNull();
  const unbound = { ...local, ticketOrder: { ...local.ticketOrder, stripeInvoiceId: null } };
  expect(validateInvoiceIdentity(delivered, provider, unbound)).toBeNull();
  for (const missing of [null, undefined]) {
    expect(validateInvoiceIdentity(delivered, { ...provider, metadata: missing }, unbound)).toBe('metadata_mismatch');
  }
  expect(validateInvoiceIdentity({ id: delivered.id }, provider, unbound)).toBe('metadata_mismatch');
  for (const key of Object.keys(metadata)) {
    const partial = { ...metadata }; Reflect.deleteProperty(partial, key);
    expect(validateInvoiceIdentity({ ...delivered, metadata: partial }, provider, unbound)).toBe('metadata_mismatch');
    expect(validateInvoiceIdentity(delivered, { ...provider, metadata: partial }, unbound)).toBe('metadata_mismatch');
  }
});

it.each(['ticketInvoiceId', 'ticketOrderId', 'eventId'])('both sources must match the local %s', key => {
  vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic');
  expect(validateInvoiceIdentity({ ...delivered, metadata: { ...metadata, [key]: 'other' } }, provider, local)).toBe('metadata_mismatch');
  expect(validateInvoiceIdentity(delivered, { ...provider, metadata: { ...metadata, [key]: 'other' } }, local)).toBe('metadata_mismatch');
});

it('requires exact provider identity, invoice collection and current environment', () => {
  vi.stubEnv('STRIPE_SECRET_KEY', 'synthetic');
  expect(validateInvoiceIdentity(delivered, { ...provider, id: 'in_other' }, local)).toBe('provider_identity');
  expect(validateInvoiceIdentity(delivered, { ...provider, collection_method: 'charge_automatically' }, local)).toBe('collection_method');
  expect(validateInvoiceIdentity(delivered, { ...provider, livemode: true }, local)).toBe('wrong_environment');
  expect(validateInvoiceIdentity(delivered, provider, local)).toBeNull();
});

it.each([null, undefined, metadata])('delivered nullable metadata follows bound identity: %j', value => { expect(deliveredInvoiceIdentity({ id: delivered.id, metadata: value }).success).toBe(true); expect(validateInvoiceIdentity({ id: delivered.id, metadata: value }, provider, local)).toBeNull(); });
