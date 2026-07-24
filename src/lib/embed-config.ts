/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { randomBytes } from "node:crypto";
import type { EmbedConfig, EmbedKind, Event } from "@prisma/client";
import { publicAppUrl } from "@/lib/public-app-url";
import { normalizeDomainPattern } from "@/lib/embed-access";

/** Cryptographically random embed token (URL-safe). */
export function generateEmbedToken(): string {
  return randomBytes(24).toString("base64url");
}

export function normalizeDomainList(raw: string[] | string): string[] {
  const items = Array.isArray(raw)
    ? raw
    : raw.split(/[\n,]+/).map((s) => s.trim());
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const n = normalizeDomainPattern(item);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

export function normalizeCidrList(raw: string[] | string): string[] {
  const items = Array.isArray(raw)
    ? raw
    : raw.split(/[\n,]+/).map((s) => s.trim());
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const v = item.trim();
    if (!v || seen.has(v)) continue;
    // Light validation: IPv4 or IPv4/prefix.
    if (!/^(\d{1,3}\.){3}\d{1,3}(\/\d{1,2})?$/.test(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

export type EmbedConfigDto = {
  id: string;
  eventId: string;
  kind: EmbedKind;
  token: string;
  allowedDomains: string[];
  allowedCidrs: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  /** Absolute schedule embed URL for the iframe snippet. */
  embedUrl: string;
  /** Copy-paste iframe HTML. */
  snippet: string;
};

export function embedSchedulePath(token: string): string {
  return `/embed/${encodeURIComponent(token)}/schedule`;
}

export function embedScheduleUrl(
  token: string,
  origin?: string,
): string {
  const path = embedSchedulePath(token);
  if (origin) {
    return `${origin.replace(/\/$/, "")}${path}`;
  }
  return publicAppUrl(path);
}

export function buildEmbedIframeSnippet(embedUrl: string): string {
  const safe = embedUrl.replace(/"/g, "&quot;");
  return `<iframe src="${safe}" title="Event schedule" loading="lazy" style="width:100%;min-height:640px;border:0;border-radius:8px;" allowfullscreen></iframe>`;
}

export function toEmbedConfigDto(
  config: EmbedConfig,
  options?: { origin?: string },
): EmbedConfigDto {
  const embedUrl = embedScheduleUrl(config.token, options?.origin);
  return {
    id: config.id,
    eventId: config.eventId,
    kind: config.kind,
    token: config.token,
    allowedDomains: config.allowedDomains,
    allowedCidrs: config.allowedCidrs,
    enabled: config.enabled,
    createdAt: config.createdAt.toISOString(),
    updatedAt: config.updatedAt.toISOString(),
    embedUrl,
    snippet: buildEmbedIframeSnippet(embedUrl),
  };
}

/**
 * Private-event interaction (#116 / #137): when visibility is PRIVATE,
 * embeds are only served if an explicit EmbedConfig exists and passes
 * allowlist checks. Creating an enabled EmbedConfig is the explicit allow.
 * Until #116 lands, `visibility` may be absent — treat as public.
 */
export function isEventEmbeddableByVisibility(
  event: Pick<Event, "id"> & { visibility?: string | null },
  hasEnabledEmbedConfig: boolean,
): boolean {
  const visibility = event.visibility;
  if (visibility == null || visibility === "PUBLIC") return true;
  if (visibility === "PRIVATE") return hasEnabledEmbedConfig;
  return true;
}
