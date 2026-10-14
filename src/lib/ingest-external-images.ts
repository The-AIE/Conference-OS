/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1106 — re-host externally hosted install imagery (and slide decks) onto
 * the install's own UploadThing storage.
 *
 * A portable install is database + install-owned storage. URL columns that
 * still point at a third-party host (the legacy `allthingsai-org.vercel.app`
 * project, the dying Vercel Blob store, a random CDN) are a portability
 * risk: a DB dump of those rows would render broken images.
 *
 * This module is the job. The CLI entry is `scripts/ingest-external-images.mjs`.
 *
 * Standing rules:
 * - Default is dry-run (report only; no fetch, no upload, no writes).
 * - Live mode downloads, uploads, then rewrites the column with a
 *   compare-and-swap `updateMany` ONLY after the new UploadThing URL is
 *   confirmed durable.
 * - The source object is never deleted. Interrupt-safe: a crash mid-row
 *   leaves the original URL in place.
 * - Already-migrated (this install's UploadThing app) rows are a no-op
 *   on re-run. Foreign `*.ufs.sh` apps are treated as external.
 * - SSRF: non-http(s), credentials, localhost/internal names, IP literals,
 *   and DNS results in private/link-local ranges are rejected BEFORE fetch.
 *   The TCP connection is pinned to the validated addresses so a later
 *   DNS answer cannot rebind the socket.
 */

import { promises as dns } from 'node:dns';
import { realpathSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Prisma, PrismaClient } from '@prisma/client';
import { verifyKey } from '@uploadthing/shared';
import * as Micro from 'effect/Micro';
import { Agent } from 'undici';
import { UTApi, UTFile } from 'uploadthing/server';
import { isProductionDatabaseHost } from '@/lib/database-url';
import {
  EVENT_IMAGE_BANNER_HERO_MAX_BYTES,
  isAllowedEventImageContentType,
} from '@/lib/event-image-upload';
import { createLogger } from '@/lib/logger';
import { createPrismaClient } from '@/lib/prisma-factory';
import {
  PROJECT_ATTACHMENT_MAX_BYTES,
  isAllowedAttachmentContentType,
  isAllowedUploadThingUrl,
} from '@/lib/project-collab-core';

const log = createLogger('ingest-external-images');

export const FETCH_TIMEOUT_MS = 20_000;
export const MAX_REDIRECTS = 3;
export const IMAGE_MAX_BYTES = EVENT_IMAGE_BANNER_HERO_MAX_BYTES;
export const SLIDES_MAX_BYTES = PROJECT_ATTACHMENT_MAX_BYTES;

export type AssetKind = 'image' | 'slides';

export type AssetSource = {
  table: string;
  column: string;
  kind: AssetKind;
};

/**
 * Install-owned imagery + slide-deck URL columns. Speakers/sponsors/events
 * are the #1106 list; Session.speakerPhoto is the denormalized twin of
 * SessionSpeaker.imageUrl; EventAttendeeOrganization is the public org
 * marquee; Session/CfpSubmission slide columns cover #1101 item 3 (the
 * dying Vercel Blob store).
 */
export const ASSET_SOURCES: readonly AssetSource[] = [
  { table: 'SessionSpeaker', column: 'imageUrl', kind: 'image' },
  { table: 'Session', column: 'speakerPhoto', kind: 'image' },
  { table: 'Session', column: 'slidesUrl', kind: 'slides' },
  { table: 'Session', column: 'slidesBaseUrl', kind: 'slides' },
  { table: 'Sponsor', column: 'logoUrl', kind: 'image' },
  { table: 'EventSponsor', column: 'logoUrl', kind: 'image' },
  { table: 'Event', column: 'bannerUrl', kind: 'image' },
  { table: 'Event', column: 'logoUrl', kind: 'image' },
  { table: 'Organization', column: 'logoUrl', kind: 'image' },
  { table: 'EventAttendeeOrganization', column: 'logoUrl', kind: 'image' },
  { table: 'EventPageConfig', column: 'logoUrl', kind: 'image' },
  { table: 'EventPageConfig', column: 'heroImageUrl', kind: 'image' },
  { table: 'CfpSubmission', column: 'photoUrl', kind: 'image' },
  { table: 'CfpSubmission', column: 'slidesUrl', kind: 'slides' },
];

export type ListedAsset = AssetSource & {
  id: string;
  url: string;
};

export type DbAdapter = {
  listAll(): Promise<ListedAsset[]>;
  /**
   * Rewrite `column` to `toUrl` for `id` only if the current value still
   * equals `fromUrl`. Returns whether a row was written. Never nulls the
   * column; a mismatch (concurrent edit) is a no-op.
   */
  rewriteUrl(args: {
    table: string;
    column: string;
    id: string;
    fromUrl: string;
    toUrl: string;
  }): Promise<boolean>;
};

export type LookupFn = (hostname: string) => Promise<string[]>;

export type UploadFileFn = (input: {
  bytes: Uint8Array;
  filename: string;
  contentType: string;
}) => Promise<{ url: string }>;

export type IngestDeps = {
  fetch: typeof globalThis.fetch;
  lookup: LookupFn;
  uploadFile: UploadFileFn;
  /**
   * This install's UploadThing app id. `null` means unverifiable (treat
   * every UploadThing URL as external). Omitted → read from env/token.
   */
  uploadThingAppId?: string | null;
};

export type ValidatedRemoteUrl = {
  url: URL;
  addresses: string[];
};

export type PinnedDnsRecord = { address: string; family: 4 | 6 };

export type UrlClassification =
  | { kind: 'empty' }
  | { kind: 'relative'; path: string }
  | { kind: 'install-owned'; host: string; url: string }
  | { kind: 'external'; host: string; url: string }
  | { kind: 'unsafe'; host: string | null; url: string; reason: string };

export type HostTableCount = {
  host: string;
  table: string;
  column: string;
  count: number;
};

export type RowFailure = {
  table: string;
  column: string;
  id: string;
  url: string;
  error: string;
};

export type IngestReport = {
  dryRun: boolean;
  scanned: number;
  installOwned: number;
  relative: number;
  empty: number;
  external: number;
  unsafe: number;
  byHostAndTable: HostTableCount[];
  migrated: number;
  skippedUnchanged: number;
  failed: RowFailure[];
};

export class UnsafeRemoteUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeRemoteUrlError';
  }
}

