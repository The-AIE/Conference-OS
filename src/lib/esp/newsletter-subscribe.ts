/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Resolve Beehiiv subscriptions from an enabled binding with a list ID, then fall back to
 * BEEHIIV_PUBLICATION_ID. If credentials or publication are unavailable, return local-only success
 * without hardcoding an event.
 */

import { BeehiivProvider } from "@/lib/esp/providers/beehiiv";
import { normalizeOptionalHttpUrl } from "@/lib/url-validation";

export type NewsletterSubscribeSource = "homepage" | `event:${string}`;

export type BeehiivSubscribeTarget = {
  /** Publication/list id that will receive the subscription. */
  publicationId: string;
  /** True when the id came from site/event ESP binding rather than env. */
  fromEvent: boolean;
};

export type EventEspConfig = {
  slug: string;
  espEnabled: boolean;
  espProvider: string | null;
  espListId: string | null;
};

type EnvSource = Readonly<Record<string, string | undefined>>;

/**
 * Resolve where a Beehiiv subscription should land for an optional event.
 * Returns null when Beehiiv cannot be called (missing key or publication).
 */
export function resolveBeehiivSubscribeTarget(
  event: EventEspConfig | null | undefined,
  env: EnvSource = process.env
): BeehiivSubscribeTarget | null {
  const apiKey = env.BEEHIIV_API_KEY?.trim();
  if (!apiKey) return null;

  if (
    event &&
    event.espEnabled &&
    event.espProvider === "BEEHIIV" &&
    event.espListId?.trim()
  ) {
    return { publicationId: event.espListId.trim(), fromEvent: true };
  }

  const envPublication = env.BEEHIIV_PUBLICATION_ID?.trim();
  if (envPublication) {
    return { publicationId: envPublication, fromEvent: false };
  }

  return null;
}

export type PushBeehiivSubscribeResult =
  | {
      ok: true;
      externalId: string;
      status?: string;
      /** True only when Beehiiv explicitly reports an active subscription. */
      active: boolean;
    }
  | { ok: false; error: string; skipped?: boolean };

function isActiveBeehiivStatus(status: string | undefined): boolean {
  return status?.trim().toLowerCase() === "active";
}

/**
 * Push an email to Beehiiv. Callers must only invoke this when
 * `resolveBeehiivSubscribeTarget` returned a target.
 *
 * Never throws for missing config — returns { ok: false, skipped: true }.
 * Network / API failures return { ok: false, error } without throwing so the
 * public route can still report local success when appropriate.
 */
export async function pushEmailToBeehiiv(params: {
  email: string;
  eventSlug?: string | null;
  publicationId: string;
  tags?: string[];
  /** Per Beehiiv request; a new contact can make two sequential requests. */
  timeoutMs?: number;
  createProvider?: (
    publicationId: string,
    timeoutMs?: number
  ) => BeehiivProvider;
}): Promise<PushBeehiivSubscribeResult> {
  const publicationId = params.publicationId.trim();
  if (!publicationId) {
    return { ok: false, error: "Beehiiv publication not configured", skipped: true };
  }

  try {
    const create =
      params.createProvider ??
      ((id: string, timeoutMs?: number) =>
        new BeehiivProvider({ publicationId: id, timeoutMs }));
    const provider = create(publicationId, params.timeoutMs);

    const existing = await provider.getContact(params.email);
    if (existing) {
      const tags = params.tags ?? [];
      for (const tag of tags) {
        try {
          await provider.applyTag(existing.externalId, tag);
        } catch {
          // Tag application is best-effort; already subscribed is success.
        }
      }
      return {
        ok: true,
        externalId: existing.externalId,
        status: existing.status,
        active: isActiveBeehiivStatus(existing.status),
      };
    }

    const result = await provider.addContact({
      email: params.email,
      firstName: "",
      lastName: "",
      eventSlug: params.eventSlug?.trim() || "",
      tags: params.tags ?? (params.eventSlug ? [`event:${params.eventSlug}`] : []),
    });

    return {
      ok: true,
      externalId: result.externalId,
      status: result.status,
      active: isActiveBeehiivStatus(result.status),
    };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Beehiiv subscribe failed";
    return { ok: false, error: message };
  }
}

export function newsletterSourceForEvent(eventSlug: string): NewsletterSubscribeSource {
  return `event:${eventSlug}`;
}

/**
 * Resolve an optional signup-flow redirect without failing subscription when the API, flow, or
 * validated URL is unavailable. Bound public-request work with a 2.5-second timeout, one-minute URL
 * memo, and in-flight deduplication because flow configuration is shared rather than
 * subscriber-specific. On this public unauthenticated path, normalizeOptionalHttpUrl rejects
 * unsafe step URLs to prevent SSRF and open redirects; rejection falls back to plain confirmation.
 */
const REDIRECT_TIMEOUT_MS = 2_500;
const REDIRECT_CACHE_TTL_MS = 60_000;
const redirectUrlCache = new Map<string, { url: string | null; expiresAt: number }>();
const inFlightLookups = new Map<string, Promise<string | null>>();

/** Test seam: drop the memo so cases can share a publication/flow id. */
export function resetSignupFlowRedirectCache(): void {
  redirectUrlCache.clear();
  inFlightLookups.clear();
}

async function lookupSignupFlowRedirectUrl(params: {
  publicationId: string;
  signupFlowId: string;
  createProvider?: (publicationId: string) => BeehiivProvider;
}): Promise<string | null> {
  const create =
    params.createProvider ??
    ((id: string) =>
      new BeehiivProvider({
        publicationId: id,
        timeoutMs: REDIRECT_TIMEOUT_MS,
      }));
  const provider = create(params.publicationId);
  const flows = await provider.listSignupFlows();
  const flow = flows.find((f) => f.id === params.signupFlowId);

  if (!flow?.entryUrl) return null;
  return normalizeOptionalHttpUrl(flow.entryUrl, {
    label: "Beehiiv signup flow URL",
    kind: "image",
  });
}

export async function resolveSignupFlowRedirectUrl(params: {
  publicationId: string;
  signupFlowId: string;
  createProvider?: (publicationId: string) => BeehiivProvider;
}): Promise<string | null> {
  const cacheKey = `${params.publicationId}:${params.signupFlowId}`;
  const cached = redirectUrlCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.url;

  let lookup = inFlightLookups.get(cacheKey);
  if (!lookup) {
    lookup = lookupSignupFlowRedirectUrl(params)
      .then((url) => {
        redirectUrlCache.set(cacheKey, {
          url,
          expiresAt: Date.now() + REDIRECT_CACHE_TTL_MS,
        });
        return url;
      })
      .finally(() => {
        // Dropped either way: a resolved value now lives in the TTL memo,
        // and a rejection must stay retryable — a timeout or API error is
        // transient, and holding onto it would extend one bad second into
        // a minute of missing redirects for everyone.
        inFlightLookups.delete(cacheKey);
      });
    inFlightLookups.set(cacheKey, lookup);
  }

  try {
    return await lookup;
  } catch {
    return null;
  }
}
