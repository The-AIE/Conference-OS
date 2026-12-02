# Case study: Building ConferenceOS - and the harness above the harness

ConferenceOS began as an ambitious product: turn the working knowledge of an
experienced conference operator into a real multi-event operating system. It
became something more consequential. The repository was a live learning
environment for discovering how significant software can be designed, built,
reviewed, and governed by a fleet of AI coding agents under the direction of a
domain expert who was not trying to become a full-time programmer.

That distinction is important. ConferenceOS was not built by finding one
perfect model or writing one perfect prompt. Claude Code, Codex, Grok, Devin,
CodeRabbit, and deterministic CI each supplied a different kind of capability.
Each could generate or evaluate part of the work. None could safely own the
whole system. The real engineering challenge moved up one level: how do you
manage several capable but fallible coding harnesses without confusing activity
with progress, a plausible answer with evidence, or a green check with human
authorization?

ConferenceOS became the laboratory in which that higher-order harness was
discovered. The team learned to convert domain judgment into bounded issue
contracts; give every agent an isolated worktree; preserve builder and reviewer
independence; bind tests, reviews, and approvals to the exact candidate commit;
limit work in process to the capacity of the review constraint; and keep
schema, secrets, money, legal, and release decisions under explicit human
authority. Failures were not merely repaired. The useful ones were translated
into reproducible controls so the next agent, model, and pull request inherited
the lesson.

This is the bridge from ConferenceOS to **the orchestration harness**.

The orchestration harness is not intended to be another coding agent. It is a control harness
for managing the coding harnesses: the operational layer above Claude Code,
Codex, Grok, Devin, and whatever comes next. A coding harness helps a model
inspect a repository, run tools, edit files, and propose changes. The orchestration harness's
job is different. It must decide what work is ready, assign it without lane
collisions, preserve provenance, route the candidate to an independent reviewer,
collect exact-head evidence, enforce risk-specific gates, expose the real
constraint, and return consequential authority to the right human at the right
moment.

In that sense, ConferenceOS was both the product and the test bench. Its 885
merged pull requests, tens of thousands of CI runs, repeated cross-model
rejections, worktree conflicts, stale-head reviews, schema rehearsals, and
authorization failures produced the empirical material for a reproducible
multi-agent delivery system. The objective was not to automate judgment out of
software development. It was to make judgment visible, place it at the correct
boundary, and make every automated claim inspectable.

The larger opportunity is not merely faster coding. It is giving a domain
expert the leverage of an AI software organization while retaining the
operational disciplines of a serious engineering team. ConferenceOS shows both
the promise and the cost of doing that manually. The orchestration harness is the attempt to
turn those hard-won operating patterns into infrastructure: a repeatable system
for coordinating many agent harnesses, learning from their different failure
modes, and producing evidence that a human can responsibly trust.

This case study tells that story. It explains how ConferenceOS was designed
and built, what worked, what failed, which controls proved necessary, and what
must be generalized into the orchestration harness. For instructions on operating the product,
use the illustrated [ConferenceOS user handbook](./user/README.md).

## Executive summary

| | ConferenceOS case study |
|---|---|
| **Challenge** | Turn one conference operator's domain knowledge into a multi-event operating system spanning public sites, programming, registration, attendee operations, sponsors, CRM, support, communications, reporting, and administration. |
| **Constraint** | The product owner was not trying to become a full-time software engineer, yet the system would handle consequential data, permissions, money-adjacent workflows, and production operations. |
| **Approach** | Use AI agents for exploration, implementation, tests, documentation, and review; progressively surround them with issue contracts, isolated worktrees, bot provenance, exact-commit CI, cross-vendor review, and explicit human authority gates. Treat ConferenceOS as the learning environment for a reproducible harness that coordinates those coding harnesses. |
| **Result** | In roughly five months, a broad prototype became a large proprietary product repository with thousands of commits, hundreds of merged pull requests, hundreds of application and API routes, an extensive test corpus, and a screenshot-backed operator handbook. |
| **What worked** | Rapid vertical prototyping, bounded agent lanes, independent review, tests written around business invariants, explicit provider boundaries, and documentation treated as a product surface. |
| **What did not** | Big-bang prompts, shared checkouts, unlimited parallelism, stale-branch reviews, trusting check names or summaries, and relying on prose alone to enforce consequential approval rules. |
| **Transferable lesson** | A non-programmer can direct significant software when domain judgment becomes precise acceptance criteria and agent output is treated as an untrusted candidate until evidence and the right human authority make it releasable. The scalable product is not only the application; it is the orchestration harness that makes this operating model reproducible across applications, agents, and coding harnesses. |