const PRIVATE_V4 = new BlockList();
PRIVATE_V4.addSubnet('0.0.0.0', 8, 'ipv4');
PRIVATE_V4.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE_V4.addSubnet('100.64.0.0', 10, 'ipv4');
PRIVATE_V4.addSubnet('127.0.0.0', 8, 'ipv4');
PRIVATE_V4.addSubnet('169.254.0.0', 16, 'ipv4');
PRIVATE_V4.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE_V4.addSubnet('192.0.0.0', 24, 'ipv4');
PRIVATE_V4.addSubnet('192.0.2.0', 24, 'ipv4');
PRIVATE_V4.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE_V4.addSubnet('198.18.0.0', 15, 'ipv4');
PRIVATE_V4.addSubnet('198.51.100.0', 24, 'ipv4');
PRIVATE_V4.addSubnet('203.0.113.0', 24, 'ipv4');
PRIVATE_V4.addSubnet('224.0.0.0', 4, 'ipv4');
PRIVATE_V4.addSubnet('240.0.0.0', 4, 'ipv4');

const PRIVATE_V6 = new BlockList();
PRIVATE_V6.addAddress('::', 'ipv6');
PRIVATE_V6.addAddress('::1', 'ipv6');
PRIVATE_V6.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_V6.addSubnet('fe80::', 10, 'ipv6');
PRIVATE_V6.addSubnet('ff00::', 8, 'ipv6');
PRIVATE_V6.addSubnet('2001:db8::', 32, 'ipv6');
// Deprecated/special-use/transition ranges that can embed or route to a
// private/link-local/metadata destination and are not caught by the mapped
// (::ffff:0:0/96) IPv4 decode above — blocked outright rather than trying
// to extract-and-recheck an embedded IPv4, since every address in these
// ranges is itself out of bounds for a public asset fetch.
PRIVATE_V6.addSubnet('fec0::', 10, 'ipv6'); // deprecated site-local
PRIVATE_V6.addSubnet('::', 96, 'ipv6'); // deprecated IPv4-compatible (::a.b.c.d)
PRIVATE_V6.addSubnet('64:ff9b::', 96, 'ipv6'); // NAT64 well-known prefix (RFC 6052)
PRIVATE_V6.addSubnet('64:ff9b:1::', 48, 'ipv6'); // NAT64 local-use prefix (RFC 8215)
PRIVATE_V6.addSubnet('2002::', 16, 'ipv6'); // 6to4 (RFC 3056)

const FORBIDDEN_NAME_SUFFIXES = ['localhost', 'local', 'internal', 'home.arpa'];
const IPV4_CANDIDATE_RE =
  /^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,3}$/iu;

const dispatcherPins = new WeakMap<object, readonly string[]>();

function stripZoneId(ip: string): string {
  const pct = ip.indexOf('%');
  return pct === -1 ? ip : ip.slice(0, pct);
}

/**
 * Expand an IPv6 literal into eight 16-bit groups. Returns null if the
 * literal is not a well-formed IPv6 address. Accepts mixed dotted-IPv4
 * tails (`::ffff:127.0.0.1`) so mapped addresses can be decoded.
 */
