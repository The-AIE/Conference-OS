#!/usr/bin/env tsx
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Conference OS — Install Bootstrap / Doctor
 * ============================================
 * Validates a fresh install (local or production) and tells you exactly what
 * is missing and how to fix it. Safe to run anywhere: read-only except for an
 * optional `SELECT 1` against the database.
 *
 *   npm run bootstrap             # validate current environment
 *   npm run bootstrap -- --prod   # validate against production requirements
 *
 * Exit codes: 0 = ready, 1 = required items missing.
 * Setup order and per-service instructions: docs/runbooks/production-setup.md
 */

import { execSync } from 'child_process';
import { isMainModule } from './lib/is-main.mjs';
import { vercelSuppliesPublicAppUrl } from './build-app-url.mjs';

export { vercelSuppliesPublicAppUrl };
import template from '../config/install-database-map.json';
import { resolveOperatorIdentifiers } from './lib/operator-identifiers.mjs';
import { isUsableSender } from '../src/lib/resend';
import { isAllowlistedCaptureMailbox } from '../src/lib/mail-capture';
let databaseChecks: typeof import('../src/lib/database-url') | undefined;
import { safeGaMeasurementId, safeLinkedinPartnerId, safeMetaPixelId } from '../src/lib/analytics-ids';
import { parseMetaCapiGatewayHosts } from '../src/lib/meta-capi-gateway';
import { requiresSigningSecret } from '../src/lib/hmac-signing-secret';
import { isProductionSecretsEnvironment, requiresSecretsEncryptionKey, validateSecretsEncryptionKey } from '../src/lib/secrets-encryption-key-guard';
import { erasureKeyRejection } from '../src/lib/data-subject-rights/alias';

type Level = 'required' | 'required-prod' | 'required-secrets' | 'feature' | 'optional';
interface Check {
  key: string;
  level: Level;
  feature?: string;
  hint: string;
  validate?: (v: string) => string | null; // return error string or null
}

const PLACEHOLDER = /placeholder|changeme|xxx|your[-_]/i;
const isProd = process.argv.includes('--prod')
  || process.env.VERCEL_ENV === 'production'
  || process.env.NEXT_PUBLIC_APP_ENV === 'production';
const requiresSecrets = process.argv.includes('--prod') || isProductionSecretsEnvironment();
const isStaging = !isProd && (
  process.argv.includes('--staging')
  || process.env.NEXT_PUBLIC_APP_ENV === 'staging'
);

/**
 * DATABASE_URL: postgres scheme + TLS for remote hosts (#503).
 * Localhost / loopback may omit sslmode; ALLOW_INSECURE_DATABASE_URL=1
 * is the deliberate escape hatch for non-TLS remote targets.
 * Isolation soft-check for Production host outside Vercel production (#229).
 */
function validateDatabaseUrl(value: string): string | null {
  try { return validateDatabaseUrlWithInventory(value); }
  catch { return 'Database safety inventory is unavailable; database operations refused'; }
}
function validateDatabaseUrlWithInventory(value: string): string | null {
  if (!databaseChecks) return 'Database safety inventory is unavailable; database operations refused';
  const { validateDatabaseUrlTls, validateNonProductionDatabaseIsolation } = databaseChecks;
  if (!value.startsWith('postgres')) return 'not a postgres:// URL';
  const tlsError = validateDatabaseUrlTls(value, {
    allowInsecure: process.env.ALLOW_INSECURE_DATABASE_URL === '1',
  });
  if (tlsError) return tlsError;
  // Soft isolation signal for doctor (hard fail is on Vercel via db.ts / build.mjs).
  // Local Production doctor: ALLOW_PRODUCTION_DATABASE_URL=1 or --prod.
  const isolationError = validateNonProductionDatabaseIsolation(value, {
    vercelEnv: process.env.VERCEL_ENV,
    allowProductionDatabaseUrl:
      process.env.ALLOW_PRODUCTION_DATABASE_URL === '1' || isProd,
  });
  if (isolationError) return isolationError;
  return null;
}

