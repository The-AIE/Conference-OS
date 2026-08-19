/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Field-level encrypt-at-rest for sensitive PII and credentials (#95 / I-14).
 *
 * Builds on the AES-256-GCM primitives in `secrets-encryption` (same
 * `SECRETS_ENCRYPTION_KEY`, same `enc:v1:` wire format). Integration webhooks
 * stay on the secrets helpers; this module owns the broader sensitive-field
 * catalog and JSON-capable seal/open helpers.
 *
 * "Minimal-access": a database dump or Neon backup alone is not enough to read
 * sealed values — the deployment key is required to unlock them. Access control
 * (who may call open) remains the authz layer.
 *
 * Dual-read: values without the `enc:v1:` prefix are treated as legacy
 * plaintext so existing rows keep working until rewritten. When the key is
 * configured, writers always seal non-empty values.
 *
 * Empty string and null are stored as-is (never sealed) so disconnect paths
 * and truthiness checks on `accessToken` stay correct.
 *
 * Key material: `SECRETS_ENCRYPTION_KEY` only — never hardcode or commit keys.
 * Generate with: `openssl rand -base64 32`.
 */

import {
  SECRET_AAD,
  SecretsEncryptionError,
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
  isSecretsEncryptionConfigured,
  openSecret,
  sealSecret,
  SECRETS_ENCRYPTION_PREFIX,
} from '@/lib/secrets-encryption';

export {
  SECRETS_ENCRYPTION_PREFIX,
  SecretsEncryptionError,
  isEncryptedSecret,
  isSecretsEncryptionConfigured,
};

/**
 * AAD (additional authenticated data) binds ciphertext to a specific field so
 * a sealed blob cannot be copied between columns without detection.
 *
 * Inventory covers I-14 scope + schema-marked OAuth token columns. Wire paths
 * only for fields listed as "wired" in docs/runbooks/field-encryption.md.
 */
export const FIELD_AAD = {
  // ── OAuth / marketing connection tokens (schema comments → #95) ──
  LINKEDIN_ACCESS_TOKEN: 'LinkedInMarketingConnection.accessToken',
  LINKEDIN_REFRESH_TOKEN: 'LinkedInMarketingConnection.refreshToken',
  META_ACCESS_TOKEN: 'MetaMarketingConnection.accessToken',
  GOOGLE_ADS_ACCESS_TOKEN: 'GoogleAdsConnection.accessToken',
  GOOGLE_ADS_REFRESH_TOKEN: 'GoogleAdsConnection.refreshToken',

  // ── Contracts (I-14) ──
  EVENT_SPONSOR_CONTRACT_URL: 'EventSponsor.contractUrl',

  // ── Site-level integration settings (#658) ──
  SITE_WEBINAR_API_KEY: 'SiteIntegrationSettings.webinarApiKey',

  // ── CE / professional PII (schema comment → #95) ──
  CE_LICENSE_IDS_JSON: 'CeParticipantProfile.licenseIdsJson',

  // ── Registration dietary / special-needs answers (I-14) ──
  // Stored in RegistrationAnswer.value (Json). Seal the JSON-serialized
  // answer string under this AAD when the question is classified sensitive.
  REGISTRATION_ANSWER_SENSITIVE: 'RegistrationAnswer.value.sensitive',

  // ── Lead-capture / booth staff (I-14) ──
  // #1249 stores BoothStaffToken credentials as one-way SHA-256 (tokenHash),
  // not sealField. Keep these AAD reservations for a future reversible secret
  // in this area (e.g. admin-readable webhook/API material) — do not repurpose
  // or delete; do not use for the bearer scanning token itself.
  BOOTH_STAFF_TOKEN: 'BoothStaffToken.token',
  LEAD_CAPTURE_TOKEN: 'LeadCapture.token',

  // ── Lead contact PII (#1120 / F-39) ──
  // Captured attendee contact fields. Not lookup keys: Lead is never queried
  // by these columns (dedup is capturedByTokenId+idempotencyKey; listing
  // orders by capturedAt). CrmContact.email stays plaintext and out of scope.
  //
  // Seal/open bind these to EventSponsor.id via bindLeadFieldAad so a
  // blob cannot be copied across sponsors (authorization is
  // eventSponsorId-scoped). Field-only AAD was never used in production —
  // Lead encryption shipped on this branch and the operator backfill has
  // not run. No decrypt fallback to field-only AAD.
  LEAD_FIRST_NAME: 'Lead.firstName',
  LEAD_LAST_NAME: 'Lead.lastName',
  LEAD_EMAIL: 'Lead.email',
  LEAD_COMPANY_NAME: 'Lead.companyName',
  LEAD_JOB_TITLE: 'Lead.jobTitle',

  // Integration secrets remain on SECRET_AAD (re-exported for catalog unity).
  SLACK_WEBHOOK_URL: SECRET_AAD.SLACK_WEBHOOK_URL,
  DISCORD_WEBHOOK_URL: SECRET_AAD.DISCORD_WEBHOOK_URL,
} as const;

export type FieldAad = (typeof FIELD_AAD)[keyof typeof FIELD_AAD];

/**
 * Bind a Lead field AAD to an EventSponsor so ciphertext cannot be opened
 * under a different sponsor. `tenantId` is EventSponsor.id — leads are
 * always sponsor-scoped; same-event cross-sponsor transplant must fail.
 * Organization is a site singleton in this product.
 *
 * No production rows exist under field-only or event-id AAD (backfill
 * has not run), so open paths do not fall back to those strings.
 */
export function bindLeadFieldAad(fieldAad: string, tenantId: string): string {
  const field = fieldAad.trim();
  const tenant = tenantId.trim();
  if (!field) {
    throw new SecretsEncryptionError('Lead field AAD is required');
  }
  if (!tenant) {
    throw new SecretsEncryptionError(
      'Lead contact encryption requires an eventSponsorId in AAD'
    );
  }
  return `${field}:${tenant}`;
}

/**
 * Seal a UTF-8 field for persistence.
 * - null/undefined → null
 * - '' → '' (never sealed; keeps disconnect/truthiness semantics)
 * - already sealed → re-sealed under the given AAD when key is set
 * - plaintext → enc:v1:… when key is set; plaintext when not (local/dev)
 */
export function sealField(
  value: string | null | undefined,
  aad: string
): string | null {
  if (value == null) return null;
  if (value === '') return '';
  return sealSecret(value, aad);
}

/**
 * Open a stored field: decrypt sealed blobs, pass through legacy plaintext.
 * null/undefined → null; '' → ''.
 */
export function openField(
  stored: string | null | undefined,
  aad: string
): string | null {
  if (stored == null) return null;
  if (stored === '') return '';
  return openSecret(stored, aad);
}

/**
 * Require a non-null opened value (throws SecretsEncryptionError on decrypt
 * failure). Use when the caller must have the live secret.
 */
export function openFieldRequired(
  stored: string | null | undefined,
  aad: string
): string {
  const opened = openField(stored, aad);
  if (opened == null || opened === '') {
    throw new SecretsEncryptionError('Expected a non-empty sealed field value');
  }
  return opened;
}

/**
 * Seal a JSON-serializable value for storage in a Prisma Json column.
 * Wire form is a JSON string: the encrypted `enc:v1:…` blob (or plaintext
 * JSON text when the key is unset). Callers assign the returned string as the
 * Json column value.
 *
 * Dual-read on open accepts either a sealed string or a raw JSON value
 * (legacy rows written before encryption).
 */
export function sealJsonField(value: unknown, aad: string): string {
  const plaintext =
    typeof value === 'string' ? value : JSON.stringify(value ?? null);
  if (plaintext === '') return '';
  return sealSecret(plaintext, aad);
}

/**
 * Open a Json-column field that may be sealed (string starting with enc:v1:)
 * or legacy structured JSON (object/array/string/number/boolean/null).
 */
export function openJsonField<T = unknown>(
  stored: unknown,
  aad: string
): T | null {
  if (stored == null) return null;

  if (typeof stored === 'string') {
    if (stored === '') return '' as T;
    if (isEncryptedSecret(stored)) {
      const opened = decryptSecret(stored, aad);
      try {
        return JSON.parse(opened) as T;
      } catch {
        // Sealed a plain string (not JSON) — return the string itself.
        return opened as T;
      }
    }
    // Legacy: Json column held a JSON-encoded string, or a plain string value.
    try {
      return JSON.parse(stored) as T;
    } catch {
      return stored as T;
    }
  }

  // Legacy structured Json (object / array / number / boolean).
  return stored as T;
}

/**
 * Encrypt plaintext when the key is present; throws if key is required for
 * this write path but missing. Prefer sealField for dual-mode writers.
 */
export function encryptField(plaintext: string, aad: string): string {
  if (plaintext === '') {
    throw new SecretsEncryptionError(
      'encryptField refuses empty string; store empty fields unsealed'
    );
  }
  return encryptSecret(plaintext, aad);
}

/**
 * Decrypt a sealed field; throws if not sealed or auth fails.
 */
export function decryptField(sealed: string, aad: string): string {
  return decryptSecret(sealed, aad);
}

/**
 * Whether a stored Json cell is a sealed field blob (not structured Json).
 */
export function isSealedJsonField(stored: unknown): boolean {
  return typeof stored === 'string' && isEncryptedSecret(stored);
}
