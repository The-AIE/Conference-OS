/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Public newsletter / "stay in the loop" subscribe helpers (#720 / #658).
 *
 * Reuses the existing Beehiiv ESP provider. Publication resolution is
 * env-gated and binding-aware:
 *   - When binding has espEnabled + BEEHIIV + espListId → use that list
 *     (callers should pass SiteIntegrationSettings via resolveEspBinding)
 *   - Else fall back to deployment BEEHIIV_PUBLICATION_ID
 *   - If neither key nor publication is configured → local-only success
 *     (graceful degrade; never hardcode an event).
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
 * Resolve the post-subscribe redirect URL for an event's chosen Beehiiv
 * signup flow (#79) — the newsletter box's onboarding entry-point routing.
 *
 * Best-effort only: never throws. A live API failure, a flow that no
 * longer exists, a flow with no steps, or a step URL that fails this
 * codebase's SSRF/open-redirect hardening (`normalizeOptionalHttpUrl`,
 * the same helper #74 reused for the web-push endpoint — see its own doc
 * comment) all resolve to `null`, which callers treat as "no redirect,
 * show the plain confirmation" rather than a hard error. The public
 * `/api/subscribe` route's main success path must never be blocked by a
 * signup-flow lookup failure.
 *
 * This runs on a public, unauthenticated request path, so it is also
 * bounded three ways: a 2.5s per-request timeout (a slow publication
 * costs a redirect, never the subscribe response), a short memo of the
 * resolved URL, and in-flight deduplication so concurrent subscribes
 * share one Beehiiv round trip instead of each starting their own — the
 * resolved-value memo alone does nothing for a burst that arrives while
 * the first lookup is still open. Flow entry URLs are organizer-edited
 * configuration, not per-subscriber data, so a minute of staleness is
 * invisible.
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
