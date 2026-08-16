# Contributing

ConferenceOS is **proprietary software owned by Mark R. Hinkle**. Contributions are accepted only from authorized contributors.

## Contributor IP assignment (CLA)

By submitting any contribution (code, documentation, designs, configuration, or other materials) to this repository, you agree that:

1. You **assign to Mark R. Hinkle** all right, title, and interest — including all intellectual-property rights — in and to your contribution, to the maximum extent permitted by law. To the extent any rights cannot be assigned, you grant Mark R. Hinkle a perpetual, worldwide, royalty-free, irrevocable, exclusive license to use, modify, and distribute them.
2. Your contribution is your original work, or you otherwise have the right to submit it, and it does not infringe any third party's rights.
3. Contributions produced with AI assistance are submitted **under your direction and review**, and you make the representations above with respect to the human-authored and human-selected/arranged elements.
4. You have the authority to make these commitments, on your own behalf or your employer's.

## Commit sign-off

Every commit must be signed off by its author. Create commits with the
`-s` flag:

```bash
git commit -s -m "Describe the change"
```

This adds a `Signed-off-by: Name <email>` trailer. By signing off, you certify
that you have read and agree to the Contributor IP Assignment above, that you
have the right to submit the contribution on those terms, and that the name and
email in the trailer identify you. The trailer must match the commit author's
name and email.

The `DCO` GitHub Actions check validates every commit in a pull request and
fails when a sign-off is missing, malformed, or belongs to someone other than
the commit author. For a human author, a `Co-Authored-By` trailer may document
AI assistance, but it does not replace that author's own sign-off.

### Agent-lane commits

Mark R. Hinkle, as the owner, authorizes commits authored by the automation
identities he operates for this repository — currently the three GitHub App
lane-bot identities in STATE.md's per-lane registry: `cos-agent-lanes[bot]`,
`aie-agent-lanes-grok[bot]`, and `aie-agent-lanes-mini[bot]`
GitHub App (see `STATE.md`) — to carry that identity's own `Signed-off-by`
trailer, so the trailer continues to match the commit author. Such a commit is
made at the owner's direction and under his review, and the owner makes the
Contributor IP Assignment representations above with respect to it; the bot
trailer is machine attribution, not an independent legal representation by the
bot. This authorization is narrow: it covers only automation identities the
owner controls, working on this owner-owned repository. Every other contributor
signs off personally under the terms above.

Bot authorship exists to keep review independence meaningful, not to weaken it:
the `review-evidence` same-actor check rejects an owner attestation on a commit
GitHub attributes to the owner, so agent work committed under the owner's git
identity cannot be attested by anyone.

As a local safety net, this repository ships a managed `prepare-commit-msg`
hook under `.githooks/` that appends a `Signed-off-by` trailer from your git
committer identity when one is missing. After `npm install` / `npm ci`,
`postinstall` runs `scripts/setup-hooks.sh`, which sets `core.hooksPath` to
`.githooks`. Prefer `git commit -s` still; run `bash scripts/setup-hooks.sh`
once if you skip install so unsigned commits never leave the machine.

Submitting a contribution does **not** grant you any license to the Software beyond `LICENSE` and `docs/EULA.md`.

Contact: **mrhinkle@peripety.com**