function validateKeyPrefix(
  value: string,
  defaultPrefix: string,
  productionPrefix: string,
) {
  const requiredPrefix = isProd ? productionPrefix : defaultPrefix;
  if (value.startsWith(requiredPrefix)) return null;
  return isProd
    ? `production key must start with ${productionPrefix}`
    : `should start with ${defaultPrefix}`;
}

/**
 * Stripe secret keys: production requires sk_live_; non-production requires
 * sk_test_ and hard-rejects sk_live_ so beta can never take real money (#309).
 */
function validateStripeSecretKey(value: string): string | null {
  if (isProd) {
    if (value.startsWith('sk_live_')) return null;
    return 'production key must start with sk_live_';
  }
  if (value.startsWith('sk_live_')) {
    return 'non-production must not use live Stripe keys (sk_live_); use sk_test_';
  }
  if (value.startsWith('sk_test_')) return null;
  return 'should start with sk_test_';
}

/**
 * Stripe publishable keys: production requires pk_live_; non-production
 * requires pk_test_ and hard-rejects pk_live_ (#309).
 */
function validateStripePublishableKey(value: string): string | null {
  if (isProd) {
    if (value.startsWith('pk_live_')) return null;
    return 'production key must start with pk_live_';
  }
  if (value.startsWith('pk_live_')) {
    return 'non-production must not use live Stripe keys (pk_live_); use pk_test_';
  }
  if (value.startsWith('pk_test_')) return null;
  return 'should start with pk_test_';
}

/** Stripe key misconfiguration is always a hard failure when the var is set. */
const STRIPE_HARD_FAIL_KEYS = new Set([
  'STRIPE_SECRET_KEY',
  'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY',
]);

function hasValidKey(
  value: string | undefined,
  defaultPrefix: string,
  productionPrefix: string,
) {
  return Boolean(
    value
    && value.trim()
    && !PLACEHOLDER.test(value)
    && !validateKeyPrefix(value, defaultPrefix, productionPrefix),
  );
}