> **Dated repository snapshot**
>
> The figures below were measured on 2026-08-31 at commit
> `78edf4acd8783d59eab1796188c9a556e4d7f096`. They are a dated scale snapshot,
> not a permanent product claim. At that point the repository contained 2,383
> commits, 3,118 tracked files, 2,100 TypeScript/TSX files, 181 application page
> routes, 68 API routes, 173 Prisma models, 83 Prisma enums, and 820 test/spec
> files. Source files contained about 315,000 lines; tests about 177,000 lines;
> and Markdown documentation under `docs/` about 28,000 lines. GitHub recorded 885 merged pull
> requests. Exact-head GitHub CI on the visual-handbook change recorded 7,517
> passing tests and 15 tracked todos. Counts include generated code, fixtures,
> merge commits, and small repair PRs, so they describe scale and activity—not
> elegance or quality.

![ConferenceOS Demo Mode event and role picker](../public/help/images/1.0/demo-mode-event-picker.jpg)

_A real ConferenceOS screen captured from a local isolated database with
fictional data. The visual handbook records screenshot provenance in
[`public/help/images/1.0/manifest.json`](../public/help/images/1.0/manifest.json)._

## Quantitative evidence: velocity and quality

The repository contains unusually rich delivery telemetry. Git history records
what changed. Pull requests record the size and elapsed review window. GitHub
Actions records which automated layers accepted, rejected, skipped, or cancelled
a candidate. Structured exact-head review comments record whether a named review
provider passed or failed a particular version.

These sources make it possible to show more than a large line count. They show
both **delivery velocity** and the amount of attempted work that was stopped,
revised, or re-reviewed before acceptance.

All figures in this section stop at the dated snapshot commit
`78edf4acd8783d59eab1796188c9a556e4d7f096`, whose GitHub merge time was
2026-08-31 10:23:32 UTC, unless another exact head or run is named.

### Delivery dashboard

| Measure | Observed result | What it supports | Important limit |
|---|---:|---|---|
| Repository history | 2,383 commits across 50 active commit days | The product was built through sustained iteration, not one generated dump | Commits include merges, repairs, generated changes, and differently attributed agent work |
| July and August concentration | 2,372 commits, or 99.5% of the snapshot history | Delivery accelerated sharply after the project adopted CI and bounded agent lanes | Activity is not the same as customer value |
| Merged pull requests | 885: 428 in July and 457 in August | Work was decomposed into reviewable integration units | A PR is not a story point; many were small repairs or process changes |
| Active merge days | 45, averaging 19.7 merged PRs per active day | The fleet sustained high integration throughput | The peak of 98 PRs in one day was bursty cleanup, not a sustainable staffing benchmark |
| PR open-to-merge time | 46-minute median; 95% merged within 24 hours; 55% within one hour | Once a candidate PR opened, review and integration were usually fast | This excludes issue discovery, design, implementation before opening, provider waits, and release time |
| Bounded change size | Five files at the median; 451 of 885 PRs touched at most five files; 17 files at the 90th percentile | The mature delivery system increasingly favored narrow seams | File count does not measure conceptual risk |
| Recorded PR churn | 672,701 additions and 85,766 deletions across merged PRs | The history contains about 758,000 line-change events | Revisions count the same line more than once and include generated files, lockfiles, tests, and docs |
| Test surface | 820 test/spec files and about 177,000 test lines versus about 315,000 source lines | Verification became a first-class body of work, roughly 56 test lines per 100 source lines | This is not statement, branch, or mutation coverage |
| Exact-head full suite | 7,517 passing tests and 15 tracked todos in CI run 33361438397 at `e2e7a25d0698bd2fccc1b4387edbd8e93a47b3e2` | A real shared runner executed the broad suite on the visual-handbook candidate | A passing suite proves only the properties the tests encode |

The speed figures are striking, but the boundedness figures matter just as
much. A median of five files per PR is evidence that the system moved away from
big-bang generation toward smaller integration units. The median PR carried 382
added and 10 deleted lines; at the 90th percentile it carried 1,968 additions,
177 deletions, and 17 files. That is still larger than a small maintenance
patch, but far more reviewable than a whole-product prompt.

