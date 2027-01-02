/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from 'vitest';
import { resolveFreshCurrentIdentity } from '@/lib/identity/fresh';

const h = vi.hoisted(() => ({ provider: vi.fn(), stale: vi.fn(), fresh: vi.fn() }));
vi.mock('@/lib/identity/provider', () => ({ getIdentityProvider: h.provider }));

it('fails closed without the fresh-profile capability instead of using cached resolution', async () => {
  h.stale.mockClear();
  h.provider.mockReturnValue({ isConfigured: () => true, resolveActor: h.stale });
  expect(await resolveFreshCurrentIdentity()).toEqual({ status: 'transient_error' });
  expect(h.stale).not.toHaveBeenCalled();
});

it('returns unconfigured before any profile lookup', async () => {
  h.fresh.mockClear();
  h.provider.mockReturnValue({ isConfigured: () => false, resolveFreshActor: h.fresh });
  expect(await resolveFreshCurrentIdentity()).toEqual({ status: 'unconfigured' });
  expect(h.fresh).not.toHaveBeenCalled();
});

it('uses the designated fresh resolver when configured', async () => {
  h.fresh.mockReset().mockResolvedValue({ status: 'unauthenticated' });
  h.provider.mockReturnValue({ isConfigured: () => true, resolveFreshActor: h.fresh });
  expect(await resolveFreshCurrentIdentity()).toEqual({ status: 'unauthenticated' });
  expect(h.fresh).toHaveBeenCalledTimes(1);
});
