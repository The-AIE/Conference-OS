/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { PageFetcher } from "@/lib/llms-full";

export const MAX_REDIRECTS = 3;
export const MAX_BODY_BYTES = 2_000_000;

/** Reads at most MAX_BODY_BYTES of the body; null when it is larger. */
async function readLimited(res: Response): Promise<string | null> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * Fetches event pages from our own origin only. Redirects are followed by hand
 * so an off-origin Location is never requested, not merely discarded.
 */
export function createPageFetcher(
  origin: string,
  fetchImpl: typeof fetch = fetch,
): PageFetcher {
  const sameOrigin = (u: string) => u.startsWith(`${origin}/`) || u === origin;
  return async (start: string): Promise<string | null> => {
    try {
      let url = start;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (!sameOrigin(url)) return null;
        const res = await fetchImpl(url, {
          headers: { Accept: "text/html" },
          redirect: "manual",
          next: { revalidate: 3600 },
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status >= 300 && res.status < 400) {
          const location = res.headers.get("location");
          if (!location) return null;
          url = new URL(location, url).toString();
          continue;
        }
        if (
          !res.ok ||
          !(res.headers.get("content-type") ?? "").includes("text/html")
        ) {
          return null;
        }
        return await readLimited(res);
      }
      return null;
    } catch {
      return null;
    }
  };
}
