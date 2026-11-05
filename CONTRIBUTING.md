# Contributing

ConferenceOS is open source under the **GNU Affero General Public License
v3.0 or later** (`AGPL-3.0-or-later`). See [`LICENSE`](./LICENSE).

## Code of conduct

Everyone who takes part in this project follows the
[Code of Conduct](./CODE_OF_CONDUCT.md). Report a concern to
mrhinkle@peripety.com.

## Reporting vulnerabilities

Do not open a public issue for a security vulnerability. Report it privately.
How to report, and which version is supported, is in
[`SECURITY.md`](./SECURITY.md).

## Licensing of contributions

You keep the copyright in your contribution. By submitting it, you license it
under `AGPL-3.0-or-later`, the same license as the rest of the project. There
is no CLA and no copyright assignment.

Contributions produced with AI assistance are welcome when they are submitted
under your direction and review; you certify the Developer Certificate of
Origin below for the whole contribution, including AI-assisted parts.

## Developer Certificate of Origin

Every contribution is made under the
[Developer Certificate of Origin 1.1](https://developercertificate.org/):

```
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.


Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

## Commit sign-off

Every commit must be signed off by its author. Create commits with the
`-s` flag:

```bash
git commit -s -m "Describe the change"
```

This adds a `Signed-off-by: Name <email>` trailer. By signing off, you certify
the Developer Certificate of Origin above for that commit, and that the name
and email in the trailer identify you. The trailer must match the commit author's
name and email.

The `DCO` GitHub Actions check validates every commit in a pull request and
fails when a sign-off is missing, malformed, or belongs to someone other than
the commit author. For a human author, a `Co-Authored-By` trailer may document
AI assistance, but it does not replace that author's own sign-off.

### Owner-operated bot commits

Mark R. Hinkle, as the owner, authorizes commits authored by the automation
identities he operates for this repository — GitHub App bot accounts
installed on this repository by the owner — to carry that
identity's own `Signed-off-by` trailer, so the trailer continues to match the
commit author. Such a commit is
made at the owner's direction and under his review, and the owner makes the
Developer Certificate of Origin certification above with respect to it; the bot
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

The ConferenceOS names and logos are not licensed under the AGPL; forks should use their own names and branding.

Contact: **mrhinkle@peripety.com**
