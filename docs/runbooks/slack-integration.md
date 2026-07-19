# Slack Incoming Webhook integration

ConferenceOS can post selected event activity to one Slack channel per event.
The integration uses Slack Incoming Webhooks directly with `fetch`; it does not
require a Slack SDK, OAuth app, or environment variable. A deployment still
requires only `DATABASE_URL`.

## Configure an event

1. In Slack, create or select an app for the workspace.
2. Open **Incoming Webhooks**, activate the feature, and choose **Add New
   Webhook to Workspace**.
3. Pick the destination channel and copy the generated
   `https://hooks.slack.com/services/...` URL. Slack Gov webhooks on
   `hooks.slack-gov.com` are also supported.
4. In ConferenceOS, open **Organizer → Event → Settings → Slack**.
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