const CHECKS: Check[] = [
  { key: 'DATABASE_URL', level: 'required', hint: 'Neon **pooled** (PgBouncer) connection string with sslmode=require — host should contain -pooler. Preview/Development must use a verified nonproduction target; never seed or reset Production. Runtime appends connection_limit=1 + pgbouncer=true when missing (src/lib/db.ts). See docs/runbooks/query-indexes.md.',
    validate: v => {
      const tlsError = validateDatabaseUrl(v);
      if (tlsError) return tlsError;
      // Soft signal only for neon hosts: pooler is required under serverless load.
      if (v.includes('neon') && !v.includes('-pooler') && !v.includes('pgbouncer=true')) {
        return 'Neon URL looks non-pooled — use the pooler host (…-pooler…) for serverless';
      }
      return null;
    } },
  { key: 'NEXT_PUBLIC_APP_URL', level: 'required', hint: 'Canonical deployment URL, no trailing slash.',
    validate: v => v.startsWith('http') && !v.endsWith('/') ? null : 'must start with http(s) and have no trailing slash' },
  { key: 'TRUSTED_PROXY_HOPS', level: 'feature', feature: 'Trusted reverse proxy',
    hint: 'Exact trusted proxy count; isolate the origin. 0 ignores forwarding headers outside Vercel. See docs/user/self-hosting.md.',
    validate: v => /^(0|[1-9]\d*)$/.test(v) && Number.isSafeInteger(Number(v)) ? null : 'must be a nonnegative safe integer' },

  { key: 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', level: 'required-prod', hint: 'Clerk dashboard → API Keys. Without configured keys, protected routes fail closed to /setup-required.',
    validate: v => validateKeyPrefix(v, 'pk_', 'pk_live_') },
  { key: 'CLERK_SECRET_KEY', level: 'required-prod', hint: 'Clerk dashboard → API Keys.',
    validate: v => validateKeyPrefix(v, 'sk_', 'sk_live_') },
  { key: 'STRIPE_SECRET_KEY', level: 'required-prod', hint: 'Stripe dashboard → Developers → API keys. Use sk_live_ in production; sk_test_ only outside production.',
    validate: validateStripeSecretKey },
  { key: 'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', level: 'required-prod', hint: 'Stripe dashboard → Developers → API keys. Use pk_live_ in production; pk_test_ only outside production.',
    validate: validateStripePublishableKey },
  { key: 'STRIPE_INVOICE_DUE_DATE_HOLDS', level: 'feature', feature: 'Finite Stripe invoice reservation reads', hint: 'Default off. Only exact true enables finite invoice reservation reads; does not enable issuance.' },
  { key: 'STRIPE_WEBHOOK_SECRET', level: 'required-prod', hint: 'Create webhook endpoint for /api/webhooks/stripe, copy signing secret (whsec_...).',
    validate: v => v.startsWith('whsec_') ? null : 'should start with whsec_' },
  { key: 'RESEND_API_KEY', level: 'required-prod', hint: 'resend.com → API Keys; verify sending domain first (see docs/runbooks/email-deliverability.md).',
    validate: v => v.startsWith('re_') ? null : 'should start with re_' },
  { key: 'RESEND_FROM_EMAIL', level: 'feature', feature: 'Transactional email',
    hint: 'Required for default-sender email with RESEND_API_KEY; explicit event/support senders can send without it. Use a verified non-reserved domain.',
    validate: v => isUsableSender(v) ? null : 'must be a usable sender on a non-reserved domain' },
  { key: 'MAIL_CAPTURE_MODE', level: 'feature', feature: 'Non-production mail capture',
    hint: 'Set to capture outside production, or to force the in-memory sink. Unset with no MAIL_CAPTURE_TO fails closed when VERCEL_ENV is not production.',
    validate: v => v.trim().toLowerCase() === 'capture' ? null : 'must be capture when set' },
  { key: 'MAIL_CAPTURE_TO', level: 'feature', feature: 'Non-production mail redirect',
    hint: 'Allowlisted test inbox. Outside production, sendEmail rewrites every recipient to this mailbox when MAIL_CAPTURE_MODE is not capture.',
    validate: v => isAllowlistedCaptureMailbox(v) ? null : 'must be a single mailbox address' },
  { key: 'RESEND_WEBHOOK_SECRET', level: 'feature', feature: 'Email bounce/complaint + support inbound',
    hint: 'resend.com → Webhooks → endpoints /api/webhooks/resend and /api/inbound-email; copy signing secret (#97 / #877).' },
  { key: 'SUPPORT_INBOUND_DOMAIN', level: 'feature', feature: 'Support desk inbound email',
    hint: 'Receiving domain (e.g. support.example.com) for default queue addresses; MX must point at Resend (#877).' },
  { key: 'CRON_SECRET', level: 'required-prod', hint: 'openssl rand -hex 32 — protects cron endpoints.',
    validate: v => v.length >= 32 ? null : 'use at least 32 chars' },
  { key: 'NEXTAUTH_SECRET', level: 'optional', hint: 'openssl rand -base64 32. Production boot requires this or CLERK_SECRET_KEY; public development fallbacks are refused.' },
  { key: 'CONFIRMATION_TOKEN_SECRET', level: 'optional', hint: 'Optional override; otherwise NEXTAUTH_SECRET or CLERK_SECRET_KEY.' },
  { key: 'EVENT_ACCESS_SECRET', level: 'optional', hint: 'Optional override; otherwise NEXTAUTH_SECRET or CLERK_SECRET_KEY.' },

  { key: 'SECRETS_ENCRYPTION_KEY', level: 'required-secrets', hint: 'openssl rand -base64 32 — encrypts integration secrets + sensitive fields at rest (#502/#95).',
    validate: v => validateSecretsEncryptionKey({ ...process.env, SECRETS_ENCRYPTION_KEY: v }) },
  { key: 'DATA_SUBJECT_ERASURE_KEY', level: 'feature', feature: 'Data-subject erasure and export',
    hint: 'openssl rand -hex 32. REQUIRED for erasure and export; unset or invalid means both fail closed before writing. App boot remains available. Watchdog skips legacy plaintext rows with ERASURE_KEY_UNAVAILABLE and continues keyed rows. Keyed HMAC for erased mailboxes and the ledger reference (#409). Use at least 32 decoded bytes: 64 hex characters (complete byte pairs), or 32 UTF-8 bytes for a non-hex key.',
    validate: (value) => {
      const problem = erasureKeyRejection(value);
      if (!problem || value.trim().length === 0) return null;
      return problem;
    } },
  { key: 'INNGEST_EVENT_KEY', level: 'feature', feature: 'Reminders/scheduled jobs', hint: 'app.inngest.com → keys.' },
  { key: 'INNGEST_SIGNING_KEY', level: 'feature', feature: 'Reminders/scheduled jobs', hint: 'app.inngest.com → keys.' },
  { key: 'INNGEST_APP_ID', level: 'feature', feature: 'Reminders/scheduled jobs', hint: 'Inngest app id; default conference-os. Set a distinct value per Vercel project (#2004).' },
  { key: 'MCP_SYNTHETIC_CHECK_API_KEY', level: 'feature', feature: 'MCP synthetic monitoring', hint: 'Dedicated cos_… API key for the 5-minute tools/list probe (#1265). Unset = silent no-op. See docs/runbooks/mcp-monitoring.md.' },
  { key: 'TWILIO_ACCOUNT_SID', level: 'feature', feature: 'SMS suite', hint: 'console.twilio.com. Remember A2P 10DLC registration for US delivery.' },
  { key: 'TWILIO_AUTH_TOKEN', level: 'feature', feature: 'SMS suite', hint: 'console.twilio.com.' },
  { key: 'TWILIO_PHONE_NUMBER', level: 'feature', feature: 'SMS suite', hint: 'E.164 format, e.g. +19195551234.',
    validate: v => /^\+\d{8,15}$/.test(v) ? null : 'must be E.164 (+12345678900)' },
  { key: 'ANTHROPIC_API_KEY', level: 'feature', feature: 'AI support chatbot', hint: 'console.anthropic.com.' },
  { key: 'UPLOADTHING_TOKEN', level: 'feature', feature: 'Uploads (maps/photos/assets)', hint: 'uploadthing.com dashboard.' },
  { key: 'SCHOLARSHIP_PROGRAMS_JSON', level: 'feature', feature: 'Scholarship program copy', hint: 'Required per-event copy for production scholarship pages; missing/invalid entries fail closed. Local/test may use generic copy. See config/examples/scholarship-programs.example.json.' },
  { key: 'VERCEL_TEAM_ID', level: 'feature', feature: 'Hosting inventory', hint: 'Required by ata-preview-rule --live.' },
  { key: 'CONFERENCEOS_DATABASE_IDENTIFIERS', level: 'feature', feature: 'Database safety inventory',
    hint: 'Required before protected database operations and nonlocal Preview/Development connections; ordinary production imports and local loopback connections need no inventory. See config/database-identifiers.example.json.',
    validate: v => {
      try {
        resolveOperatorIdentifiers(template, { CONFERENCEOS_DATABASE_IDENTIFIERS: v });
        return null;
      } catch {
        return 'must be a JSON object with every valid install identifier slot';
      }
    } },
  { key: 'IMAGE_REMOTE_HOSTS', level: 'feature', feature: 'Remote image hosts',
    hint: 'Optional comma-separated hostnames (no scheme) for CSP img-src and next/image remotePatterns. Read at build time by next.config.ts. Example: cdn.example.org' },
  { key: 'TRACKER_VENDORS', level: 'feature', feature: 'Site-wide analytics',
    hint: 'Comma-separated vendors to enable: ga, meta, linkedin. A valid SITE_* id enables that vendor too. Empty leaves analytics off. Event-level ids load only for enabled vendors, and only after the visitor accepts cookies.',
    validate: v => {
      const bad = v.split(',').map(s => s.trim().toLowerCase()).filter(s => s && s !== 'ga' && s !== 'meta' && s !== 'linkedin');
      return bad.length ? `unknown tracker vendor: ${bad.join(', ')}` : null;
    } },
  { key: 'SITE_GA_MEASUREMENT_ID', level: 'feature', feature: 'Site-wide analytics', hint: 'Optional GA4 measurement id (G-XXXXXXXX) on every public page. Loads only after cookie consent. Server-only.',
    validate: v => safeGaMeasurementId(v) ? null : 'expected a GA4 id like G-XXXXXXXXXX' },
  { key: 'SITE_META_PIXEL_ID', level: 'feature', feature: 'Site-wide analytics', hint: 'Optional numeric Meta pixel id on every public page. Loads only after cookie consent, and only on production (or when VERCEL_ENV is unset). Server-only.',
    validate: v => safeMetaPixelId(v) ? null : 'expected a numeric pixel id' },
  { key: 'SITE_LINKEDIN_PARTNER_ID', level: 'feature', feature: 'Site-wide analytics', hint: 'Optional LinkedIn Insight partner id used on event pages that do not set their own. Enables the linkedin vendor. Server-only.',
    validate: v => safeLinkedinPartnerId(v) ? null : 'expected a numeric partner id' },
  { key: 'META_CAPI_GATEWAY_HOSTS', level: 'feature', feature: 'Site-wide analytics', hint: "Optional comma-separated Meta Conversions API Gateway hostnames from the pixel's signals config; added to CSP connect-src.",
    validate: v => {
      const { rejected } = parseMetaCapiGatewayHosts(v);
      return rejected.length ? `not exact hostnames (no scheme, port, wildcard or IP): ${rejected.join(', ')}` : null;
    } },
  { key: 'NEXT_PUBLIC_UMAMI_SCRIPT_URL', level: 'feature', feature: 'Umami analytics', hint: 'Your Umami instance script URL.' },
  { key: 'NEXT_PUBLIC_POSTHOG_KEY', level: 'feature', feature: 'PostHog product analytics', hint: 'PostHog project API key (phc_...).' },
  { key: 'NEXT_PUBLIC_UMAMI_WEBSITE_ID', level: 'feature', feature: 'Umami analytics', hint: 'Website ID from Umami.' },
  { key: 'BEEHIIV_API_KEY', level: 'feature', feature: 'ESP: Beehiiv', hint: 'developers.beehiiv.com.' },
  { key: 'MONDAY_API_TOKEN', level: 'feature', feature: 'Monday.com tickets/CRM', hint: 'monday.com admin → API.' },
  { key: 'TWENTY_API_KEY', level: 'feature', feature: 'Twenty CRM export', hint: 'Twenty Settings → API & Webhooks; 100 req/min, batch 60; never client-expose.' },
  { key: 'TWENTY_BASE_URL', level: 'feature', feature: 'Twenty CRM export', hint: 'Optional; default https://api.twenty.com; set for self-hosted.' },
  { key: 'HUBSPOT_ACCESS_TOKEN', level: 'feature', feature: 'Lead sync: HubSpot', hint: 'HubSpot private app token with crm.objects.contacts write.' },
];

