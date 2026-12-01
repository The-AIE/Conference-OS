/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Shared by Edge middleware and the existing rate-limit request/action adapters. */
export type ClientAddressRequest = {
  headers: { get(name: string): string | null };
  /** Only a transport-supplied socket, never a request header or body field. */
  socket?: { remoteAddress?: string };
};

function normalizeAddress(raw: string | null | undefined): string | null {
  const address = raw?.trim();
  if (!address) return null;
  if (/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(address)) {
    return address.split('.').every((part) => Number(part) <= 255) ? address : null;
  }
  // URL's IPv6 parser is available in Edge as well as Node. Reject ports, scopes,
  // lists and hostnames; return one canonical spelling for limiter buckets.
  if (!address.includes(':') || !/^[\da-f:.]+$/i.test(address)) return null;
  try {
    const normalized = new URL(`http://[${address}]`).hostname.slice(1, -1);
    const mapped = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/i.exec(normalized);
    if (!mapped) return normalized;
    const high = Number.parseInt(mapped[1], 16);
    const low = Number.parseInt(mapped[2], 16);
    return `${high >>> 8}.${high & 0xff}.${low >>> 8}.${low & 0xff}`;
  } catch {
    return null;
  }
}

/**
 * Vercel overwrites its platform header. Self-hosters must isolate the origin
 * and configure the exact number of proxies that append to X-Forwarded-For.
 * With no proxy, only a transport socket is authoritative. App Router exposes
 * no socket: an unavailable address stays null (one shared limiter bucket).
 */
export function trustedClientAddress(request: ClientAddressRequest): string | null {
  if (process.env.VERCEL === '1') {
    return normalizeAddress(request.headers.get('x-vercel-forwarded-for'));
  }
  const configured = process.env.TRUSTED_PROXY_HOPS?.trim() || '0';
  if (!/^(0|[1-9]\d*)$/.test(configured)) return null;
  const hops = Number(configured);
  if (!Number.isSafeInteger(hops)) return null;
  if (hops === 0) return normalizeAddress(request.socket?.remoteAddress);
  const chain = request.headers.get('x-forwarded-for')?.split(',') ?? [];
  if (chain.length < hops) return null;
  // Every trusted suffix entry must be an address; never fall back to a prefix.
  const trusted = chain.slice(-hops).map(normalizeAddress);
  return trusted.every((address) => address !== null) ? trusted[0] : null;
}
