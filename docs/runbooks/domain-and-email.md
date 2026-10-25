# Runbook: custom domain + email deliverability (#99, #97)

**Audience:** the DNS owner for the install's apex, the Vercel team Owner for
the project named in the committed install map, and the Resend account owner.
The team slug is not stored in this file. Read it from the Vercel project.
Do not guess it.

**Agents:** documentation and code only. **Do not** create or paste API keys, do
not change Vercel Production environment variables, and do not edit DNS. Verify
by observation (`dig`, `curl`, `npm run bootstrap -- --prod`) instead.

Related: [#99](https://github.com/The-AIE/conference-os/issues/99) ·
[#97](https://github.com/The-AIE/conference-os/issues/97) ·
[`production-setup.md`](./production-setup.md) ·
[`issue-120-clerk-production-keys.md`](./issue-120-clerk-production-keys.md)

The names below use the fictional zone `example.org`. They are not this
install's hosts. A lookup against `example.org` does not verify the install.

---

## 0. The two hosts, and why they are different

An install may split a marketing apex and the application origin across two
deployments. When it does, they are **two different deployments**. The apex
is canonical for the brand site. The application origin is canonical for the
app. Everything the app generates — canonical tags, sitemap, robots, OG
images, invite links, CFP reviewer links, morning-brief links — must use the
application origin.

Set that origin in Vercel → the canonical project (`conference-os-vercel` in
the example map) → Settings → Environment Variables → **Production**:

```
NEXT_PUBLIC_APP_URL = https://<app-public-origin>
```

No trailing slash (`scripts/bootstrap.ts` checks this). The origin is the
one the project serves. It is not copied into this file. If you have not
read it from the project, stop. Do not invent a host.

`src/lib/public-app-url.ts` prefers `NEXT_PUBLIC_APP_URL`, then
`VERCEL_PROJECT_PRODUCTION_URL`, then `VERCEL_URL`, and only then falls back
to `DEFAULT_PUBLIC_APP_ORIGIN`. As of 2026-10-12 that constant still names an
operator hostname. Clearing it is a code change, not this doc. A missing
`NEXT_PUBLIC_APP_URL` falls through to that constant. It is not proof the
install origin was configured, and it is not a reason to skip setting the
variable.

Do not record CNAME targets in this file. Re-check with `dig` against the
install's own names. A failed lookup is unverified.

### Naming caveat, recorded not resolved

A `demo.` label reads as "not the real thing" to both people and search
engines. That can be acceptable while the hostname is only a showcase.
Per-event custom domains are scaffolded
([#3](https://github.com/The-AIE/conference-os/issues/3),
`src/lib/custom-domain-core.ts`). If paying customers are pointed at a
showcase label directly, revisit it. SEO authority accrued on that label
does not transfer for free.

---

## 1. Sending domain: `send.example.org`

A **subdomain**, deliberately, not the apex. If a warm-up or a large send goes
badly, the reputation damage is contained and the apex is unaffected.

> **Watch the spelling.** A one-character typo of the apex is NXDOMAIN. A
> Resend domain created against that string will never verify, and the failure
> mode is silent: sends simply do not authenticate. Confirm the name with
> `dig` before you create it.

### Step 1 — create it in Resend

Resend → Domains → Add Domain → `send.example.org` (your sending subdomain).
Resend then displays **three** records. Their values are generated
per-domain, so they are not reproduced here — copy them from Resend at the
time. A missing Resend panel is a stop, not a reason to invent the values.

| Type | Host (as typed at the DNS host) | Value |
|---|---|---|
| `TXT` | `send` | `v=spf1 include:amazonses.com ~all` (Resend shows the exact include) |
| `CNAME` | `resend._domainkey.send` | the DKIM target Resend shows |
| `MX` | `send` | `feedback-smtp.<region>.amazonses.com` priority `10` |

### Step 2 — add them at the DNS host

If the DNS host is GoDaddy: GoDaddy → the apex zone → DNS → Manage Zones.
Other DNS hosts have the same relative-name trap.

**Gotchas, in the order they usually bite:**

1. **Enter host names relative to the zone** when the UI appends the apex.
   Type `send`, not `send.example.org` — typing the full name yields
   `send.example.org.example.org`. This is the single most common failure
   here.
2. Some UIs reject an `MX` on a subdomain until the corresponding `A`/`CNAME`
   exists. Add the DKIM `CNAME` first.
3. Default TTL is often 1 hour. Lower it to 600s **before** you start if you
   want fast iteration on mistakes.
4. A parking `A` record on the zone can keep answering for `send`. Confirm
   nothing else answers for that name.

### Step 3 — verify (mine, no secrets needed)

```bash
dig +short TXT send.example.org
dig +short CNAME resend._domainkey.send.example.org
dig +short MX send.example.org
```

Substitute the install's sending subdomain. An empty answer is unverified.
Then press **Verify** in Resend. All three must show verified before any send.

---

## 2. DMARC — check the live record before you trust it

Some registrars publish a default `_dmarc` TXT with `p=quarantine` and an
`rua` mailbox the operator does not read, and publish no SPF TXT on the apex.
That combination is actively bad:

- `p=quarantine` instructs receivers to quarantine mail that fails DMARC.
- With no SPF record, mail from the apex has nothing to pass SPF with.
- An `rua` the operator does not read means the policy is unobserved.

Read the live TXT before changing it:

```bash
dig +short TXT _dmarc.example.org
dig +short TXT example.org
```

A missing or unparseable answer is unverified. Do not publish a replacement
from this file until you have read the current record. The 2026-07-26
observation of one install's exact TXT was removed because it named that
install. It is not the current record.

Two facts that still hold for a relaxed policy: `adkim=r` / `aspf=r` let a
DKIM signature on `send.example.org` align with the organizational domain;
DMARC at the organizational domain covers the subdomain, so no separate
`_dmarc.send` record is required.

### What to change

1. **Point `rua` somewhere you read.** Without a mailbox you monitor, warm-up
   is flying blind.
2. **Relax to `p=none` for the warm-up window**, then tighten. Enforcing
   `quarantine` before SPF/DKIM are verified risks quarantining the first
   real sends.

Suggested replacement for `_dmarc` during warm-up, after you have read the
current record:

```
v=DMARC1; p=none; adkim=r; aspf=r; rua=mailto:<address-you-read>; pct=100
```

Tighten to `p=quarantine`, then `p=reject`, once aggregate reports show
authenticated mail passing for a week or two.

3. **Decide about apex SPF.** If nothing sends as `@example.org` (only
   `@send.example.org`), the cleanest posture is an explicit "this domain
   sends no mail" record on the apex:

```
example.org  TXT  v=spf1 -all
```

Only add that if you are certain no other service sends as the apex. If
anything does, enumerate it first.

---

## 3. Order of operations

The domain gates three other launch blockers, because each is bound to the host:

1. **This runbook** — domain + `NEXT_PUBLIC_APP_URL` + sending domain.
2. **Clerk** ([#1348](https://github.com/The-AIE/conference-os/issues/1348)) —
   the Production instance needs `clerk.` / `accounts.` CNAMEs on the app host.
   See [`issue-120-clerk-production-keys.md`](./issue-120-clerk-production-keys.md).
3. **Stripe** ([#92](https://github.com/The-AIE/conference-os/issues/92)) —
   the webhook endpoint is `https://<app-public-origin>/api/webhooks/stripe`;
   its signing secret is host-specific. An origin you have not read from the
   project is not the webhook URL.
4. **Warm-up** ([#97](https://github.com/The-AIE/conference-os/issues/97)) —
   only after all three records verify.

Doing 2–4 before 1 means redoing them.

---

## 4. Evidence

Fill in as each step completes. An empty row means unverified, not assumed.
The 2026-07-26 rows that named this install's hosts and a DNS target were
removed on 2026-10-12. They are not a current pass.

| Date | Check | Result |
|---|---|---|
| | App origin resolves + HTTP 200 + valid cert | |
| | Apex, if split, serves a separate marketing deployment | |
| | Sending-subdomain spelling confirmed with `dig` (a typo is NXDOMAIN) | |
| | `NEXT_PUBLIC_APP_URL` set to the app origin in Production, no trailing slash | |
| | Sending subdomain SPF TXT present | |
| | `resend._domainkey.send` CNAME present | |
| | Sending subdomain MX present | |
| | Resend reports the domain verified | |
| | `_dmarc` `rua` points at a monitored address | |
| | `_dmarc` relaxed to `p=none` for warm-up | |
| | Apex SPF decision recorded | |