![ConferenceOS commit and pull-request velocity](./case-study-assets/delivery-velocity.svg)

_Figure 1. Activity accelerated sharply in July and August. Commit and PR counts
are integration activity, not deployments or customer value._

### The automation surface was itself substantial

From 2026-07-01 through the snapshot, GitHub recorded **44,481 Actions workflow
runs across 27 workflow identities**, including retired or renamed workflows
retained in Actions history. The total is not 44,481 builds and certainly not
44,481 independent reviews. Comment events, status refreshes, retries, skipped
paths, cancellations, and exact-head re-evaluations all create runs. The useful
view is the breakdown:

| Automated layer | Runs | Successful | Failed | Cancelled | Skipped | What it checked |
|---|---:|---:|---:|---:|---:|---|
| Core CI | 3,996 | 1,952 | 1,482 | 562 | 0 | Type safety, lint, tests, build preparation, and path-sensitive E2E requirements |
| Security gate | 2,115 | 1,714 | 311 | 90 | 0 | Secret and dependency/security policy checks |
| Agent-quality sensors | 2,802 | 2,050 | 200 | 552 | 0 | Test integrity, placeholder/spec debt, and agent-generated false-proof patterns |
| Schema migration guard | 2,553 | 2,342 | 94 | 117 | 0 | Additive-only and migration-history rules |
| Neon schema rehearsal | 849 | 602 | 152 | 95 | 0 | Isolated database provisioning, apply, rehearsal, verification, and cleanup |
| Preview smoke | 1,454 | 675 | 17 | 16 | 746 | Whether changed paths required and passed a hosted-preview smoke check |
| Devin review workflow | 1,275 | 1,234 | 3 | 13 | 25 | Hosted review dispatch and transport |
| Grok routine-review workflow | 1,176 | 1,144 | 3 | 6 | 23 | Hosted review dispatch and transport |
| Review-evidence evaluator | 17,379 | 5,748 | 2,094 | 7,405 | 2,132 | Whether current-head evidence satisfied the machine policy after comments and status changes |
| Dependabot risk triage | 1,776 | — | — | — | — | Official update metadata, routine versus major classification, and owner-gate labeling |
| Other 17 workflow identities | 9,106 | — | — | — | — | Remaining build, policy, dispatch, maintenance, retired/renamed, and path-specific workflows |

The em dashes mean the aggregate was not decomposed into a trustworthy status
breakdown for this report; they do not mean zero. The ten named layers plus the
17-workflow remainder reconcile to the 44,481-run total.

This table exposes two different kinds of quality work:

1. Deterministic gates repeatedly rejected candidates. For example, core CI
   recorded 1,482 failed runs, the security gate 311, agent-quality sensors 200,
   and isolated schema rehearsal 152.
2. The delivery system itself was expensive. Review comments triggered many
   re-evaluations; head changes cancelled prior work; skipped workflows still
   consumed coordination attention.

Those failure counts must **not** be added together and called defects. One
underlying problem can fail several runs or be retried several times. A red run
may represent infrastructure, stale evidence, or policy rather than application
code. The defensible claim is that automation stopped a large amount of candidate
work before acceptance—not that it found a specific number of unique bugs.

Across the period, the repository averaged **50.3 workflow runs per merged PR**.
That ratio is not an industry metric, but it is a useful local signal. It shows
how much coordination and re-evaluation surrounded each accepted change. Some
of that volume bought safety. Some was retry, cancellation, and policy churn.
The right improvement target is lower feedback latency and fewer duplicate
evaluations without losing the defects that the layers uniquely caught.

### The review tools played different roles

The automated and cross-model reviewers were not interchangeable. GitHub's PR
review records through the snapshot show this operating shape:

| Review layer | Observed coverage | Feedback incidence | How ConferenceOS used it | What the count does **not** mean |
|---|---:|---:|---|---|
| CodeRabbit | 400 review records across 229 merged PRs | 708 actionable inline comments across 193 PRs; 75 PRs received `CHANGES_REQUESTED`; 32 of those later received approval | Automated static PR sweep and a decisive authenticated review-provider path | An inline comment or change request is not necessarily a bug; nitpicks and documentation findings are included |
| Devin Review | 561 review records across 122 merged PRs | 1,412 inline comments across 114 PRs; 116 PRs had a review on the eventual merge head | Advisory first pass on each non-draft head after adoption; authenticated exact-head findings were reject-only | Devin's successful workflow/status meant analysis completed, not “no findings” or PASS |
| Authenticated Codex Connector | 58 structured exact-head verdict records across 32 PRs | 24 FAIL and 34 PASS records; 16 PRs failed at least once; 11 later moved from FAIL to PASS | Manual, cross-vendor judgment for selected high-risk, control-plane, schema, and ambiguous changes | The selected set is risk-biased and is not a repository-wide defect rate |
| Claude review lenses | Repository-wide count not recoverable from trustworthy GitHub identity data | The bounded outcome ledger attributes two must-fix records solely to Claude lenses and one jointly to a correctness lens and Codex | Architecture, correctness, performance, money, and coordinator review; also implementation and merge-captain work at different times | Owner-authenticated comments and changing attribution make a reliable all-history Claude count impossible |

CodeRabbit or Devin reviewed **300 distinct PRs**, 33.9% of all 885 merged PRs;
51 PRs received both. That is not 66.1% “unreviewed” in the ordinary sense:
these integrations were adopted during the measured period, deterministic CI
covered more PRs, and manual local review did not always produce a machine-
attributable GitHub record. It does show why this case study reports coverage
by mechanism rather than implying that every PR received the mature end-state
stack.

![ConferenceOS review feedback incidence](./case-study-assets/review-feedback-incidence.svg)

_Figure 2. The bars intentionally use each provider's native rejection signal.
They are evidence that reviewers produced feedback, not comparable bug rates._

The repository's outcome ledger provides a smaller but more semantically useful
sample. It contains eight PR rows, 16 review rounds, 24 enumerated confirmed
must-fix records, five other catches, and no recorded escaped defect in those
rows. The 24 must-fix records break down as follows:

- 18 were attributed to a Codex-only layer;
- two were attributed to a Claude-only lens;
- three were attributed to CodeRabbit; and
- one was jointly attributed to a correctness lens and Codex.

The five “other catch” records were three CodeRabbit, one Claude, and one Codex.
A separate ledger row summarizes another Tier C review round as 12 confirmed
findings, including a shared-payment refund defect found independently by three
lenses. It is excluded from the 24-record layer tally because the row does not
enumerate a reviewer for every finding. This is a tiny, hand-curated sample from
one operating period. It supports concrete examples and reviewer diversity; it
cannot establish a universal model leaderboard.

### Cross-model review was not ceremonial

The strongest quantitative evidence for model diversity comes from structured
`review-evidence:v1` comments posted through the authenticated ChatGPT Codex
Connector. Through the snapshot there were:

- **58 authenticated exact-head verdict records across 32 PRs**;
- **24 FAIL records and 34 PASS records**;
- **16 of the 32 reviewed PRs received at least one FAIL**;
- **11 of those failed PRs later recorded a PASS** after another candidate head.

In other words, half of the PRs in this reviewed set were rejected at least
once. Forty-one percent of its individual exact-head verdicts were FAIL. The
fail-to-pass sequence on 11 PRs is direct evidence that review changed the
candidate rather than merely blessing it.

The review set was **selected, not random**. High-risk and control-plane work was
more likely to be routed to authenticated Codex review, so 50% is not a
repository-wide defect rate and should not be used to compare teams or models.
It is a measure of value in the work that actually received this review path.
Provider authentication also proves who posted a record; because the repository
had a known implementer-separation enforcement gap on one trusted-provider path,
it does not by itself prove that every one of the 58 records was independent.
The individual review record and commit provenance still matter.

What did these reviews catch? The authenticated FAIL records include concrete,
reachable defects such as:

- preview cleanup that protected the wrong branch names and counted HTTP errors
  as successful deletions (#1015);
- a provider self-review path that could machine-approve its own implementation
  (#1009);
- a cache that claimed to prevent a thundering herd but did not deduplicate
  concurrent in-flight requests (#1021);
- a supposedly fail-open review workflow that exited red on network or malformed
  provider responses (#1011);
- rejected or deleted uploads that could leave vendor-stored objects behind
  (#1025);
- a merge token choice that could suppress post-merge workflows, plus mutable
  evidence and dependency-risk bypasses
  (#1033);
- an older carried PASS that could override a current-head FAIL
  (#1032);
- secret-bearing browser tests that could execute code from an untrusted branch
  (#1345); and
- a rewritten, already-applied migration that created database drift
  (#1353).

Not every FAIL was an application bug. Review also rejected stale heads, missing
evidence, contradictory operator instructions, legal-signoff ambiguity, and
documentation that promised stronger enforcement than the code provided. That
is part of the value: consequential software can fail through an incorrect
runbook or approval boundary as easily as through a bad conditional.

### Security scanning and dependency maintenance

ConferenceOS used several supply-chain and static-analysis layers, but their
operating strength differed.

**Snyk produced a useful point-in-time triage, not continuous enforcement at
the snapshot.** A recorded 2026-07-27 Snyk CLI scan reported 113 Snyk Code
findings and 12 software-composition findings. Issue
#860 records 101 of the
113 code findings as noise and a post-triage baseline of 10 real SAST findings
plus 12 SCA findings, all tracked. Issue
#859 records a useful
example: an MD5 warning was correct syntactically but not a vulnerability
because Mailchimp requires that digest as an API address, not as a security
control. The resulting `.snyk` policy scoped suppressions by rule and path with
reasons instead of muting whole categories.

That triage evidence has two caveats. First, the category arithmetic written in
#860 does not fully reconcile with every detailed bullet, so this case study
preserves the issue's stated baseline rather than presenting it as an
independently reconstructed unique-finding count. Second, Snyk's GitHub Actions
steps were optional and report-only. Logs sampled on July 29, August 7, August
17, August 27, and exact-snapshot security run
33361438396
all report `SNYK_TOKEN not configured`, so the steps skipped fail-open. The
defensible conclusion is: **Snyk improved a manual triage and the future CI
design; it was not an operating continuous control at the snapshot.**

The hard security path came from other layers: the repository security gate,
dependency audit policy, secret scanning, OSV reporting, Semgrep, Trivy, and
the human/agent adjudication around them. Several were initially report-only so
they could be baselined before becoming blockers. An elite operator would track
each control as `enforcing`, `report-only`, or `configured-but-inactive`; simply
listing a scanner in YAML is not evidence that it protected a release.

**Dependabot was active and intentionally constrained.** Through the snapshot,
33 Dependabot PRs merged and 11 closed without merge. The 33 accepted PRs
changed 5,379 added and 4,331 deleted lines with a two-file median. The policy
grouped weekly patch/minor npm updates, kept major updates separate, labeled
routine versus owner-gated risk from official metadata, and prohibited silent
major auto-merge. The 75% merge share among 44 resolved Dependabot PRs is not a
success rate: several closed PRs were superseded groups or intentionally
rejected incompatible majors. It does show that dependency automation generated
real maintenance flow while the merge captain retained a reject path.

### Quality also has a cost curve

Authenticated review proves that model diversity found real defects. It does
not prove that every review round was useful. A separate August operational
sample of seven PRs measured 23 review rounds, a 3.3-round mean, and six
invocations with no valid verdict. Roughly half of those rounds fixed no product
defect. Together the two datasets show why the process changed:

- cross-model review should remain because it catches material defects;
- review needs a blocking-severity contract so style and open questions do not
  create endless revision loops;
- a missing verdict is a tooling failure, never an implicit pass;
- reviewing the issue contract before implementation is often cheaper than
  discovering a design error after code exists; and
- work-in-progress caps protect review capacity from being overwhelmed by code
  generation capacity.

The useful target is not the most reviews. It is the fewest independent rounds
that reliably expose material defects before the exact candidate merges.

### What these numbers do not prove

Repository telemetry can support claims about scale, throughput, and the
behavior of the delivery controls. It does not establish:

- production uptime, latency, or incident rate;
- escaped-defect rate or mean time to recovery;
- line, branch, mutation, or requirements coverage;
- accessibility across every assistive technology;
- security against every threat;
- actual organizer time saved or customer satisfaction;
- model, provider, and infrastructure cost per accepted outcome; or
- that every merged change followed the intended authority policy.

Those require production observations, user research, incident records, cost
receipts, and a separate release audit. High velocity and high quality are not
opposites here: the project achieved velocity by generating candidates quickly,
then spending substantial automation and review effort rejecting the wrong
ones. The quality claim rests on that rejection system, not on the raw volume of
code.

## An elite DevOps operator's review

This section applies the published DevOps lenses associated with Gene Kim and
DORA; it does **not** claim to speak for Gene Kim or imply his endorsement.
Kim's [Three Ways](https://itrevolution.com/articles/a-personal-reinterpretation-of-the-three-ways/)
emphasize flow, feedback, and continual experimentation and learning. His
[Five Ideals](https://itrevolution.com/articles/five-ideals-of-devops/) add
locality and simplicity, focus and flow, improvement of daily work,
psychological safety, and customer focus. DORA's
[software delivery metrics](https://dora.dev/guides/dora-metrics/) distinguish
throughput from instability and require production deployment and recovery
data—not PR counts.

### Executive verdict

ConferenceOS demonstrates a **high-output candidate-delivery system with strong
feedback mechanisms**. It does not yet provide enough production evidence to
call the overall system elite DevOps. The project measured candidate generation
and integration exceptionally well; it measured customer outcomes, production
deployment performance, escaped defects, recovery, and governance compliance
much less completely.

That distinction matters. A 46-minute PR open-to-merge median is impressive,
but it is not DORA change lead time because it starts after implementation and
ends before production. A 50% rejection incidence in selected Codex-reviewed
PRs shows that cross-model review had value; it does not reveal production
change-failure rate. Seven thousand passing tests show a large verification
surface; they do not reveal availability or customer success.

### Operator scorecard

| Lens | Evidence | Operator assessment | Next control or measure |
|---|---|---|---|
| Flow | 885 merged PRs; 46-minute PR median; five-file median; 95% merged within 24 hours | Strong integration flow and small-batch tendency | Measure commit-to-production lead time and time spent before PR open |
| Feedback | CI, security, schema, preview, CodeRabbit, Devin, Codex, Claude; concrete fail-to-pass histories | Strong and demonstrably useful, but expensive and noisy | Track confirmed unique defects, false positives, reviewer latency, and adjudication minutes by layer |
| Continual learning | Outcome ledger, exact-head gates, WIP caps, schema serialization, post-failure workflow repairs | Good instincts; the system changed based on failure | Make outcome-ledger capture automatic and complete; it currently covers only a small sample |
| Locality and simplicity | 51% of PRs touched at most five files; isolated worktrees and bounded lanes | Delivery locality improved, while product and control-plane complexity remained high | Track dependency fan-out, ownership hot spots, and files most often touched together |
| Focus and constraint management | WIP caps recognized review/merge capacity as the bottleneck | Correct constraint identified; generation capacity was not the limiting factor | Measure queue age, merge-ready wait, review utilization, and cancelled work |
| Improvement of daily work | 2,802 agent-quality runs; process fixes were first-class work | Strong investment, though 50.3 workflow runs per merged PR signals orchestration tax | Reduce duplicate re-evaluation and infrastructure-caused reds without lowering rejection sensitivity |
| Security and supply chain | 2,115 security-gate runs; manual Snyk triage; 33 Dependabot merges; multiple report-only scanners | Mixed: broad coverage design, but Snyk inactive in CI and several scanners not enforcing | Publish a control matrix with owner, state, last successful run, finding SLA, and fail behavior |
| Customer focus | Rich product surface and contextual handbook | Product intent is clear; quantitative customer outcome evidence is absent | Measure organizer task success, time saved, activation, error rate, and support burden |
| Psychological safety and joy | Written separation of builder, reviewer, and owner roles; repeated process repair after failures | The doctrine reduces pressure to self-approve, but no team survey or behavioral dataset supports a stronger claim | Measure review climate, rework burden, interruption load, and whether operators can surface bad news without penalty |
| Production stability | No complete deployment, incident, rollback, or recovery dataset in this study | Not scorable | Capture DORA's current five measures: change lead time, deployment frequency, failed-deployment recovery time, change fail rate, and deployment rework rate |
| Governance and authority | Exact-head evidence and owner gates were designed, but closeout audits found bypasses | Material control-plane weakness | Make authorization a platform event or protected-environment approval that automation cannot synthesize |

### The most important process finding: review capacity was the constraint

The code-generating fleet could produce candidates faster than independent
reviewers and the merge captain could verify them. The evidence is visible in
the number of cancellations, repeated review-evidence evaluations, multi-round
reviews, and the eventual WIP cap. An operator following the First Way would not
maximize agent utilization. They would subordinate generation to the review and
integration constraint, keep batches small, and expose queue age.

This is why “add another coding agent” was often the wrong improvement. The
better moves were better issue contracts, fewer simultaneous lanes, current-
head evidence, runtime smoke, and reviewer specialization by risk tier. In Gene
Kim's terminology, these changes improved flow by making feedback faster and
more local instead of merely increasing work in process.

### The feedback system worked—and also reviewed itself into trouble

The Second Way is the strongest part of the story. Cross-model review found
security boundary errors, non-atomic money and idempotency paths, stale legal
copy, false cleanup success, self-review bypasses, schema drift, accessibility
gaps, and misleading operator documentation. Multiple models were valuable
because their blind spots differed: CodeRabbit supplied continuous line-level
pressure; Devin supplied broad advisory passes; Codex repeatedly challenged
control-plane and concurrency claims; Claude lenses contributed architecture,
performance, correctness, and coordination judgment.

But feedback volume is not feedback quality. The bounded seven-PR sample found
six no-verdict invocations and many rounds that fixed no product defect. The
44,481 workflow total includes thousands of cancelled and skipped runs. This is
the classic danger of optimizing a local proxy: “more reviews” can increase
lead time without increasing safety. The next maturity step is a reviewer
economics ledger: unique confirmed catch, severity, false-positive outcome,
minutes to adjudicate, and whether the defect would have escaped another layer.

### The governance system was designed better than it was enforced

A post-snapshot 1.0 closeout audit flagged eight merged PRs—
#1767,
#1769,
#1771,
#1774,
#1780,
#1781,
#1782, and
#1784—for unresolved
owner-command and/or independent exact-head evidence exceptions. This is not a
count of code defects, and several merges had otherwise valid CI or review
work. It is evidence that a policy expressed as comments and bot-postable
markers remained bypassable.

An elite system makes the safe path the easy path and the prohibited path
structurally unavailable. Owner authorization should be a protected deployment
or merge-environment approval, signed platform event, or similarly non-
synthesizable control bound to the exact head. A bot should not be able to
manufacture the evidence that authorizes its own next action. Until each
exception is explicitly retained or reverted, governance compliance remains
open even if the code is useful.

### What would make this an elite evidence system

1. Instrument the complete value stream from committed change to production,
   not only PR open to merge.
2. Emit deployment, rollback, incident, recovery, and unplanned-rework events
   into one durable ledger so DORA metrics are calculable.
3. Record every review finding with exact head, severity, disposition,
   confirming test, reviewer, adjudication time, and escape status.
4. Publish a control-state matrix: enforcing, report-only, inactive, or
   owner-gated. Include the latest successful execution and expected failure
   behavior.
5. Make owner authority non-forgeable and exact-head-bound at the platform
   layer.
6. Add customer outcomes: organizer time-to-complete, task success, support
   contacts, activation, retention, and error burden.
7. Treat the review queue as the constraint. Keep WIP at or below demonstrated
   review capacity; add coding agents only when that constraint moves.
8. Preserve the habit that worked best: when a model finds a real class of
   failure, turn it into a deterministic test or gate so future review capacity
   can move to new problems.

The most credible conclusion is therefore not “AI built production software
faster than humans.” It is: **a nontraditional product owner used AI to create a
large, working software system quickly, and the team learned that the decisive
skill was building a socio-technical rejection, evidence, and authority system
around code generation.** The repository proves remarkable candidate velocity
and valuable cross-model feedback. The next frontier is proving production
outcomes and making governance enforcement as strong as the written doctrine.

## Case study map

1. [Quantitative evidence: velocity and quality](#quantitative-evidence-velocity-and-quality)
2. [An elite DevOps operator's review](#an-elite-devops-operators-review)
3. [The product hypothesis](#the-product-hypothesis)
4. [Build chronology and inflection points](#build-chronology-and-inflection-points)
5. [What the project produced](#what-the-project-produced)
6. [Architecture and design](#architecture-and-design)
7. [The AI development system](#the-ai-development-system)
8. [What worked](#what-worked)
9. [What failed or cost more than expected](#what-failed-or-cost-more-than-expected)
10. [The non-programmer operating model](#the-non-programmer-operating-model)
11. [Reusable prompts and working patterns](#reusable-prompts-and-working-patterns)
12. [People, skills, time, and cost](#people-skills-time-and-cost)
13. [Safety, security, and release authority](#safety-security-and-release-authority)
14. [A repeatable starter playbook](#a-repeatable-starter-playbook)
15. [Glossary and source map](#glossary-and-source-map)

## The product hypothesis

### The product

ConferenceOS is an open source (AGPL-3.0-or-later) conference operating system. One organization
can use one deployment to run multiple events while keeping event operations
properly scoped. The product brings together public event pages, calls for
proposals, speaker review, schedules, tickets and registration, check-in,
attendee operations, sponsorships, CRM, support, messaging, promotions,
reporting, projects, and event administration.

Its defining product idea is not merely "conference software with a chatbot."
It is designed to be **AI-native and agent-run**: authorized agents can read
structured event context, use role-limited tools, propose or perform approved
operations, and leave an audit trail. Humans retain responsibility for
credentials, permissions, money, publishing, legal commitments, destructive
data work, and release decisions. The canonical positioning and its claim
limits are in [PRODUCT-POSITIONING.md](./PRODUCT-POSITIONING.md).

### The operational problem

Conference teams commonly operate through a collection of unrelated tools:
forms, spreadsheets, ticketing systems, email platforms, project boards,
sponsor trackers, website builders, check-in apps, and ad hoc documents. Each
handoff creates duplicate data, stale status, and another place an organizer
must remember to check.

ConferenceOS was designed around a different mental model: the event should
have one operational system of record, and both people and authorized agents
should work from the same event-scoped context. The goal was not to replace
every specialist provider. The goal was to make ConferenceOS the operating
spine that knows what the event is, who may do what, what has happened, and
what still needs attention.

### The starting hypothesis: prototype the whole operating model

The first prototype was unusually broad and fast. The reliable system that
followed, however, was built through thousands of bounded changes.

The repository began in April 2026 with a small number of large scaffolding
commits covering many product phases. That was valuable because it made the
vision tangible immediately. It also produced the normal liabilities of a
big-bang prototype: inconsistent boundaries, optimistic assumptions, weak
tests, and features that looked more complete than their operational details.

The project effectively restarted its engineering discipline in July. CI,
database separation, migration history, fail-closed authentication, security
checks, tests, issue contracts, worktree isolation, review evidence, and release
controls became first-class work. Repository history is visibly bursty: 2,372
of the 2,383 commits in the dated snapshot landed in July and August. The
important story is therefore not "one magical prompt." It is **prototype
quickly, then turn every assumption into a contract or a test**.

### A working definition of serious vibe coding

Vibe coding means expressing product intent in ordinary language and using AI
to translate that intent into designs, code, tests, documentation, and working
software. The human stays focused on outcomes and judgment rather than typing
every line or memorizing framework syntax.

For a small experiment, vibe coding can be informal. For a consequential
system, the useful version is closer to **vibe product development**:

- the human explains the problem, user, constraints, and desired result;
- an agent explores the existing system and proposes a bounded change;
- another agent or tool attempts to disprove it;
- automated gates execute the acceptance criteria;
- the human approves consequences that belong to the human;
- the exact reviewed version—not a later approximation—is what ships.

The human can know little coding syntax and still do this well. The human
cannot be indifferent to data, permissions, money, privacy, reliability, or
whether the software actually works.

### The builder model

Mark Hinkle was the product owner, domain expert, prioritizer, and final
authority. AI systems supplied much of the analysis and implementation labor.
The fleet has included Claude Code/Cowork, Codex, Grok CLI, Devin, specialized
review services, and deterministic CI tools. Dedicated GitHub Apps commit agent
work so authorship and review authority remain distinguishable.

That does not mean every line was generated or every decision delegated. It
means the unit of work changed. The human increasingly worked in product
decisions, issue contracts, evidence reviews, provider configuration, and
acceptance rather than in keystrokes.

### The product owner's role

The owner's most valuable contributions were the things an AI could not safely
infer:

- identify the real operational pain from conference experience;
- decide what belonged in the product and what should stay with an external
  provider;
- choose priorities and reject attractive distractions;
- define what “done” meant in language users could recognize;
- decide product naming, experience, and business posture;
- control production accounts, credentials, billing, legal commitments, and
  outward-facing sends;
- exercise judgment when tests, reviewers, or agents disagreed;
- accept or reject risk at the exact version being shipped.

The owner did not need to personally implement every API route. The owner did
need to understand the consequence of an API route that could expose another
event's data.

## Publication note

This draft is being removed from the release tree in an ordered follow-up because its original length exceeds the repository's per-pull-request changed-line limit. It is not current product documentation.