const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s.padEnd(n));

export async function main() {
// Keep the catalog available when inventory prevents loading database guards.
// No probe or database warning helper runs unless those guards loaded successfully.
try {
  databaseChecks = await import('../src/lib/database-url');
} catch { /* fail closed: DATABASE_URL validation refuses operations below */ }
let missingRequired = 0;
const rows: string[] = [];
const featureGaps = new Map<string, string[]>();

for (const c of CHECKS) {
  const raw = process.env[c.key];
  const treatRequired = c.level === 'required' || (c.level === 'required-prod' && isProd)
    || (c.level === 'required-secrets' && (requiresSecrets || requiresSecretsEncryptionKey()));
  let status: string;
  let note = '';

  if (c.key === 'NEXT_PUBLIC_APP_URL' && (!raw || raw.trim() === '')) {
    const supplied = vercelSuppliesPublicAppUrl(process.env);
    if (supplied.satisfied) {
      status = '✓';
      note = `Satisfied by ${supplied.source} because VERCEL=1. An explicit NEXT_PUBLIC_APP_URL is still preferred for custom domains.`;
      rows.push(`${pad(status, 15)} ${pad(c.key, 36)} ${note}`);
      continue;
    }
  }

  if (!raw || raw.trim() === '') {
    status = treatRequired ? '✗ MISSING' : (c.level === 'feature' || c.level === 'optional') ? '○ unset' : '△ unset (ok outside prod)';
    if (treatRequired) missingRequired++;
    if (c.level === 'feature' && c.feature) {
      featureGaps.set(c.feature, [...(featureGaps.get(c.feature) ?? []), c.key]);
    }
    note = c.hint;
  } else if (PLACEHOLDER.test(raw)) {
    const hardFail = treatRequired || c.key === 'DATA_SUBJECT_ERASURE_KEY';
    status = hardFail ? '✗ PLACEHOLDER' : '△ placeholder';
    if (hardFail) missingRequired++;
    note = 'Contains a placeholder value. ' + c.hint;
  } else {
    const err = c.validate?.(raw) ?? null;
    if (err) {
      // Stripe live keys off production are never soft-warn-only (#309).
      const hardFail = treatRequired
        || STRIPE_HARD_FAIL_KEYS.has(c.key)
        || c.key === 'DATA_SUBJECT_ERASURE_KEY';
      status = hardFail ? '✗ INVALID' : '△ check';
      if (hardFail) missingRequired++;
      note = err;
    } else {
      status = '✓';
    }
  }
  rows.push(`${pad(status, 15)} ${pad(c.key, 36)} ${note}`);
}

if ((process.argv.includes('--prod') || requiresSigningSecret()) && !process.env.NEXTAUTH_SECRET?.trim() && !process.env.CLERK_SECRET_KEY?.trim()) {
  missingRequired++;
  rows.push('✗ MISSING       Shared capability signing: set NEXTAUTH_SECRET or CLERK_SECRET_KEY.');
}

console.log(`\nConference OS bootstrap doctor — mode: ${isProd ? 'PRODUCTION' : isStaging ? 'STAGING' : 'development'}\n`);
console.log(pad('STATUS', 15) + ' ' + pad('VARIABLE', 36) + ' NOTE');
console.log('─'.repeat(110));
rows.forEach(r => console.log(r));

// ── Database connectivity + migration status ────────────────────────────────
return (async () => {
  if (databaseChecks && process.env.DATABASE_URL?.startsWith('postgres') && !validateDatabaseUrl(process.env.DATABASE_URL)) {
    try {
      // Imported lazily on purpose: this doctor script runs in environments
      // with no database configured, and pulling in the client (and its
      // adapter) unconditionally would cost startup time for nothing.
      const { createPrismaClient } = await import('@/lib/prisma-factory');
      const prisma = createPrismaClient();
      await prisma.$queryRaw`SELECT 1`;
      console.log('\n✓ Database reachable');
      const events = await prisma.event.count().catch(() => null);
      if (events === null) {
        console.log(isProd
          ? '△ Schema not applied — stop and reconcile production migration history under #89; do not run migrate deploy.'
          : '△ Schema not applied — use the documented migration path only after confirming this is an isolated non-production database.');
      } else {
        console.log(`✓ Schema present (${events} event${events === 1 ? '' : 's'})`);
        if (events === 0) console.log('○ Empty database — seed sample data with: npm run seed   (DEV ONLY — the seeder wipes all data)');
      }
      await prisma.$disconnect();
    } catch (e) {
      const firstLine = (e as Error).message.split('\n')[0];
      console.log(`\n✗ Database unreachable: ${firstLine}`);
      const rotationHint = databaseChecks.databaseAuthFailureHint((e as Error).message);
      if (rotationHint) {
        console.log(`  → ${rotationHint}`);
      }
      missingRequired++;
    }
    try {
      const out = execSync('npx prisma migrate status', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 });
      const line = out.split('\n').find(l => l.includes('migration') || l.includes('up to date'));
      if (line) console.log(`○ ${line.trim()}`);
    } catch { /* no migrations dir yet — baseline pending (BACKLOG S-3) */ }
  }

  // ── Safety warnings ─────────────────────────────────────────────────────
  console.log('\nWarnings:');
  if (databaseChecks && (!process.env.DATABASE_URL || !validateDatabaseUrl(process.env.DATABASE_URL))) {
  const { validateCanonicalDatabaseUrlSource, listPresentLegacyDatabaseUrlKeys, isProductionDatabaseHost } = databaseChecks;
  const legacySourceError = validateCanonicalDatabaseUrlSource(process.env);
  if (legacySourceError) {
    console.log(`⚠ DATABASE_URL ${legacySourceError}`);
    missingRequired++;
  } else {
    const legacyPresent = listPresentLegacyDatabaseUrlKeys(process.env);
    if (legacyPresent.length > 0 && process.env.DATABASE_URL) {
      console.log(
        `○ Legacy/sidecar DB URL keys present but ignored (app reads DATABASE_URL only): ${legacyPresent.join(', ')}`
      );
    }
  }
  if (!isProd && isProductionDatabaseHost(process.env.DATABASE_URL)) {
    console.log(
      '⚠ DATABASE_URL host matches Production Neon marker. Non-prod must use conference-os-nonprod (#88/#229). ' +
        'NEVER run `npm run seed` against production. Deliberate Production doctor: ALLOW_PRODUCTION_DATABASE_URL=1.'
    );
  }
  if (isStaging) {
    if (process.env.STRIPE_SECRET_KEY?.startsWith('sk_live')) console.log('⚠ STAGING is using a LIVE Stripe key — use sk_test_ on staging.');
    if (process.env.DATABASE_URL === process.env.PRODUCTION_DATABASE_URL || process.env.DATABASE_URL?.includes('production'))
      console.log('⚠ STAGING appears to point at the production database. Staging must use a verified Production-isolated nonproduction database.');
  }
  if (isProd && process.env.STRIPE_SECRET_KEY?.startsWith('sk_test')) console.log('⚠ PRODUCTION is using a TEST Stripe key.');
  if (!isProd && process.env.DATABASE_URL?.includes('prod') && !isProductionDatabaseHost(process.env.DATABASE_URL)) {
    console.log('⚠ DATABASE_URL looks like production while running in dev mode. NEVER run `npm run seed` against production — it deletes everything.');
  }
  }
  const dbUrl = process.env.DATABASE_URL ?? '';
  if (
    dbUrl.includes('neon') &&
    !dbUrl.includes('-pooler') &&
    !dbUrl.includes('pgbouncer=true')
  ) {
    console.log(
      '⚠ DATABASE_URL is a Neon direct (non-pooler) endpoint. Vercel serverless needs the pooled host + connection_limit=1 (docs/runbooks/query-indexes.md).'
    );
  }
  const clerkOk = hasValidKey(
    process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
    'pk_',
    'pk_live_',
  ) && hasValidKey(process.env.CLERK_SECRET_KEY, 'sk_', 'sk_live_');
  if (!clerkOk) {
    console.log('⚠ Clerk not fully configured → protected routes fail closed to /setup-required. Configure a valid matched key pair before authenticated use.');
  }
  if (process.env.TWILIO_ACCOUNT_SID && isProd) {
    console.log('○ Twilio set — confirm A2P 10DLC brand & campaign are APPROVED, or US SMS will not deliver reliably.');
  }

  if (featureGaps.size) {
    console.log('\nFeatures currently disabled (set their variables to enable):');
    for (const [feature, keys] of featureGaps) console.log(`  · ${feature}: ${keys.join(', ')}`);
  }

  console.log('\n' + (missingRequired
    ? `✗ NOT READY — ${missingRequired} required item(s) missing. See docs/runbooks/production-setup.md`
    : '✓ READY — all required configuration present.'));
  return missingRequired ? 1 : 0;
})();
}

if (isMainModule(import.meta.url)) {
  void main().then(code => process.exit(code));
}
