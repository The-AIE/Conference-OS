# Preview-deploy smoke lane

**Issue:** #1289
**Workflow:** `.github/workflows/preview-deploy-smoke.yml` · **Suite:** `tests/preview-deploy/` (own `playwright.preview.config.ts`)
**First green run:** 31891948954 (2026-08-15, 9 passed / 1 loud Stripe skip)

The only CI lane that executes the deployed app: public-route render assertions
plus the Stripe TEST-mode checkout happy path, run against the Vercel Preview
deployment. Preview mail cannot reach a real recipient: set `MAIL_CAPTURE_MODE=capture`
or `MAIL_CAPTURE_TO` on the Preview environment. With capture mode, smoke can
read `GET /api/mail-capture` using `Authorization: Bearer $CRON_SECRET`.
That endpoint returns only the serving instance's in-memory captures. History: this lane was **blind for its entire life before
2026-08-15** because the bypass secret below was never provisioned — every run
died at Vercel deployment protection before executing a single test.

## Trigger model (also the security model)

- `deployment_status` (Vercel Preview becomes ready) → always checks out and
  runs **default-branch** workflow code, so PR-authored code can never read the
  bypass secret. A fail-closed authorization step precedes any secret use.
- `workflow_dispatch` with `preview_url` + `preview_sha` inputs → checks out
  the **dispatched SHA** so a PR's harness changes can be proved pre-merge.
  Dispatch requires `actions: write` (maintainers), which is the trust
  boundary. Example:

```bash
gh workflow run preview-deploy-smoke.yml --repo The-AIE/conference-os \
  --ref <branch> -f preview_url=https://<preview-host> \
  -f preview_sha=<40-char-deployed-sha>
```

Find the preview URL for a head SHA:

```bash
# Iterate deployments newest-first and take the first with a SUCCESS status
# (the first record is not guaranteed to be the successful one):
for id in $(gh api "repos/The-AIE/conference-os/deployments?sha=<sha>&per_page=10" --jq '.[].id'); do
  url=$(gh api "repos/The-AIE/conference-os/deployments/$id/statuses" \
    --jq '[.[] | select(.state=="success")][0].environment_url // empty')
  [ -n "$url" ] && echo "$url" && break
done
```

## The bypass secret

`VERCEL_AUTOMATION_BYPASS_SECRET` (GitHub Actions repo secret) holds the
Vercel **Protection Bypass for Automation** value for project
`conference-os-vercel`. The team slug is not stored in this file. Read it
from the Vercel project. Do not guess it. The workflow sends it as the
`x-vercel-protection-bypass` header so headless Playwright can reach the
protected Preview. Missing/invalid secret → the lane fails closed at
"Require protection-bypass secret".

### Provision or rotate (OWNER-ONLY)

Secret creation, rotation, and propagation are owner-only operations under
repository policy. Agents may verify a secret's *existence* by name
and may prepare these commands, but the owner runs them. (The 2026-08-15
initial provisioning was performed under the owner's explicit per-instance
authorization; that authorization was one-time and is not standing policy.)

UI path: Vercel → the team that owns `conference-os-vercel` → that project → Settings →
Deployment Protection → Protection Bypass for Automation → Add/Regenerate;
copy the value into the repo secret.

API path (no human ever sees the value; requires the owner's authenticated
`vercel` CLI and `gh` with repo admin — macOS path shown; on other platforms
locate the Vercel CLI auth store accordingly):

```bash
TOKEN=$(python3 -c "import json; print(json.load(open('$HOME/Library/Application Support/com.vercel.cli/auth.json'))['token'])")
TEAM=<vercel-team-id>    # read from the Vercel project; slug and id are not stored in this tree
PROJ=<vercel-project-id> # conference-os-vercel; the id is not stored in this tree
curl -sS -X PATCH -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{}' "https://api.vercel.com/v1/projects/$PROJ/protection-bypass?teamId=$TEAM" \
  | python3 -c "import json,sys; print(list((json.load(sys.stdin).get('protectionBypass') or {}).keys())[0])" \
  | gh secret set VERCEL_AUTOMATION_BYPASS_SECRET --repo The-AIE/conference-os
```

**Rotation order and failure safety:** rotating in Vercel invalidates the old
value immediately, so a failure between the Vercel call and the GitHub secret
update leaves the lane red. Rotate in a low-traffic window; run the two steps
as one piped command (as above) so there is no gap; then immediately verify by
re-running the smoke lane on the next Preview deployment. If the GitHub half
fails after Vercel succeeded, re-run only the `gh secret set` step with the
value from the same PATCH response — do not issue a second PATCH, which would
rotate again.

## The Stripe skip (accepted-with-condition)

`tests/preview-deploy/checkout.spec.ts` loudly skips the checkout happy path
when Stripe TEST-mode is not configured in the Preview environment
(test-integrity annotation on PR #1345). **Condition:** once `STRIPE_*` test
keys exist in the Preview env, this skip must never fire — a firing skip with
keys present is a finding, not a pass. Follow-up candidate: fail hard when
keys are present but checkout cannot complete.

## Reading a red run

Likely causes, in order of prior probability — verify before acting:
- Fails in seconds at "Require protection-bypass secret" → most often the
  secret is missing or the run predates provisioning; confirm with the
  secrets API before re-running.
- `x-vercel-protection-bypass` rejected / 401 on readiness curl → commonly a
  Vercel-side rotation not yet mirrored to GitHub, but confirm the secret's
  update timestamps before concluding.
- Route assertions fail → usually a real product regression on the Preview —
  the lane doing its job; investigate the deployment before considering any
  change to the assertion list (never weaken it to go green).
