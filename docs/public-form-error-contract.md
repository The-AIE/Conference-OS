# Public form error contract (#841)

Shared validation + error-handling rules for public submission surfaces.
Implementation: `src/lib/public-form-contract.ts`.

## Contract (must hold on every migrated form)

1. **Client/server agreement** — prefer one Zod (or equivalent) schema shared
   by the client resolver and the server action/route.
2. **Field-level messages** — invalid controls set `aria-invalid="true"` and
   `aria-describedby` to the error (and optional help) element ids. Use
   `fieldDescribedBy` / `fieldAriaInvalid` / `fieldErrorId`.
3. **Form-level summary** — submit failures that are not field-local render in
   a `role="alert"` live region (`formAlertId`). Newsletter is the house pattern.
4. **Focus** — after a failed submit, move focus to `firstInvalidFieldId` or
   the form summary; never leave focus on a dead submit button.
5. **Submit discipline** — `canSubmitForm({ loading, submitted })` gates the
   handler; button disabled while in flight; label via
   `submitButtonAccessibleLabel`.
6. **Error kinds** — `classifyPublicFormError` separates validation vs
   server vs network; network/server keep typed values so retry is possible.
7. **Required marking** — visible (text or `*`), not color-only.

## Inventory (phase 1)

| id | Path | Tier C | Adopted |
|----|------|--------|---------|
| newsletter | `src/components/newsletter-signup-form.tsx` | no | **yes** (phase 1) |
| cfp | `…/cfp/cfp-form.tsx` | no | pending |
| scholarship | `…/scholarships/apply/…` | no | pending |
| volunteer | `…/volunteers/…` | no | pending |
| save-the-date | `…/save-the-date/…` | no | pending |
| review | `…/review/review-form.tsx` | no | pending |
| access | `…/access/access-form.tsx` | no | pending |
| speak-interest | `…/speak/…` | no | pending |
| session-signup | `…/schedule/session-signup-form.tsx` | no | pending |
| registration | `…/register/register-client.tsx` | **yes** | deferred (Tier-C / cos-review) |
| group-registration | `…/register/group/…` | **yes** | deferred |
| contact-verify | `…/confirmation/contact-verification.tsx` | **yes** | deferred |

Source of truth for `contractAdopted` is `PUBLIC_FORM_INVENTORY` in
`src/lib/public-form-contract.ts` (unit-tested).

## Phase 1 scope (this PR)

- Land the pure contract module + inventory constant.
- Document the contract here.
- Migrate **newsletter** (non-money) as the reference implementation.
- Unit tests cover helpers + inventory + newsletter source-contract.

Follow-up PRs migrate remaining non–Tier-C forms; registration/group stay
Tier-C serialized.
