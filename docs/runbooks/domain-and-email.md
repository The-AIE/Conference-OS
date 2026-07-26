# Runbook: custom domain + email deliverability (#99, #97)

**Audience:** Mark — GoDaddy DNS owner for `conferenceos.io`, Vercel team Owner
on `the-aie`, Resend account owner.

**Agents:** documentation and code only. **Do not** create or paste API keys, do
not change Vercel Production environment variables, and do not edit DNS. Verify
by observation (`dig`, `curl`, `npm run bootstrap -- --prod`) instead.

Related: [#99](https://github.com/mrhinkle/conference-os/issues/99) ·
[#97](https://github.com/mrhinkle/conference-os/issues/97) ·
[`production-setup.md`](./production-setup.md) ·
[`issue-120-clerk-production-keys.md`](./issue-120-clerk-production-keys.md)

---

## 0. The two hosts, and why they are different

Verified live 2026-07-26:

| Host | Serves | Vercel project |
|---|---|---|
| `conferenceos.io` (apex) | Marketing site — "Put AI on your event operations team" | separate deployment |
| `demo.conferenceos.io` | **The application** — CNAME → `a8726d4dd3af28bf.vercel-dns-016.com`, HTTP 200, valid cert | `conference-os-vercel` |

These are **two different deployments**. The apex is canonical for the *brand*;
`demo.conferenceos.io` is canonical for the *app*. Everything the app generates
— canonical tags, sitemap, robots, OG images, invite links, CFP reviewer links,
morning-brief links — must use `demo.conferenceos.io`.

So:

```
NEXT_PUBLIC_APP_URL = https://demo.conferenceos.io
```

Set in Vercel → `conference-os-vercel` → Settings → Environment Variables →
**Production**. No trailing slash (`scripts/bootstrap.ts` checks this).

`src/lib/public-app-url.ts` prefers `NEXT_PUBLIC_APP_URL`, then
`VERCEL_PROJECT_PRODUCTION_URL`, then `VERCEL_URL`, and only then falls back to
the compiled-in default. The default is now `https://demo.conferenceos.io` so a
missing env var degrades to the right host instead of a `.vercel.app` one that
crawlers would index.

### Naming caveat, recorded not resolved

`demo.` in the hostname reads as "not the real thing" to both people and search
engines. That is fine while this instance *is* the showcase, and per-event
custom domains are already scaffolded ([#3](https://github.com/mrhinkle/conference-os/issues/3),
`src/lib/custom-domain-core.ts`). If paying customers are ever pointed at this
host directly, revisit it — SEO authority accrued on `demo.` does not transfer
for free.

---

## 1. Sending domain: `send.conferenceos.io`

A **subdomain**, deliberately, not the apex. If a warm-up or a large send goes
badly, the reputation damage is contained and the apex is unaffected.

> **Watch the spelling.** It is `send.conferenceos.io`. `conferencos.io`
> (missing the second `e`) is **NXDOMAIN** — it is not a domain you own. A
> Resend domain created against that string will never verify, and the failure
> mode is silent: sends simply do not authenticate.

### Step 1 — create it in Resend

Resend → Domains → Add Domain → `send.conferenceos.io`. Resend then displays
**three** records. Their values are generated per-domain, so they are not
reproduced here — copy them from Resend at the time.

| Type | Host (as typed in GoDaddy) | Value |
|---|---|---|
| `TXT` | `send` | `v=spf1 include:amazonses.com ~all` (Resend shows the exact include) |
| `CNAME` | `resend._domainkey.send` | the DKIM target Resend shows |
| `MX` | `send` | `feedback-smtp.<region>.amazonses.com` priority `10` |

### Step 2 — add them at GoDaddy

GoDaddy → `conferenceos.io` → DNS → Manage Zones.

**GoDaddy-specific gotchas, in the order they usually bite:**

1. **Enter host names relative to the zone.** GoDaddy appends the domain. Type
   `send`, not `send.conferenceos.io` — typing the full name yields
   `send.conferenceos.io.conferenceos.io`. This is the single most common
   failure here.
2. GoDaddy's UI sometimes rejects an `MX` on a subdomain until the
   corresponding `A`/`CNAME` exists. Add the DKIM `CNAME` first.
3. Default TTL is 1 hour. Lower it to 600s **before** you start if you want
   fast iteration on mistakes.
4. GoDaddy silently keeps a parking `A` record on some zones. Confirm nothing
   else answers for `send`.

### Step 3 — verify (mine, no secrets needed)

```bash
dig +short TXT send.conferenceos.io
dig +short CNAME resend._domainkey.send.conferenceos.io
dig +short MX send.conferenceos.io
```

Then press **Verify** in Resend. All three must show verified before any send.

---

## 2. DMARC — there is already a record, and it is working against us

Verified live 2026-07-26:

```
_dmarc.conferenceos.io  TXT  "v=DMARC1; p=quarantine; adkim=r; aspf=r;
                               rua=mailto:dmarc_rua@onsecureserver.net;"
conferenceos.io         TXT  (none)
```

This is a **GoDaddy-supplied default**, and the combination is actively bad:

- `p=quarantine` instructs receivers to quarantine mail that fails DMARC.
- There is **no SPF record on the domain at all**, so anything sending as
  `@conferenceos.io` today has nothing to pass SPF with.
- `rua` points at GoDaddy's aggregate collector, so **nobody at this company
  ever sees a report**. We are enforcing a policy we cannot observe.

Two mitigating facts: `adkim=r` / `aspf=r` are **relaxed**, so a DKIM signature
on `send.conferenceos.io` aligns with the organizational domain and passes; and
DMARC at the organizational domain covers the subdomain, so no separate
`_dmarc.send` record is required.

### What to change

1. **Point `rua` somewhere you read.** Replace
   `dmarc_rua@onsecureserver.net` with an address you monitor. Without this,
   warm-up is flying blind.
2. **Relax to `p=none` for the warm-up window**, then tighten. Enforcing
   `quarantine` before SPF/DKIM are verified risks quarantining our own first
   real sends.

Suggested replacement for `_dmarc` during warm-up:

```
v=DMARC1; p=none; adkim=r; aspf=r; rua=mailto:<address-you-read>; pct=100
```

Tighten to `p=quarantine`, then `p=reject`, once aggregate reports show
authenticated mail passing for a week or two.

3. **Decide about apex SPF.** If nothing sends as `@conferenceos.io` (only
   `@send.conferenceos.io`), the cleanest posture is an explicit "this domain
   sends no mail" record on the apex:

```
conferenceos.io  TXT  v=spf1 -all
```

Only add that if you are certain no other service — GoDaddy webmail, a CRM,
a newsletter tool — sends as the apex. If anything does, enumerate it first.

---

## 3. Order of operations

The domain gates three other launch blockers, because each is bound to the host:

1. **This runbook** — domain + `NEXT_PUBLIC_APP_URL` + sending domain.
2. **Clerk** ([#644](https://github.com/mrhinkle/conference-os/issues/644)) —
   the Production instance needs `clerk.` / `accounts.` CNAMEs on the app host.
   See [`issue-120-clerk-production-keys.md`](./issue-120-clerk-production-keys.md).
3. **Stripe** ([#92](https://github.com/mrhinkle/conference-os/issues/92)) —
   the webhook endpoint is `https://demo.conferenceos.io/api/webhooks/stripe`;
   its signing secret is host-specific.
4. **Warm-up** ([#97](https://github.com/mrhinkle/conference-os/issues/97)) —
   only after all three records verify.

Doing 2–4 before 1 means redoing them.

---

## 4. Evidence

Fill in as each step completes. An empty row means unverified, not assumed.

| Date | Check | Result |
|---|---|---|
| 2026-07-26 | `demo.conferenceos.io` resolves + HTTP 200 + valid cert | PASS (CNAME → `a8726d4dd3af28bf.vercel-dns-016.com`) |
| 2026-07-26 | apex serves a separate marketing deployment | CONFIRMED |
| 2026-07-26 | `conferencos.io` (typo) ownership | NXDOMAIN — not ours |
| | `NEXT_PUBLIC_APP_URL` set to `https://demo.conferenceos.io` in Production | |
| | `send.conferenceos.io` SPF TXT present | |
| | `resend._domainkey.send` CNAME present | |
| | `send.conferenceos.io` MX present | |
| | Resend reports the domain verified | |
| | `_dmarc` `rua` points at a monitored address | |
| | `_dmarc` relaxed to `p=none` for warm-up | |
| | Apex SPF decision recorded | |
