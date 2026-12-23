/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { isTrackerScriptHost } from "./tracker-hosts";

/**
 * Append allowlisted tracker scripts so the browser actually runs them.
 *
 * A script inserted with innerHTML is parsed and then not executed. Creating
 * the element and appending it is what starts the request. Anything that is
 * not an https URL on a tracker host is skipped. A fragment that cannot be
 * parsed inserts nothing.
 */
export function mountTrackerScripts(host: HTMLElement, html: string): () => void {
  const doc = host.ownerDocument;
  const View = doc.defaultView;
  if (!View) return () => {};

  let parsed: Document;
  try {
    parsed = new View.DOMParser().parseFromString(html, "text/html");
  } catch {
    return () => {};
  }

  const created: HTMLScriptElement[] = [];
  for (const source of parsed.querySelectorAll("script")) {
    const raw = source.getAttribute("src");
    if (!raw) continue;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.protocol !== "https:") continue;
    if (!isTrackerScriptHost(url.hostname)) continue;

    const el = doc.createElement("script");
    el.src = url.href;
    const nonce = source.getAttribute("nonce");
    if (nonce) el.nonce = nonce;
    if (source.hasAttribute("async")) el.async = true;
    if (source.hasAttribute("defer")) el.defer = true;
    host.appendChild(el);
    created.push(el);
  }

  return () => {
    for (const el of created) el.remove();
  };
}
