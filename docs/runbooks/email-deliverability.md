# Runbook: Email deliverability (SPF / DKIM / DMARC + warm-up)

Audience: Mark (or any operator with DNS access) standing up production email
before large organizer broadcasts. Code agents **cannot** publish DNS records
at the registrar — this document is the operator checklist and the exact
record shapes to paste once Resend issues them.

**Tracking:** GitHub #97 / backlog I-4.  
**ESP in Conference OS:** [Resend](https://resend.com) (`RESEND_API_KEY`,
`src/lib/resend.ts`).  
**Non-production sink:** outside production (`VERCEL_ENV=production`,
`NEXT_PUBLIC_APP_ENV=production`, or `NODE_ENV=production` except on
Vercel preview/development), or whenever `MAIL_CAPTURE_MODE=capture`,
`sendEmail` never delivers to the original recipient. Set `MAIL_CAPTURE_MODE=capture` to store the message in memory
(readable by tests and `GET /api/mail-capture` with
`Authorization: Bearer $CRON_SECRET`; the read returns the serving
instance's in-memory captures), or set `MAIL_CAPTURE_TO` to one
allowlisted test inbox. If neither is set outside production, the send fails
closed. A missing `RESEND_API_KEY` skip is not a capture.  
**Default From identity in code today:**
`Conference OS <noreply@example.invalid>`, used only when nothing else is
configured. A keyed install requires `RESEND_FROM_EMAIL` on a domain verified
in Resend. Invalid or reserved-domain senders refuse delivery. The app checks syntax;
Resend verifies domain ownership. Organizer broadcasts and their test sends resolve From with
`resolveBroadcastFrom` (`src/lib/resend.ts`): the event's Resend
integration **From email** / **From name**, then `RESEND_FROM_EMAIL`, then the
code default, with the event name as the display name.  
**Related risk:** #99 (custom domain / DNS plan). Prefer a dedicated sending
subdomain if the product domain will differ later (see §2).

---

## Why this exists

Mailbox providers (Gmail, Microsoft, Yahoo, Apple) treat cold domains with
sudden bulk volume as spam. Without:

1. **Authentication** — SPF + DKIM (Resend-managed) and DMARC (you publish), and
2. **Warm-up** — a multi-day ramp of volume and engagement,

the first ~2k-recipient blast often lands in spam or is deferred. That is a
launch risk, not a code bug.

---

## 0. Owner actions (Mark) — cannot be automated in-repo

| Step | Who | Where |
|---|---|---|
| Own/register the sending domain (or subdomain) | Mark | Registrar (Namecheap, Cloudflare, Route53, …) |
| Add Resend domain + copy DNS records | Mark | [Resend Domains](https://resend.com/domains) |
| Publish SPF, DKIM, DMARC (and optional MX for return-path) | Mark | DNS provider for that domain |
| Click **Verify** in Resend until status is `verified` | Mark | Resend Domains |
| Create `RESEND_API_KEY` and set on Vercel Production | Mark | Resend API Keys + Vercel env |
| Create Resend webhook → app, set `RESEND_WEBHOOK_SECRET` | Mark | Resend Webhooks + Vercel env |
| Run warm-up schedule before first large blast | Mark / organizer | Ops (see §5) |

Agents ship the runbook, bootstrap hints, and bounce/complaint webhook only.

---

## 1. Recommended domain layout

| Purpose | Suggested host | Example |
|---|---|---|
| Product / app | Apex or `app.` | `example.invalid` / `app.example.invalid` |
| **Transactional + organizer email From** | **Sending subdomain** | `mail.example.invalid` or `updates.example.invalid` |
| Reply-To inboxes (human) | Real mailboxes on the brand domain | `hello@…`, `sponsors@…` (see #48) |

**Why a subdomain for sending:** isolates reputation from the website apex,
matches Resend’s guidance, and lets you rotate or abandon a burned subdomain
without moving the marketing site.  
**The code default** (`noreply@example.invalid`) is fictional and cannot be
verified for delivery. Set a real From host in env/config and verify that
host. Do not send production volume from an unverified domain or from
Resend’s shared onboarding domain.

**Alignment with #99:** pick the long-term brand domain once; do not warm a
throwaway domain you will abandon at launch.

---

## 2. Resend: add domain and copy records

1. Open [resend.com/domains](https://resend.com/domains) → **Add Domain**.
2. Enter the sending domain (e.g. `example.invalid` or `mail.example.invalid`).
3. Optional but recommended: custom return-path subdomain (default often
   `send`) under advanced options — keeps bounce handling on your domain.
4. Resend shows a **Records** table. Copy each row into DNS **exactly**
   (name, type, value, TTL). Values are **unique per domain** — never invent
   DKIM keys; always paste from the dashboard for *this* Resend account.

### 2.1 Record shapes you will see (templates)

Exact hostnames and DKIM public keys come from Resend. Use this as a legend:

| Kind | Type | Name (typical) | Value (shape) | Required |
|---|---|---|---|---|
| **DKIM** | `TXT` | `resend._domainkey` (or Resend’s selector) | long `p=…` public key | Yes — verify will fail without it |
| **SPF (enable)** | `TXT` | often `send` (return-path host) or apex, per Resend UI | includes `include:amazonses.com` (or current Resend include) | Yes |
| **MX (return-path)** | `MX` | same host as SPF enable | Resend-provided feedback MX | Yes for full Resend setup |
| **DMARC** | `TXT` | `_dmarc` | see §3 | Strongly recommended before bulk |

Notes:

- If the domain already has an SPF TXT (`v=spf1 …`), **merge** includes into a
  single SPF record. Multiple SPF TXT records on one host break SPF.
- Wait for DNS TTL (often 5–60 min; up to 48h on bad caches). In Resend click
  **Verify DNS Records** until status is **`verified`**.
- Confirm with:
  - Resend dashboard status, and
  - A test send to a Gmail + Outlook address, then inspect headers for
    `spf=pass`, `dkim=pass`, `dmarc=pass`.

Public DNS check examples (after publish):

```bash
# Replace hosts with the exact names Resend shows
dig TXT resend._domainkey.example.invalid +short
dig TXT example.invalid +short | grep spf
dig TXT _dmarc.example.invalid +short
```

---

## 3. DMARC (publish yourself)

Resend verifies SPF/DKIM; **you** still publish DMARC. Start monitor-only:

| Name | Type | Value (start here) |
|---|---|---|
| `_dmarc.example.invalid` | `TXT` | `v=DMARC1; p=none; rua=mailto:dmarcreports@example.invalid;` |

Use a real mailbox (or a dedicated alias) that can receive aggregate reports.
After 1–2 weeks of clean reports and confirmed `dmarc=pass` on production
traffic:

| Phase | Policy |
|---|---|
| Monitor | `p=none` |
| Soft enforce | `p=quarantine` |
| Hard enforce | `p=reject` |

Do **not** jump to `reject` on day one — you can block legitimate mail from
other tools still sending as the same domain (Google Workspace, Beehiiv, etc.).
If multiple ESPs share the apex, either include all of them in SPF/DKIM or
move Conference OS traffic to a dedicated subdomain with its own DMARC.

Reference: [Resend DMARC docs](https://resend.com/docs/dashboard/domains/dmarc).

---

## 4. App configuration after DNS is green

| Variable | Scope | Notes |
|---|---|---|
| `RESEND_API_KEY` | Vercel Production (`re_…`) | Required for prod (`npm run bootstrap -- --prod`) |
| `RESEND_WEBHOOK_SECRET` | Vercel Production | Signing secret from Resend webhook details (`whsec_…` style) |
| `MAIL_CAPTURE_MODE` | Preview / local / test | Exact value `capture` stores outbound mail in memory and never calls Resend |
| `MAIL_CAPTURE_TO` | Preview / local / test | Allowlisted inbox; used when capture mode is unset and the runtime is not production |
| Optional reply-to envs | Production | `RESEND_REPLY_TO`, `RESEND_REPLY_TO_*` (#48) |
| Per-event From | Organizer → Integrations → Resend | `fromEmail` / `fromName` must use a **verified** domain |

Webhook endpoint (shipped with this issue):

```text
POST https://<NEXT_PUBLIC_APP_URL>/api/webhooks/resend
```

In Resend → Webhooks, subscribe at minimum to:

- `email.bounced`
- `email.complained`
- (optional) `email.delivered`, `email.opened` for richer comm status later

The handler verifies the Svix signature via the Resend SDK, marks matching
`BroadcastRecipient` / `SpeakerComm` rows `BOUNCED` when possible, and
suppresses further non-transactional email via `CommPreference` opt-outs.

---

## 5. Warm-up plan (before the first big send)

**Goal:** build positive reputation (opens, replies, low bounce/spam) before
any list larger than a few hundred.

Hard product cap today: `MAX_BROADCAST_RECIPIENTS = 1000` per broadcast
(`src/lib/broadcasts.ts`). Warm-up still applies *across days* and *across*
transactional + marketing volume.

### 5.1 Pre-flight (day 0)

- [ ] Domain status **verified** in Resend
- [ ] Test email headers show SPF/DKIM/DMARC pass
- [ ] From address matches verified domain
- [ ] List hygiene: remove role accounts (`info@`, `admin@`), obvious typos,
      and known hard-bounces
- [ ] Preference / CAN-SPAM: only send categories the recipient allows
      (`canSend` / #50)
- [ ] Webhook live: send a test that forces a bounce (invalid mailbox on a
      domain you control) and confirm opt-out / BOUNCED status
- [ ] Google Postmaster Tools + Microsoft SNDS enrolled for the sending domain
      (optional but recommended for launch-scale)

### 5.2 Volume ramp (example for ~2k eventual list)

| Day | Max messages / day (combined) | Audience |
|---|---|---|
| 1–2 | 20–50 | Internal team + highly engaged seed list |
| 3–4 | 100–200 | Recent registrants / speakers who expect mail |
| 5–7 | 300–500 | Broader confirmed attendees |
| 8–10 | 500–1000 | Full segment splits (multiple broadcasts if needed) |
| 11+ | Up to list size | Only if bounce rate stays healthy (see §5.3) |

Rules of thumb:

- Prefer **engaged** recipients first (recent opt-in, recent click/open).
- Keep subject lines honest; avoid spam-trigger formatting (ALL CAPS, fake
  “RE:”, deceptive From names).
- Spread large audiences across days rather than one cold 2k blast.
- If you pause for >1–2 weeks, re-warm at a lower volume.

### 5.3 Kill switches — pause warm-up if

| Signal | Threshold (stop and investigate) |
|---|---|
| Hard bounce rate | > 2% of a send |
| Spam complaint rate | > 0.1% of a send |
| Sudden block / deferral | Any major provider (check Resend logs) |
| DMARC fail in headers | Any production sample |

Actions when tripped: stop non-transactional blasts, review list source,
confirm DNS still verified, check Resend domain status for temporary failure.

### 5.4 Transactional vs marketing

| Kind | Examples | Warm-up impact |
|---|---|---|
| Transactional | receipts, magic links, transfer invites | Lower risk; still needs auth. Keep volume reasonable on a new domain. |
| Organizer broadcast / marketing | schedule blast, promo | Highest risk — **must** follow the ramp |

Never “test” a new domain with a full attendee dump.

---

## 6. Ongoing hygiene

- Honor unsubscribes and complaint webhooks (automatic once §4 webhook is set).
- Do not re-import hard-bounced addresses.
- Keep a consistent From domain; avoid rotating From hosts weekly.
- After major DNS changes, re-verify in Resend and re-check headers.
- Event-week: prefer smaller segmented sends over one mega-blast.

---

## 7. Verification checklist (copy into the launch ticket)

```text
[ ] Sending domain chosen (prefer mail./updates. subdomain)
[ ] Resend domain added; DKIM + SPF (+ MX) published at registrar
[ ] Resend status = verified
[ ] DMARC TXT at _dmarc with p=none (upgrade later)
[ ] dig / header inspection: spf=pass dkim=pass dmarc=pass
[ ] RESEND_API_KEY on Vercel Production
[ ] Webhook → /api/webhooks/resend + RESEND_WEBHOOK_SECRET
[ ] Sample bounce/complaint handled (preference opt-out)
[ ] Warm-up day plan scheduled before first ≥500 send
[ ] Postmaster / SNDS enrolled (recommended)
```

---

## 8. Code map (for agents)

| Path | Role |
|---|---|
| `src/lib/resend.ts` | Single outbound `sendEmail` adapter |
| `src/lib/mail-capture.ts` | Non-production capture, redirect, and fail-closed policy |
| `src/app/api/mail-capture/route.ts` | CRON_SECRET read of the in-memory capture sink |
| `src/lib/reply-to.ts` | Role-based Reply-To resolution |
| `src/lib/comm-preferences.ts` | `canSend`, opt-outs, email bounce/complaint suppression |
| `src/app/api/webhooks/resend/route.ts` | Bounce / complaint webhook |
| `src/lib/broadcasts.ts` | Audience + `MAX_BROADCAST_RECIPIENTS` |
| `docs/runbooks/production-setup.md` §4 | Short install pointer → this runbook |

---

## 9. Out of scope / follow-ups

- Publishing DNS at Mark’s registrar (human-only).
- Storing Resend message IDs on every comm row for perfect 1:1 status mapping
  (optional schema later; webhook currently matches by recipient email).
- BIMI / branded indicators (after DMARC `quarantine`/`reject` is stable).
- Choosing the From address per broadcast in the Group Messaging composer,
  limited to verified senders (#19). Broadcasts already follow the event Resend
  integration and `RESEND_FROM_EMAIL` (#18).
