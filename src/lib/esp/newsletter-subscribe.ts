/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Public newsletter / "stay in the loop" subscribe helpers (#720).
 *
 * Reuses the existing Beehiiv ESP provider. Publication resolution is
 * env-gated and event-aware:
 *   - When an event has espEnabled + BEEHIIV + espListId → use that list
 *   - Else fall back to deployment BEEHIIV_PUBLICATION_ID
 *   - If neither key nor publication is configured → local-only success
 *     (graceful degrade; never hardcode an event).
 */

import { BeehiivProvider } from "@/lib/esp/providers/beehiiv";

export type NewsletterSubscribeSource = "homepage" | `event:${string}`;

export type BeehiivSubscribeTarget = {
  /** Publication/list id that will receive the subscription. */
  publicationId: string;
  /** True when the id came from Event.espListId rather than env. */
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
  | { ok: true; externalId: string }
  | { ok: false; error: string; skipped?: boolean };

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
  createProvider?: (publicationId: string) => BeehiivProvider;
}): Promise<PushBeehiivSubscribeResult> {
  const publicationId = params.publicationId.trim();
  if (!publicationId) {
    return { ok: false, error: "Beehiiv publication not configured", skipped: true };
  }

  try {
    const create =
      params.createProvider ??
      ((id: string) => new BeehiivProvider({ publicationId: id }));
    const provider = create(publicationId);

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
      return { ok: true, externalId: existing.externalId };
    }

    const result = await provider.addContact({
      email: params.email,
      firstName: "",
      lastName: "",
      eventSlug: params.eventSlug?.trim() || "",
      tags: params.tags ?? (params.eventSlug ? [`event:${params.eventSlug}`] : []),
    });

    return { ok: true, externalId: result.externalId };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Beehiiv subscribe failed";
    return { ok: false, error: message };
  }
}

export function newsletterSourceForEvent(eventSlug: string): NewsletterSubscribeSource {
  return `event:${eventSlug}`;
}
