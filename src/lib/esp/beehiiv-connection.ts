/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Env-gated Beehiiv connection helpers.
 *
 * HARD CONSTRAINT (Tier C): never accept, return, persist, display, or log the
 * API key value. Callers may only learn whether the deployment env var is set
 * (boolean) and whether a live probe succeeds.
 */

export type BeehiivConnectionStatus = "connected" | "not_configured" | "error";

export interface BeehiivApiKeyStatus {
  /** True when BEEHIIV_API_KEY is present and non-empty in the given env. */
  configured: boolean;
  /** Safe UI label — never includes the key value. */
  label: string;
}

export interface BeehiivConnectionResult {
  status: BeehiivConnectionStatus;
  message: string;
}

type EnvSource = Readonly<Record<string, string | undefined>>;

const BEEHIIV_API_BASE = "https://api.beehiiv.com/v2";

const CONFIGURED_LABEL =
  "API key: configured via deployment environment";
const NOT_CONFIGURED_LABEL = "API key: not configured";

/**
 * Read-only status of the deployment-managed Beehiiv API key.
 * Never reads the key into a return field other than the boolean presence check.
 */
export function getBeehiivApiKeyStatus(
  env: EnvSource = process.env,
): BeehiivApiKeyStatus {
  const configured = Boolean(env.BEEHIIV_API_KEY?.trim());
  return {
    configured,
    label: configured ? CONFIGURED_LABEL : NOT_CONFIGURED_LABEL,
  };
}

/**
 * Derive a passive connection status from env (no remote call).
 * - not_configured: API key env var missing
 * - connected: API key present (remote connectivity not yet proven)
 * - error: never returned from this passive check
 */
export function getBeehiivEnvConnectionStatus(
  env: EnvSource = process.env,
): BeehiivConnectionStatus {
  return getBeehiivApiKeyStatus(env).configured
    ? "connected"
    : "not_configured";
}

/**
 * Probe Beehiiv with the env-gated API key and a publication/list id.
 * Returns connected / not_configured / error. The payload never includes the key.
 */
export async function testBeehiivConnection(options: {
  publicationId?: string | null;
  env?: EnvSource;
  fetchImpl?: typeof fetch;
}): Promise<BeehiivConnectionResult> {
  const env = options.env ?? process.env;
  const apiKey = env.BEEHIIV_API_KEY?.trim();
  const publicationId =
    options.publicationId?.trim() ||
    env.BEEHIIV_PUBLICATION_ID?.trim() ||
    "";

  if (!apiKey) {
    return {
      status: "not_configured",
      message:
        "Beehiiv API key is not configured in the deployment environment.",
    };
  }

  if (!publicationId) {
    return {
      status: "error",
      message:
        "Publication/list ID is required to test the Beehiiv connection.",
    };
  }

  const fetchImpl = options.fetchImpl ?? fetch;

  try {
    const response = await fetchImpl(
      `${BEEHIIV_API_BASE}/publications/${encodeURIComponent(publicationId)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
      },
    );

    if (response.ok) {
      return {
        status: "connected",
        message: "Successfully connected to Beehiiv.",
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        status: "error",
        message: "Beehiiv rejected the deployment API key (unauthorized).",
      };
    }

    if (response.status === 404) {
      return {
        status: "error",
        message: "Beehiiv publication/list ID was not found.",
      };
    }

    return {
      status: "error",
      message: `Beehiiv connection failed (HTTP ${response.status}).`,
    };
  } catch {
    return {
      status: "error",
      message:
        "Could not reach Beehiiv. Check network connectivity and try again.",
    };
  }
}

/** Secret-looking form field names that must never be read or persisted. */
const FORBIDDEN_ESP_SECRET_FIELDS = [
  "apiKey",
  "api_key",
  "beehiivApiKey",
  "BEEHIIV_API_KEY",
  "token",
  "secret",
  "password",
] as const;

/**
 * Parse non-secret ESP settings from form data.
 * Explicitly ignores any secret-looking fields so a client cannot smuggle keys.
 */
export function parseEspConfigFormData(formData: FormData): {
  espEnabled: boolean;
  espProvider: string | null;
  espListId: string | null;
  /** Always empty — documented so tests can assert secrets are dropped. */
  rejectedSecretFields: string[];
} {
  const rejectedSecretFields = FORBIDDEN_ESP_SECRET_FIELDS.filter((name) =>
    formData.has(name),
  );

  const enabledRaw = formData.get("espEnabled");
  const espEnabled =
    enabledRaw === "on" ||
    enabledRaw === "true" ||
    enabledRaw === "1";

  const providerRaw = formData.get("espProvider");
  const espProvider =
    typeof providerRaw === "string" && providerRaw.trim()
      ? providerRaw.trim()
      : null;

  const listRaw = formData.get("espListId");
  const espListId =
    typeof listRaw === "string" && listRaw.trim() ? listRaw.trim() : null;

  return {
    espEnabled,
    espProvider,
    espListId,
    rejectedSecretFields: [...rejectedSecretFields],
  };
}

const ALLOWED_ESP_PROVIDERS = new Set([
  "BEEHIIV",
  "KIT",
  "MAILCHIMP",
  "ACTIVECAMPAIGN",
  "HUBSPOT",
  "SENDGRID",
  "CUSTOM",
]);

export function validateEspConfigInput(input: {
  espEnabled: boolean;
  espProvider: string | null;
  espListId: string | null;
}): { ok: true } | { ok: false; error: string } {
  if (input.espEnabled && !input.espProvider) {
    return {
      ok: false,
      error: "Provider is required when ESP is enabled",
    };
  }

  if (
    input.espProvider &&
    !ALLOWED_ESP_PROVIDERS.has(input.espProvider)
  ) {
    return { ok: false, error: "Invalid ESP provider" };
  }

  if (input.espEnabled && !input.espListId) {
    return {
      ok: false,
      error: "List ID is required when ESP is enabled",
    };
  }

  return { ok: true };
}
