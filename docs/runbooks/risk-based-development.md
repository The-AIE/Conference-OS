# Risk-based development and merge cadence

Owner-approved operating policy, 2026-12-28. Classify each change by its highest risk:

| Risk | Examples | Evidence before merge |
| --- | --- | --- |
| Routine | Documentation, ordinary UI or bug fixes | Focused regression/preflight, applicable required checks on the submitted revision, one independent reviewer |
| Elevated | Business logic, APIs, integrations | Targeted integration and negative-path tests, applicable required checks, one qualified independent reviewer |
| Critical | Authorization, payments, schema, security, privacy/consent, review or CI controls | Specialized tests and qualified specialist review; personal owner decisions only for consequential choices and existing explicit owner-only gates |

Existing authorized agents may branch, commit, push, open focused PRs, and use the designated merge process without repeated personal approval for routine reversible development. Do not impersonate the owner, change access, bypass checks, self-approve, or infer authorization from a queue. Required checks, exact-final-head independent review, truthful provenance, unresolved material findings, acceptance evidence, and applicable rollback requirements remain hard stops. No production promotion outside the established authorization boundary, live migrations, real customer sends, ticket sales, new credentials, new spending or irreversible actions without separately required approval.

Use the smallest useful reproducer and focused local preflight first. Run the comprehensive applicable repository checks at the submitted exact revision; do not repeat an already successful equivalent check unless the revision, environment, risk, or observed failure warrants it. A missing or skipped required check is not a pass.

Cloud-first when authorized capacity exists. Use up to four isolated lanes for independent work, one confirmed writer per change, and serialize overlapping integration, schema and merge transitions. Verify a stopped worker or explicit handoff before taking its reservation. At 15 minutes blocked, diagnose/recover; at 30, use an existing authorized alternate if safe; at 60, split or advance independent work; by two hours, escalate only the exact remaining authority/capacity blocker or consequential decision. A queue entry is not pickup or code progress.

At each checkpoint report merged SHA, exact-head review and job evidence, blocked/overdue work, action taken, next owner and concrete checkpoint. Distinguish upstream, preview and live verification. Measure waiting, first-pass failures, repeated review findings, rework, escaped defects and verified throughput. Never trade away coverage for speed.

## ConferenceOS implementation boundary

Use the existing risk classifier, trusted review-evidence evaluator and designated `merge-on-green` captain. Native GitHub auto-merge stays disabled: its required-check test alone cannot establish the additional captain predicates. Dependabot is not an unattended captain candidate. Do not broaden the captain's eligibility, mutate rulesets or touch credentials in this policy change. The current `AGENTS.md`, `CONTRIBUTING.md`, `.agents/gate.json`, and repository gates remain binding until separately reviewed amendments land. In particular retain the explicit local docs check, required CI, DCO, exact-final-head trusted independent review, native PostgreSQL, E2E, applicable Neon rehearsal and rollback/cleanup. Policy/governance changes themselves retain required maintainer approval. Reduce duplicate full preflight work only via a reviewed update that establishes equivalent coverage.

The current priority is publishing the tested #877 resolver, then dependent #879, alongside the independently staged #841 correction. Use only the already installed authorized App lane with matching author, committer, signed-off trailer and push receipt. The official Mac mini ATA reviewer stays separate. The approved standing authorization removes repeated routine approval decisions; it does not create or repair a tool credential or permission. The operator should run existing scoped publisher/captain commands in an authorized session, and return exact output. If blocked, escalate the one exact operation, not a generic approval. Treat reported 401 from the captain as an operator issue: do not retry an unchanged invalid credential or alter it without separate authorization. Preserve upstream-first self-service sequencing and downstream isolated checkout, release and acceptance log gates.
