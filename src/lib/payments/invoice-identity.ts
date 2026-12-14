/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from 'zod';

const providerId = z.string().regex(/^in_[A-Za-z0-9_]+$/).max(255);
const identity = z.object({ id: providerId, metadata: z.record(z.string(), z.string()).optional() });
export function deliveredInvoiceIdentity(value: unknown) {
  return identity.safeParse(value);
}

/** Bound legacy invoices may omit metadata; recovery requires all three local identities. */
export function validateInvoiceIdentity(
  delivered: unknown,
  provider: unknown,
  local: { id: string; ticketOrderId: string; ticketOrder: { eventId: string; stripeInvoiceId: string | null } },
): 'provider_identity' | 'collection_method' | 'metadata_mismatch' | 'wrong_environment' | null {
  const incoming = identity.safeParse(delivered);
  const current = identity.extend({ metadata: z.preprocess(value => value === null ? undefined : value, identity.shape.metadata), collection_method: z.string(), livemode: z.boolean().optional() }).safeParse(provider);
  if (!incoming.success || !current.success) return 'provider_identity';
  if (current.data.id !== incoming.data.id) return 'provider_identity';
  if (current.data.collection_method !== 'send_invoice') return 'collection_method';
  if (current.data.livemode !== undefined && current.data.livemode !== Boolean(process.env.STRIPE_SECRET_KEY?.includes('_live_'))) return 'wrong_environment';
  const expected = { ticketInvoiceId: local.id, ticketOrderId: local.ticketOrderId, eventId: local.ticketOrder.eventId };
  const bound = local.ticketOrder.stripeInvoiceId === incoming.data.id;
  for (const metadata of [incoming.data.metadata, current.data.metadata]) {
    for (const [key, value] of Object.entries(expected)) {
      if ((!bound || metadata?.[key] !== undefined) && metadata?.[key] !== value) return 'metadata_mismatch';
    }
  }
  return null;
}
