# Slack Incoming Webhook integration

ConferenceOS can post selected event activity to one Slack channel per event.
The integration uses Slack Incoming Webhooks directly with `fetch`; it does not
require a Slack SDK or OAuth app — no Slack-specific credential lives in
deployment env. It does, however, need `SECRETS_ENCRYPTION_KEY` in production
(see "Encrypt-at-rest" below) to seal the webhook URL at rest; that
requirement is app-wide, not Slack-specific, but this integration cannot
save a working webhook without it.

**Site-admin only (#658).** Provider integration configuration lives on the
platform's site-admin surfaces (`/organizer/admin/integrations`,
`/organizer/admin/esp`), not on a per-event organizer nav tab. The Slack
*destination channel* is a deliberate, documented per-event override
(different events may reasonably want different channels), so it is still
**stored and configured per event** — but saving or changing it always
requires the site-admin role: every mutation (`updateSlackIntegration`,
`testSlackIntegration`) calls `requireAdmin()`. The page itself uses the
broader `requireAdminOrDemoEvent()` (this app's standard demo-preview
pattern — an active demo session may view the page read-only, redacted
values, mutations blocked), but a plain event organizer without the
admin role or an active demo session cannot reach it either way. Discord
follows the identical page/mutation split.

**Site-admin status listing.** `/organizer/admin/integrations` also shows
which events have Slack/Discord connected and whether delivery is enabled
or paused. That listing never renders webhook URLs (encrypted credentials
stay off list views). Configure a channel from an event's Settings →
Slack/Discord as before.

ESP provider / list / enablement is deployment-wide on
`SiteIntegrationSettings` (Site Admin → ESP), not per event. Event ESP
pages remain for field mapping, signup routing, and bulk sync status.

## Configure an event

1. In Slack, create or select an app for the workspace.
2. Open **Incoming Webhooks**, activate the feature, and choose **Add New
   Webhook to Workspace**.
3. Pick the destination channel and copy the generated
   `https://hooks.slack.com/services/...` URL. Slack Gov webhooks on
   `hooks.slack-gov.com` are also supported.
4. As a site admin, open **Site administration → Integrations**
   (`/organizer/admin/integrations`) to see connection status across events,
   then open the event's **Settings → Slack** section
   (`/organizer/events/[slug]/settings?tab=slack`).
5. Paste the URL, select notification triggers, enable the integration, and
   save.
6. Select **Send test message**. A successful toast confirms Slack accepted the
   request; verify the message appeared in the intended channel.

The saved webhook is a credential. ConferenceOS displays only a configured/not
configured status after saving; it never reads the secret back into the page or
returns it from a Server Action. Replacing a webhook is one-way: paste and save
the new URL. Revoke a leaked URL in Slack, then replace it in ConferenceOS.

## Trigger behavior

- **Organizer announcements:** posts once after a broadcast delivers through at
  least one attendee channel.
- **New registrations:** posts when attendee inventory becomes confirmed. An
  abandoned pending checkout does not post. Individual, group, invoice,
  scholarship, Stripe, and API confirmation paths use the same event-scoped
  idempotency ledger.
- **CFP submissions:** posts after the proposal is stored successfully.
- **Ticket milestones:** posts once at 25%, 50%, 75%, and 100% of confirmed
  capacity. `Event.totalCapacity` is authoritative when set; otherwise the sum
  of ticket-type quantities is used. Milestones already reached when the
  integration is enabled are recorded as skipped and are not backfilled.

Slack delivery is a best-effort side effect after the primary database change
commits. A timeout or provider rejection never rolls back a registration, CFP
submission, or broadcast. Provider failures are eligible for an atomic retry
when the same idempotent producer is delivered again. A Stripe replay retries
only an existing failed delivery; it never creates a historical notification
that was absent because Slack was disabled at the original confirmation.
Successful and in-flight deliveries cannot be reclaimed. If execution stops
after Slack accepts a post but before ConferenceOS marks it sent, the ledger
remains `PENDING` and blocks automatic retries. This deliberately favors
at-most-once, best-effort delivery over risking a duplicate Slack post.