export function parseIpv6Groups(ip: string): number[] | null {
  let s = stripZoneId(ip.trim().toLowerCase());
  if (s.startsWith('[') && s.endsWith(']')) {
    s = s.slice(1, -1);
  }
  if (!s) return null;
  const lastColon = s.lastIndexOf(':');
  const last = lastColon >= 0 ? s.slice(lastColon + 1) : s;
  if (isIP(last) === 4) {
    const octets = last.split('.').map((part) => Number(part));
    if (
      octets.length !== 4 ||
      octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
    ) {
      return null;
    }
    const [a, b, c, d] = octets as [number, number, number, number];
    s = `${s.slice(0, lastColon)}:${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  if (s.includes(':::')) return null;
  const sides = s.split('::');
  if (sides.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const out: number[] = [];
    for (const group of side.split(':')) {
      if (!/^[0-9a-f]{1,4}$/u.test(group)) return null;
      out.push(parseInt(group, 16));
    }
    return out;
  };
  if (sides.length === 1) {
    const groups = parseSide(sides[0] ?? '');
    return groups && groups.length === 8 ? groups : null;
  }
  const left = parseSide(sides[0] ?? '');
  const right = parseSide(sides[1] ?? '');
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

/**
 * If `ip` is an IPv4-mapped IPv6 address (`::ffff:0:0/96`), return the
 * embedded IPv4 string. Handles both dotted (`::ffff:127.0.0.1`) and
 * hexadecimal (`::ffff:7f00:1`) mapped forms.
 */
export function ipv4FromMappedIpv6(ip: string): string | null {
  const groups = parseIpv6Groups(ip);
  if (!groups) return null;
  const mapped =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff;
  if (!mapped) return null;
  const hi = groups[6] ?? 0;
  const lo = groups[7] ?? 0;
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isBlockedIpAddress(address: string): boolean {
  let ip = address.trim().toLowerCase();
  if (!ip) return true;
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }
  ip = stripZoneId(ip);
  const mapped = ipv4FromMappedIpv6(ip);
  if (mapped) return isBlockedIpAddress(mapped);
  const version = isIP(ip);
  if (version === 4) return PRIVATE_V4.check(ip, 'ipv4');
  if (version === 6) return PRIVATE_V6.check(ip, 'ipv6');
  return true;
}

function isIpLiteralHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) !== 0) return true;
  if (host.includes(':')) return true;
  return IPV4_CANDIDATE_RE.test(host);
}

function isForbiddenDnsName(hostname: string): boolean {
  const host = hostname.replace(/\.$/u, '').toLowerCase();
  if (!host) return true;
  if (
    FORBIDDEN_NAME_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    )
  ) {
    return true;
  }
  const labels = host.split('.');
  if (labels.length < 2) return true;
  const isDnsName =
    host.length <= 253 &&
    labels.every((part) =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(part)
    );
  return !isDnsName;
}

/**
 * Parse and reject SSRF-shaped URLs without performing DNS or fetch.
 * Public DNS hostnames pass; IP literals, localhost, and non-http(s)
 * schemes fail closed.
 */
export function parseFetchableUrl(raw: string): URL {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new UnsafeRemoteUrlError('URL is empty');
  }
  if (/[\s\u0000-\u001f\u007f-\u009f]/u.test(trimmed)) {
    throw new UnsafeRemoteUrlError('URL contains whitespace or control characters');
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new UnsafeRemoteUrlError('URL is not a valid absolute address');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeRemoteUrlError(
      `URL scheme '${url.protocol}' is not http(s)`
    );
  }
  if (url.username || url.password) {
    throw new UnsafeRemoteUrlError('URL must not contain credentials');
  }
  const hostname = url.hostname.replace(/\.$/u, '').toLowerCase();
  if (!hostname) {
    throw new UnsafeRemoteUrlError('URL has no hostname');
  }
  if (isIpLiteralHostname(hostname) || isForbiddenDnsName(hostname)) {
    throw new UnsafeRemoteUrlError(
      `hostname '${hostname}' is not a public DNS name`
    );
  }
  url.hostname = hostname;
  return url;
}

/**
 * Full pre-fetch SSRF gate: parse, then resolve DNS, then reject if any
 * address is private/link-local/loopback. Returns the URL plus the
 * validated addresses so the caller can pin the TCP connection to them.
 * Callers MUST invoke this before `deps.fetch`. Tests assert fetch is not
 * called when this throws.
 */
export type AssertSafeRemoteUrlOptions = {
  /**
   * Reject every non-https URL before DNS. The ingest job still allows
   * http: when this is omitted. `upload_event_image` sets it.
   */
  httpsOnly?: boolean;
};

export async function assertSafeRemoteUrl(
  raw: string,
  lookup: LookupFn,
  options?: AssertSafeRemoteUrlOptions
): Promise<ValidatedRemoteUrl> {
  const url = parseFetchableUrl(raw);
  if (options?.httpsOnly && url.protocol !== 'https:') {
    throw new UnsafeRemoteUrlError(
      `URL scheme '${url.protocol}' is not https`
    );
  }
  let addresses: string[];
  try {
    addresses = await lookup(url.hostname);
  } catch (error) {
    throw new UnsafeRemoteUrlError(
      `DNS lookup failed for '${url.hostname}': ${
        error instanceof Error ? error.message : 'unknown error'
      }`
    );
  }
  if (!addresses || addresses.length === 0) {
    throw new UnsafeRemoteUrlError(
      `DNS lookup for '${url.hostname}' returned no addresses`
    );
  }
  for (const address of addresses) {
    if (isBlockedIpAddress(address)) {
      throw new UnsafeRemoteUrlError(
        `hostname '${url.hostname}' resolved to blocked address ${address}`
      );
    }
  }
  return { url, addresses: [...addresses] };
}

/**
 * Connection-time DNS lookup that always returns `addresses` and never
 * re-queries a resolver. This is what undici's `Agent` `connect.lookup`
 * uses so a low-TTL rebinding answer cannot change the socket.
 */
export function createPinnedDnsLookup(
  addresses: readonly string[]
): LookupFunction {
  const records: PinnedDnsRecord[] = addresses.map((address) => {
    const family = isIP(address);
    if (family !== 4 && family !== 6) {
      throw new Error(`pinned address '${address}' is not a valid IP`);
    }
    return { address, family };
  });
  if (records.length === 0) {
    throw new Error('pinned DNS lookup requires at least one address');
  }
  return (_hostname, options, callback) => {
    const opts =
      typeof options === 'object' && options !== null
        ? (options as { all?: boolean; family?: number })
        : {};
    const cb = (
      typeof options === 'function' ? options : callback
    ) as
      | ((
          err: NodeJS.ErrnoException | null,
          address: string | PinnedDnsRecord[],
          family?: number
        ) => void)
      | undefined;
    if (!cb) return;
    if (opts.all) {
      cb(null, records);
      return;
    }
    const wanted = opts.family;
    const chosen =
      wanted === 4 || wanted === 6
        ? records.find((row) => row.family === wanted)
        : records[0];
    if (!chosen) {
      const err = new Error(
        `ENODATA pinned lookup has no IPv${wanted} address`
      ) as NodeJS.ErrnoException;
      err.code = 'ENODATA';
      cb(err, '', 0);
      return;
    }
    cb(null, chosen.address, chosen.family);
  };
}

export function createPinnedDispatcher(addresses: readonly string[]): Agent {
  const agent = new Agent({
    connect: {
      lookup: createPinnedDnsLookup(addresses),
    },
  });
  dispatcherPins.set(agent, [...addresses]);
  return agent;
}

export function pinnedAddressesOf(
  dispatcher: unknown
): readonly string[] | undefined {
  if (!dispatcher || typeof dispatcher !== 'object') return undefined;
  return dispatcherPins.get(dispatcher);
}

/**
 * Decode this install's UploadThing app id from `UPLOADTHING_TOKEN`
 * (base64 JSON `{ apiKey, appId, regions }`). Falls back to
 * `UPLOADTHING_APP_ID`. Returns null when unverifiable.
 */
/**
 * UPLOADTHING_TOKEN is a base64-encoded JSON object documented as
 * `{ apiKey: string, appId: string, regions: string[] }`
 * (https://docs.uploadthing.com/v7). Require the complete structure, not
 * just a truthy `appId` -- a malformed or partial token (e.g. a
 * hand-crafted `{"appId":"foreign"}` with no apiKey/regions) must not be
 * trusted to establish install ownership, since that would let the ingest
 * job classify a foreign app's URL as "install-owned" and silently skip
 * re-hosting it (or, on --live, skip ever exercising real credentials).
 */
function isWellFormedUploadThingToken(value: unknown): value is {
  apiKey: string;
  appId: string;
  regions: string[];
} {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (typeof v.apiKey !== 'string' || !v.apiKey.trim()) return false;
  if (typeof v.appId !== 'string' || !v.appId.trim()) return false;
  if (!Array.isArray(v.regions) || v.regions.length === 0) return false;
  if (!v.regions.every((r) => typeof r === 'string' && r.trim())) return false;
  return true;
}

export function getUploadThingAppId(
  env: Record<string, string | undefined> = process.env
): string | null {
  const token = env.UPLOADTHING_TOKEN?.trim();
  if (token) {
    // A PRESENT token is the authoritative source. If it fails to decode or
    // doesn't match the full documented structure, that is a configuration
    // error to fail closed on -- not a signal to fall back to a possibly
    // stale/unrelated UPLOADTHING_APP_ID, which would let a malformed token
    // plus a leftover env var establish false ownership of a foreign URL.
    try {
      const parsed: unknown = JSON.parse(
        Buffer.from(token, 'base64').toString('utf8')
      );
      if (isWellFormedUploadThingToken(parsed)) {
        return parsed.appId.trim();
      }
    } catch {
      // fall through to the null return below
    }
    return null;
  }
  const fromEnv = env.UPLOADTHING_APP_ID?.trim();
  return fromEnv || null;
}

function uploadThingFileKey(url: URL): string | null {
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[0] === 'f' && parts[1]) return parts[1];
  if (parts[0] === 'a' && parts[2]) return parts[2];
  return null;
}

function fileKeyBelongsToApp(key: string, appId: string): boolean {
  try {
    return Boolean(Micro.runSync(verifyKey(key, appId)));
  } catch {
    return false;
  }
}

/**
 * True only when `raw` is hosted by *this* install's UploadThing app.
 * `isAllowedUploadThingUrl` is a provider-host/spoof guard (any `*.ufs.sh`);
 * this check is the portability one. Foreign or unverifiable UT URLs
 * return false so the ingest job will re-host them.
 */
export function isInstallOwnedUploadThingUrl(
  raw: string,
  appId: string | null = getUploadThingAppId()
): boolean {
  if (!isAllowedUploadThingUrl(raw) || !appId) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  const id = appId.trim().toLowerCase();
  if (!id) return false;
  const parts = url.pathname.split('/').filter(Boolean);
  if (host.endsWith('.ufs.sh')) {
    return host === `${id}.ufs.sh`;
  }
  if (host === 'ufs.sh') {
    return parts[0] === 'f' && (parts[1]?.toLowerCase() ?? '') === id;
  }
  if (parts[0] === 'a' && (parts[1]?.toLowerCase() ?? '') === id) {
    return true;
  }
  const key = uploadThingFileKey(url);
  if (!key) return false;
  return fileKeyBelongsToApp(key, appId.trim());
}

export function classifyAssetUrl(
  raw: string | null | undefined,
  appId: string | null = getUploadThingAppId()
): UrlClassification {
  if (raw == null) return { kind: 'empty' };
  const trimmed = raw.trim();
  if (!trimmed) return { kind: 'empty' };
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return { kind: 'relative', path: trimmed };
  }
  try {
    const url = parseFetchableUrl(trimmed);
    const host = url.hostname;
    if (isInstallOwnedUploadThingUrl(url.href, appId)) {
      return { kind: 'install-owned', host, url: url.href };
    }
    return { kind: 'external', host, url: url.href };
  } catch (error) {
    let host: string | null = null;
    try {
      host = new URL(trimmed).hostname.toLowerCase() || null;
    } catch {
      host = null;
    }
    return {
      kind: 'unsafe',
      host,
      url: trimmed,
      reason:
        error instanceof Error ? error.message : 'URL failed safety checks',
    };
  }
}

export async function defaultLookup(hostname: string): Promise<string[]> {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((row) => row.address);
}

function maxBytesForKind(kind: AssetKind): number {
  return kind === 'slides' ? SLIDES_MAX_BYTES : IMAGE_MAX_BYTES;
}

function headerContentType(value: string | null): string {
  if (!value) return '';
  return value.split(';')[0]?.trim().toLowerCase() ?? '';
}

function sniffContentType(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return 'image/gif';
  }
  if (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  ) {
    return 'application/pdf';
  }
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    // Real ZIP record signatures: local file header (03 04), empty archive
    // (05 06), or spanned archive (07 08). A bare 2-byte 'PK' prefix (the
    // prior check) matches any garbage starting with those two bytes --
    // round-4 review found this let a "PKnot-a-zip" body pass as a
    // verified ZIP.
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08))
  ) {
    return 'application/zip';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1
  ) {
    // OLE/Compound File Binary signature -- the legacy container format
    // used by pre-OOXML .ppt/.doc/.xls. Not a real IANA content type;
    // exists only so resolveContentType can confirm a declared legacy
    // application/vnd.ms-powerpoint header against real bytes, the same
    // way application/zip confirms a declared .pptx header.
    return 'application/x-ole-storage';
  }
  return null;
}

function extensionForContentType(contentType: string): string | null {
  switch (contentType) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'application/pdf':
      return 'pdf';
    case 'application/vnd.openxmlformats-officedocument.presentationml.presentation':
      return 'pptx';
    case 'application/vnd.ms-powerpoint':
      return 'ppt';
    default:
      return null;
  }
}

function filenameFromUrl(url: string, contentType: string): string {
  let base = 'asset';
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop();
    if (last) base = last;
  } catch {
    // keep default
  }
  const sanitized =
    base.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) ||
    'asset';
  const ext = extensionForContentType(contentType);
  if (ext && !sanitized.toLowerCase().endsWith(`.${ext}`)) {
    return `${sanitized}.${ext}`;
  }
  return sanitized;
}

/**
 * Strip the query string and fragment before a URL can reach a diagnostic
 * (a thrown error message, a failure report entry, `--json` output). Signed
 * CDN URLs commonly carry access tokens in query params -- the full URL is
 * used for the actual fetch, but a failed ingest must not place it into
 * terminal, CI, or retained job logs.
 */
function redactUrlForDisplay(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.search = '';
    parsed.hash = '';
    parsed.username = '';
    parsed.password = '';
    return parsed.href;
  } catch {
    // Not well-formed enough for the URL parser (round-4 review's example:
    // an invalid host like https://[bad]/deck?token=SECRET) -- still strip
    // anything that looks like embedded credentials or a query/fragment
    // before it reaches a diagnostic, rather than passing the raw string
    // through unredacted.
    return url
      .replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@]*@/, '$1')
      .replace(/[?#].*$/, '');
  }
}

function pathnameOf(url: string): string {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return '';
  }
}

function resolveContentType(args: {
  kind: AssetKind;
  headerType: string;
  sniffed: string | null;
  url: string;
}): string {
  const { kind, headerType, sniffed, url } = args;
  if (kind === 'image') {
    if (sniffed === 'image/gif') return sniffed;
    if (sniffed && isAllowedEventImageContentType(sniffed)) return sniffed;
    throw new Error(
      `remote file did not match a recognized image signature (header=${headerType || 'none'})`
    );
  }
  const PPTX_MIME =
    'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  const PPT_MIME = 'application/vnd.ms-powerpoint';
  // isAllowedAttachmentContentType (project-collab-core.ts) allows every
  // type below -- it's shared with the app's general attachment upload
  // path, which is broader than what this pipeline's extension-fallback
  // chain (pptx/ppt/pdf only) narrows to. Without a verify-and-return guard
  // for EACH of these, a declared-but-unverified header of any of them
  // (docx/xlsx/doc/xls, not just pptx/ppt) would skip the extension-based
  // narrowing entirely (its MIME string matches none of 'application/zip'
  // | 'application/octet-stream' | 'application/x-ole-storage' | empty) and
  // fall straight through to the final allowlist check, unverified.
  const ZIP_BASED_OFFICE_TYPES = new Set([
    PPTX_MIME,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/zip',
  ]);
  const OLE_BASED_OFFICE_TYPES = new Set([
    PPT_MIME,
    'application/msword',
    'application/vnd.ms-excel',
  ]);

  // Every declared container-format header below is checked against its
  // OWN matching signature and returned immediately -- BEFORE the generic
  // sniffed-sentinel/extension-fallback chain runs at all. This closes two
  // related bugs found across review rounds: (1) a declared-but-unverified
  // header (an error page served with a lying Content-Type) must never be
  // trusted on the header alone; (2) a declared-and-VERIFIED specific type
  // (real PPTX/legacy-PPT bytes) must keep its specific MIME even at an
  // extensionless URL -- letting `sniffed || headerType` downgrade it to
  // the generic zip/OLE sentinel made promotion depend entirely on the URL
  // suffix, silently rejecting genuine files at extensionless CDN URLs.
  if (headerType === 'application/pdf') {
    if (sniffed !== 'application/pdf') {
      throw new Error(
        `remote file did not match a recognized PDF signature (header=${headerType})`
      );
    }
    return headerType;
  }
  if (ZIP_BASED_OFFICE_TYPES.has(headerType)) {
    if (sniffed !== 'application/zip') {
      throw new Error(
        `remote file did not match a recognized ZIP/OOXML signature for a declared ${headerType}`
      );
    }
    return headerType;
  }
  if (OLE_BASED_OFFICE_TYPES.has(headerType)) {
    if (sniffed !== 'application/x-ole-storage') {
      throw new Error(
        `remote file did not match a recognized OLE/Compound-File signature for a declared ${headerType}`
      );
    }
    return headerType;
  }

  if (sniffed === 'application/pdf') return sniffed;
  if (sniffed === 'image/gif' || (sniffed && isAllowedEventImageContentType(sniffed))) {
    return sniffed;
  }
  let type = sniffed || headerType;
  if (
    type === 'application/zip' ||
    type === 'application/octet-stream' ||
    type === 'application/x-ole-storage' ||
    !type
  ) {
    const pathname = pathnameOf(url);
    // Both branches below REQUIRE a matching real signature -- an unsniffed
    // response (sniffed === null) is never upgraded by extension alone.
    // application/zip is also the container format for legitimate .docx/
    // .xlsx/etc, and OLE/CFB is shared by legacy .doc/.xls too, so the
    // extension is what narrows a confirmed-container-format file to
    // "this specific PowerPoint variant" -- it is never what confirms the
    // file is real in the first place. (This path only runs when no
    // specific header above already matched -- e.g. no header, or a
    // generic application/octet-stream declaration.)
    if (pathname.endsWith('.pptx') && sniffed === 'application/zip') {
      type = PPTX_MIME;
    } else if (pathname.endsWith('.ppt') && sniffed === 'application/x-ole-storage') {
      type = PPT_MIME;
    } else if (pathname.endsWith('.pdf')) {
      throw new Error(
        `remote file did not match a recognized PDF signature (header=${headerType || 'none'})`
      );
    }
  }
  if (!isAllowedAttachmentContentType(type)) {
    throw new Error(`unsupported slides content type: ${type || 'unknown'}`);
  }
  return type;
}

function isRedirectStatus(status: number): boolean {
  return (
    status === 301 ||
    status === 302 ||
    status === 303 ||
    status === 307 ||
    status === 308
  );
}

async function readBoundedBody(
  response: Response,
  maxBytes: number
): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`remote file exceeds ${maxBytes} byte cap (Content-Length)`);
  }
  if (!response.body) {
    const fallback = new Uint8Array(await response.arrayBuffer());
    if (fallback.byteLength > maxBytes) {
      throw new Error(`remote file exceeds ${maxBytes} byte cap`);
    }
    return fallback;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`remote file exceeds ${maxBytes} byte cap`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export type FetchRemoteAssetOptions = {
  /**
   * Stop reading once the body exceeds this many bytes and cancel the
   * stream. Omit to use the kind default (8MB for images).
   */
  maxBytes?: number;
  /** Reject non-https URLs, including redirect targets, before DNS. */
  httpsOnly?: boolean;
  /** Override the Accept header. */
  accept?: string;
  /** Override the User-Agent. Defaults to the ingest job's agent. */
  userAgent?: string;
};

export type RemoteAssetBytes = {
  bytes: Uint8Array;
  /** Content-Type media type with parameters stripped; empty when absent. */
  headerContentType: string;
  finalUrl: string;
};

/**
 * Download a remote asset only after the SSRF gate passes. Redirect
 * targets are re-checked and re-pinned before each hop. The TCP
 * connection is bound to the validated DNS addresses via an undici
 * Agent whose `lookup` never re-queries the resolver, while Host/SNI
 * still use the original hostname.
 *
 * `maxBytes` is the streaming cap. The ingest job omits it and keeps
 * the per-kind default. Callers that need a tighter cap (a 4MB logo)
 * pass it explicitly; the reader cancels the body once that cap is
 * crossed.
 */
export async function fetchRemoteAssetBytes(
  rawUrl: string,
  deps: Pick<IngestDeps, 'fetch' | 'lookup'>,
  options: FetchRemoteAssetOptions & { maxBytes: number; hops?: number }
): Promise<RemoteAssetBytes> {
  const hops = options.hops ?? 0;
  if (hops > MAX_REDIRECTS) {
    throw new UnsafeRemoteUrlError(`too many redirects (max ${MAX_REDIRECTS})`);
  }
  if (!Number.isFinite(options.maxBytes) || options.maxBytes <= 0) {
    throw new Error('maxBytes must be a positive finite number');
  }
  const { url: safe, addresses } = await assertSafeRemoteUrl(
    rawUrl,
    deps.lookup,
    { httpsOnly: options.httpsOnly === true }
  );
  const dispatcher = createPinnedDispatcher(addresses);
  try {
    const response = await deps.fetch(safe.href, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        Accept: options.accept ?? '*/*',
        'User-Agent':
          options.userAgent ?? 'ConferenceOS-ingest-external-images/1.0',
      },
      dispatcher,
    } as RequestInit);
    if (isRedirectStatus(response.status)) {
      const location = response.headers.get('location');
      if (!location) {
        throw new Error(`redirect ${response.status} with no Location header`);
      }
      const next = new URL(location, safe.href);
      return fetchRemoteAssetBytes(next.href, deps, {
        ...options,
        hops: hops + 1,
      });
    }
    if (!response.ok) {
      throw new Error(
        `HTTP ${response.status} fetching ${redactUrlForDisplay(safe.href)}`
      );
    }
    const bytes = await readBoundedBody(response, options.maxBytes);
    if (bytes.byteLength === 0) {
      throw new Error('remote file was empty');
    }
    return {
      bytes,
      headerContentType: headerContentType(response.headers.get('content-type')),
      finalUrl: safe.href,
    };
  } finally {
    await dispatcher.close().catch(() => undefined);
  }
}

export async function fetchRemoteAsset(
  rawUrl: string,
  deps: Pick<IngestDeps, 'fetch' | 'lookup'>,
  kind: AssetKind,
  hops = 0,
  options?: FetchRemoteAssetOptions
): Promise<{ bytes: Uint8Array; contentType: string; finalUrl: string }> {
  const downloaded = await fetchRemoteAssetBytes(rawUrl, deps, {
    maxBytes: options?.maxBytes ?? maxBytesForKind(kind),
    httpsOnly: options?.httpsOnly,
    accept:
      options?.accept ??
      (kind === 'image' ? 'image/*,*/*;q=0.1' : '*/*'),
    userAgent: options?.userAgent,
    hops,
  });
  const contentType = resolveContentType({
    kind,
    headerType: downloaded.headerContentType,
    sniffed: sniffContentType(downloaded.bytes),
    url: downloaded.finalUrl,
  });
  return {
    bytes: downloaded.bytes,
    contentType,
    finalUrl: downloaded.finalUrl,
  };
}

export async function defaultUploadFile(input: {
  bytes: Uint8Array;
  filename: string;
  contentType: string;
}): Promise<{ url: string }> {
  if (!process.env.UPLOADTHING_TOKEN?.trim()) {
    throw new Error('UPLOADTHING_TOKEN is not set');
  }
  const utapi = new UTApi();
  const file = new UTFile([Buffer.from(input.bytes)], input.filename, {
    type: input.contentType,
  });
  const result = await utapi.uploadFiles(file);
  if (result.error || !result.data) {
    throw new Error(result.error?.message ?? 'UploadThing upload failed');
  }
  const url = result.data.ufsUrl || result.data.url;
  if (!url || !isAllowedUploadThingUrl(url)) {
    throw new Error('UploadThing returned a URL that is not a UploadThing host');
  }
  if (!isInstallOwnedUploadThingUrl(url)) {
    throw new Error(
      'UploadThing returned a URL that is not this install\'s app'
    );
  }
  return { url };
}

export function defaultIngestDeps(): IngestDeps {
  return {
    fetch: globalThis.fetch.bind(globalThis),
    lookup: defaultLookup,
    uploadFile: defaultUploadFile,
    uploadThingAppId: getUploadThingAppId(),
  };
}

function bumpCount(
  map: Map<string, HostTableCount>,
  host: string,
  table: string,
  column: string
): void {
  const key = `${host}\0${table}\0${column}`;
  const existing = map.get(key);
  if (existing) {
    existing.count += 1;
    return;
  }
  map.set(key, { host, table, column, count: 1 });
}

export function emptyIngestReport(dryRun: boolean): IngestReport {
  return {
    dryRun,
    scanned: 0,
    installOwned: 0,
    relative: 0,
    empty: 0,
    external: 0,
    unsafe: 0,
    byHostAndTable: [],
    migrated: 0,
    skippedUnchanged: 0,
    failed: [],
  };
}

export async function ingestExternalImages(options: {
  db: DbAdapter;
  dryRun: boolean;
  deps: IngestDeps;
  sources?: readonly ListedAsset[];
}): Promise<IngestReport> {
  const { db, dryRun, deps } = options;
  const rows = options.sources ?? (await db.listAll());
  const report = emptyIngestReport(dryRun);
  const counts = new Map<string, HostTableCount>();
  const appId =
    deps.uploadThingAppId === undefined
      ? getUploadThingAppId()
      : deps.uploadThingAppId;
  const uploadedBySource = new Map<string, string>();

  for (const row of rows) {
    report.scanned += 1;
    const classified = classifyAssetUrl(row.url, appId);

    if (classified.kind === 'empty') {
      report.empty += 1;
      report.skippedUnchanged += 1;
      continue;
    }
    if (classified.kind === 'relative') {
      report.relative += 1;
      report.skippedUnchanged += 1;
      continue;
    }
    if (classified.kind === 'install-owned') {
      report.installOwned += 1;
      report.skippedUnchanged += 1;
      continue;
    }
    if (classified.kind === 'unsafe') {
      report.unsafe += 1;
      bumpCount(
        counts,
        classified.host ?? '(invalid)',
        row.table,
        row.column
      );
      if (dryRun) continue;
      // Live: still enter the fetch path so the SSRF gate (not the
      // classifier) is what stops the request. If the gate is deleted,
      // fetch runs and the SSRF test fails.
    } else {
      report.external += 1;
      bumpCount(counts, classified.host, row.table, row.column);
      if (dryRun) continue;
    }

    try {
      // Keyed by kind AND url: the same URL can legitimately appear on both
      // an image column and a slides column (e.g. a content-negotiated
      // asset endpoint). Reusing an upload validated under one kind's
      // signature rules for the other would bypass that kind's content-type
      // gate entirely -- an image row could inherit an unvalidated PPTX.
      const cacheKey = `${row.kind}:${row.url}`;
      const cachedUrl = uploadedBySource.get(cacheKey);
      let toUrl = cachedUrl;
      if (!toUrl) {
        const downloaded = await fetchRemoteAsset(row.url, deps, row.kind);
        const filename = filenameFromUrl(row.url, downloaded.contentType);
        const uploaded = await deps.uploadFile({
          bytes: downloaded.bytes,
          filename,
          contentType: downloaded.contentType,
        });
        if (!uploaded.url || !isAllowedUploadThingUrl(uploaded.url)) {
          throw new Error('upload did not return an install-owned URL');
        }
        toUrl = uploaded.url;
        uploadedBySource.set(cacheKey, toUrl);
      }
      const wrote = await db.rewriteUrl({
        table: row.table,
        column: row.column,
        id: row.id,
        fromUrl: row.url,
        toUrl,
      });
      if (wrote) {
        report.migrated += 1;
      } else {
        report.skippedUnchanged += 1;
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'unknown ingest failure';
      report.failed.push({
        table: row.table,
        column: row.column,
        id: row.id,
        url: redactUrlForDisplay(row.url),
        error: message,
      });
      log.error('ingest row failed', error, {
        table: row.table,
        column: row.column,
        id: row.id,
      });
    }
  }

  report.byHostAndTable = [...counts.values()].sort((a, b) => {
    const host = a.host.localeCompare(b.host);
    if (host !== 0) return host;
    const table = a.table.localeCompare(b.table);
    if (table !== 0) return table;
    return a.column.localeCompare(b.column);
  });
  return report;
}

type AssetModelClient = PrismaClient | Prisma.TransactionClient;

function delegateFor(client: AssetModelClient, table: string) {
  switch (table) {
    case 'SessionSpeaker':
      return client.sessionSpeaker;
    case 'Session':
      return client.session;
    case 'Sponsor':
      return client.sponsor;
    case 'EventSponsor':
      return client.eventSponsor;
    case 'Event':
      return client.event;
    case 'Organization':
      return client.organization;
    case 'EventAttendeeOrganization':
      return client.eventAttendeeOrganization;
    case 'EventPageConfig':
      return client.eventPageConfig;
    case 'CfpSubmission':
      return client.cfpSubmission;
    default:
      throw new Error(`Unknown asset table: ${table}`);
  }
}

export function createPrismaAssetDb(prisma: PrismaClient): DbAdapter {
  return {
    async listAll() {
      const groups = await Promise.all(
        ASSET_SOURCES.map(async (source) => {
          const delegate = delegateFor(prisma, source.table);
          const rows = (await (
            delegate as unknown as {
              findMany: (args: unknown) => Promise<Array<Record<string, unknown>>>;
            }
          ).findMany({
            where: { [source.column]: { not: null } },
            select: { id: true, [source.column]: true },
          })) as Array<{ id: string } & Record<string, unknown>>;
          const listed: ListedAsset[] = [];
          for (const row of rows) {
            const url = row[source.column];
            if (typeof url === 'string' && url.trim()) {
              listed.push({
                table: source.table,
                column: source.column,
                kind: source.kind,
                id: row.id,
                url,
              });
            }
          }
          return listed;
        })
      );
      return groups.flat();
    },
    async rewriteUrl({ table, column, id, fromUrl, toUrl }) {
      const delegate = delegateFor(prisma, table);
      const result = await (
        delegate as unknown as {
          updateMany: (args: unknown) => Promise<{ count: number }>;
        }
      ).updateMany({
        where: { id, [column]: fromUrl },
        data: { [column]: toUrl },
      });
      return result.count === 1;
    },
  };
}

export type IngestCliArgs = {
  dryRun: boolean;
  json: boolean;
  allowProtectedDb: boolean;
  help: boolean;
};

export function parseIngestArgs(argv: string[]): IngestCliArgs {
  const args: IngestCliArgs = {
    dryRun: true,
    json: false,
    allowProtectedDb: false,
    help: false,
  };
  let sawLive = false;
  let sawDry = false;
  for (const raw of argv) {
    if (raw === '--help' || raw === '-h') {
      args.help = true;
      continue;
    }
    if (raw === '--dry-run' || raw === '--report') {
      sawDry = true;
      continue;
    }
    if (raw === '--live' || raw === '--apply') {
      sawLive = true;
      continue;
    }
    if (raw === '--json') {
      args.json = true;
      continue;
    }
    if (raw === '--allow-protected-db') {
      args.allowProtectedDb = true;
      continue;
    }
    throw new Error(`Unknown argument: ${raw}`);
  }
  // Dry-run wins if both flags are present — never accidentally write.
  args.dryRun = sawDry || !sawLive;
  return args;
}

export const INGEST_CLI_HELP = `Usage:
  node scripts/ingest-external-images.mjs --dry-run [--json]
  node scripts/ingest-external-images.mjs --live [--json] [--allow-protected-db]

Re-host speaker photos, sponsor logos, event banners, org marquee logos, and
slide decks whose URLs are not install-owned (UploadThing) onto the install's
own storage. IMAGE_REMOTE_HOSTS is a bridge for legacy/CDN hosts, not the
destination.

--dry-run / --report   List external hosts + per-table counts (default).
                       No fetches, no uploads, no writes.
--live / --apply       Download, upload to UploadThing, rewrite columns
                       with compare-and-swap after the new URL is durable.
--json                 Print the report as JSON.
--allow-protected-db   Required with --live when DATABASE_URL points at a
                       protected install/production host (owner-gated).

Re-running is a no-op for already-migrated rows. The source object is never
deleted. Per-row failures are logged and the rest of the batch continues.
`;

export function formatIngestReport(report: IngestReport): string {
  const lines: string[] = [];
  lines.push(
    report.dryRun
      ? 'External-hosted assets (dry-run, no changes)'
      : 'External-hosted assets (live ingest)'
  );
  lines.push('');
  if (report.byHostAndTable.length === 0) {
    lines.push('  (none)');
  } else {
    const hostWidth = Math.max(
      4,
      ...report.byHostAndTable.map((row) => row.host.length)
    );
    const tableWidth = Math.max(
      12,
      ...report.byHostAndTable.map((row) => `${row.table}.${row.column}`.length)
    );
    lines.push(
      `  ${'host'.padEnd(hostWidth)}  ${'table.column'.padEnd(tableWidth)}  count`
    );
    for (const row of report.byHostAndTable) {
      const tableCol = `${row.table}.${row.column}`;
      lines.push(
        `  ${row.host.padEnd(hostWidth)}  ${tableCol.padEnd(tableWidth)}  ${String(
          row.count
        ).padStart(5)}`
      );
    }
  }
  lines.push('');
  lines.push(
    `scanned=${report.scanned} external=${report.external} install-owned=${report.installOwned} relative=${report.relative} unsafe=${report.unsafe} migrated=${report.migrated} unchanged=${report.skippedUnchanged} failed=${report.failed.length}`
  );
  if (report.failed.length > 0) {
    lines.push('');
    lines.push('Failures:');
    for (const failure of report.failed) {
      lines.push(
        `  ${failure.table}.${failure.column} ${failure.id}: ${failure.error}`
      );
    }
  }
  return lines.join('\n');
}

export async function runIngestCli(
  argv: string[],
  overrides?: {
    prisma?: PrismaClient;
    deps?: IngestDeps;
    databaseUrl?: string;
    stdout?: (text: string) => void;
    stderr?: (text: string) => void;
  }
): Promise<number> {
  const writeOut =
    overrides?.stdout ?? ((text: string) => process.stdout.write(text));
  const writeErr =
    overrides?.stderr ?? ((text: string) => process.stderr.write(text));

  let args: IngestCliArgs;
  try {
    args = parseIngestArgs(argv);
  } catch (error) {
    writeErr(`${error instanceof Error ? error.message : String(error)}\n`);
    writeErr(INGEST_CLI_HELP);
    return 2;
  }
  if (args.help) {
    writeOut(INGEST_CLI_HELP);
    return 0;
  }

  const databaseUrl = overrides?.databaseUrl ?? process.env.DATABASE_URL;
  if (
    !args.dryRun &&
    isProductionDatabaseHost(databaseUrl) &&
    !args.allowProtectedDb
  ) {
    writeErr(
      'Refusing --live: DATABASE_URL points at a protected install/production host.\n' +
        'This is an owner-gated operational step. Re-run with --allow-protected-db\n' +
        'only after an explicit owner authorization.\n'
    );
    return 2;
  }
  if (!args.dryRun && !process.env.UPLOADTHING_TOKEN?.trim() && !overrides?.deps) {
    writeErr('Refusing --live: UPLOADTHING_TOKEN is not set.\n');
    return 2;
  }

  const prisma = overrides?.prisma ?? createPrismaClient(databaseUrl);
  const ownsPrisma = !overrides?.prisma;
  try {
    const report = await ingestExternalImages({
      db: createPrismaAssetDb(prisma),
      dryRun: args.dryRun,
      deps: overrides?.deps ?? defaultIngestDeps(),
    });
    if (args.json) {
      writeOut(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      writeOut(`${formatIngestReport(report)}\n`);
    }
    if (!args.dryRun && report.failed.length > 0) return 1;
    return 0;
  } finally {
    if (ownsPrisma) {
      await prisma.$disconnect().catch(() => undefined);
    }
  }
}

function runningAsCli(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    const self = realpathSync(fileURLToPath(import.meta.url));
    return realpathSync(path.resolve(argv1)) === self;
  } catch {
    return false;
  }
}

if (runningAsCli()) {
  void runIngestCli(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(
        `${error instanceof Error ? error.stack ?? error.message : String(error)}\n`
      );
      process.exit(1);
    }
  );
}
