/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Spend provider registry + sync helpers (#441).
 */

import type { SpendSnapshot } from '../attribution';
import { googleSpendProvider } from './google';
import { linkedInSpendProvider } from './linkedin';
import { metaSpendProvider } from './meta';
import { stubSpendProvider } from './stub';
import type {
  SpendFetchInput,
  SpendFetchResult,
  SpendProvider,
  SpendProviderId,
} from './types';

export type { SpendFetchInput, SpendFetchResult, SpendProvider, SpendProviderId };
export { buildManualSpendSnapshots } from './stub';

const PROVIDERS: SpendProvider[] = [
  metaSpendProvider,
  googleSpendProvider,
  linkedInSpendProvider,
  stubSpendProvider,
];

export function listSpendProviders(): SpendProvider[] {
  return [...PROVIDERS];
}

export function getSpendProvider(id: SpendProviderId): SpendProvider | null {
  return PROVIDERS.find((p) => p.id === id) ?? null;
}

/**
 * Pull performance from all providers. Never throws on individual provider
 * failure — degraded results are collected so registration attribution still
 * surfaces when spend APIs fail.
 */
export async function fetchAllChannelPerformance(
  input: SpendFetchInput,
): Promise<{
  results: SpendFetchResult[];
  snapshots: SpendSnapshot[];
  degradedProviders: Array<{ provider: SpendProviderId; reason?: string }>;
}> {
  const results: SpendFetchResult[] = [];
  const snapshots: SpendSnapshot[] = [];
  const degradedProviders: Array<{ provider: SpendProviderId; reason?: string }> =
    [];

  for (const provider of PROVIDERS) {
    // Skip the stub when any real channel provider is present — stub is only
    // a fallback documentation path, not a second data source.
    if (provider.id === 'stub') continue;
    try {
      const result = await provider.fetchPerformance(input);
      results.push(result);
      snapshots.push(...result.snapshots);
      if (result.degraded) {
        degradedProviders.push({
          provider: result.provider,
          reason: result.reason,
        });
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unknown spend provider error';
      results.push({
        provider: provider.id,
        channel: provider.channel,
        degraded: true,
        reason: message,
        snapshots: [],
      });
      degradedProviders.push({ provider: provider.id, reason: message });
    }
  }

  if (snapshots.length === 0 && results.length === 0) {
    const stub = await stubSpendProvider.fetchPerformance(input);
    results.push(stub);
    degradedProviders.push({ provider: 'stub', reason: stub.reason });
  }

  return { results, snapshots, degradedProviders };
}