## Local test

The unit suite uses a mocked `fetch`, so it never sends to Slack:

```bash
npx vitest run tests/unit/slack.test.ts
```

For a real manual test, use a disposable Slack channel and a non-production
database, save its webhook in an event's Slack settings, then use **Send test
message**. Do not place webhook URLs in `.env`, fixtures, logs, screenshots,
issues, or pull-request text.

## Security boundary

Only HTTPS URLs on the exact `hooks.slack.com` or `hooks.slack-gov.com` hosts
with the three-segment `/services/.../.../...` webhook path are accepted.
Credentials, custom ports, queries, fragments, extra path segments, and
redirects are rejected to prevent server-side request forgery or host pivots.

### Encrypt-at-rest (`SECRETS_ENCRYPTION_KEY`, #502)

When `SECRETS_ENCRYPTION_KEY` is set (required in production via bootstrap),
`SlackIntegration.webhookUrl` is stored as an AES-256-GCM ciphertext blob
(`enc:v1:<base64url(iv||ciphertext||tag)>`), not the raw Incoming Webhook
URL. Server-only read paths open the secret just before posting to Slack.
Settings UI never receives the plaintext (or ciphertext) after save.

Generate a key once and reuse it for the life of the deployment:

```bash
openssl rand -base64 32
```

Set the same value in every environment that reads or writes Slack
integrations (Production, Preview if webhooks are tested there). Rotating the
key without re-sealing existing rows will break delivery until organizers
paste a new webhook or a re-encrypt migration is run.

#### Deploy / backfill step

1. Ensure `SECRETS_ENCRYPTION_KEY` is present in the target environment.
2. Deploy the release that includes seal-on-write / open-on-read.
3. New saves encrypt automatically. Pre-existing plaintext rows dual-read
   until sealed.
4. Run the one-time backfill against that database (dry-run first):

```bash
# Non-production DATABASE_URL; SECRETS_ENCRYPTION_KEY must match the app
npx tsx scripts/backfill-slack-webhook-encryption.ts          # dry-run
npx tsx scripts/backfill-slack-webhook-encryption.ts --apply  # write

# Production only after explicit ops approval (key match verified):
# BACKFILL_FORCE=1 npx tsx scripts/backfill-slack-webhook-encryption.ts --apply
```

The script refuses the production Neon host unless `BACKFILL_FORCE=1`. Do not
run it against live data casually; unit tests cover the planner without a
database.

#### Residual plaintext integration secrets — CORRECTED

This section previously said the org-level OAuth tokens on
`MetaMarketingConnection`, `GoogleAdsConnection`, and
`LinkedInMarketingConnection` "remain plaintext today" and that this issue
sealed Slack webhooks as the first consumer of `SECRETS_ENCRYPTION_KEY`.
That's stale: per `docs/runbooks/field-encryption.md`'s field inventory, all
five of those OAuth token columns are wired app-layer with `sealField`/
`SECRETS_ENCRYPTION_KEY`, the same mechanism this integration uses via
`sealSecret`. In any environment where `SECRETS_ENCRYPTION_KEY` is set
(required in production), new writes on any of these fields are sealed
today; only rows written before each field's own encryption landed (or
written in a local/dev environment with no key configured, per
`docs/runbooks/field-encryption.md`) can still hold plaintext until the
relevant backfill script runs (see
`scripts/backfill-field-encryption.ts` for the ad-channel fields,
`scripts/backfill-slack-webhook-encryption.ts` for Slack specifically,
`#95` for the umbrella tracking issue). Corrected during #658's PR review
after two independent findings (independent cross-vendor review) traced the
actual `connection.ts` source and `field-encryption.md`'s own inventory,
which directly contradicted this section as originally written.
