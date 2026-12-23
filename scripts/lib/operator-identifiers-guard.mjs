/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

let lastRaw, lastIdentifiers;

/**
 * Fill committed identifier slots; never replace topology or default to examples.
 * @template T
 * @param {T} template
 * @param {Record<string, string | undefined>} [env]
 * @returns {T}
 */
export function resolveOperatorIdentifiers(template, env = process.env) {
  let identifiers;
  const resolve = (value) => {
    if (typeof value === "string" && value.startsWith("@operator/")) {
      const key = value.slice("@operator/".length);
      if (!identifiers) {
        try {
          const raw = env.CONFERENCEOS_DATABASE_IDENTIFIERS ?? "";
          if (raw !== lastRaw) { lastIdentifiers = JSON.parse(raw); lastRaw = raw; }
          identifiers = lastIdentifiers;
        } catch {
          throw new Error("CONFERENCEOS_DATABASE_IDENTIFIERS is required and must be a JSON object; database operations refused");
        }
        if (!identifiers || typeof identifiers !== "object" || Array.isArray(identifiers)) {
          throw new Error("CONFERENCEOS_DATABASE_IDENTIFIERS must be a JSON object; database operations refused");
        }
      }
      const id = Object.hasOwn(identifiers, key) ? identifiers[key] : undefined;
      const pattern = key.endsWith("Endpoint") ? /^ep-[a-z0-9-]{1,100}$/ : /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/;
      if (typeof id !== "string" || !pattern.test(id)) {
        throw new Error(`CONFERENCEOS_DATABASE_IDENTIFIERS missing or invalid ${key}; database operations refused`);
      }
      return id;
    }
    if (Array.isArray(value)) return value.map(resolve);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(item)]));
    }
    return value;
  };
  return resolve(template);
}

/**
 * Resolve slots only when read, retaining public topology without rebuilding.
 * @template T
 * @param {T} template
 * @param {Record<string, string | undefined>} [env]
 * @returns {T}
 */
export function lazyOperatorIdentifiers(template, env = process.env) {
  return Object.defineProperties({}, Object.fromEntries(Object.entries(template).map(([key, value]) => {
    if (typeof value === "string" && value.startsWith("@operator/")) {
      return [key, { enumerable: true, get: () => resolveOperatorIdentifiers(value, env) }];
    }
    return [key, { enumerable: true, value: value && typeof value === "object" ? lazyOperatorIdentifiers(value, env) : value }];
  })));
}
