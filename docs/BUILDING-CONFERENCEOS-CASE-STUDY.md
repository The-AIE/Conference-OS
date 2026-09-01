# Building ConferenceOS: a domain expert, an AI software team, and the harness above the harness

> A case study for product leaders, operators, and software professionals on
> building a substantial application with AI while keeping quality, evidence,
> and consequential decisions under human control.

ConferenceOS began as an ambitious product: turn the working knowledge of an
experienced conference operator into a real multi-event operating system. It
became something more consequential. The repository was a live learning
environment for discovering how significant software can be designed, built,
reviewed, and governed by a fleet of AI coding agents under the direction of a
domain expert who was not trying to become a full-time programmer.

That distinction is important. ConferenceOS was not built by finding one
perfect model or writing one perfect prompt. It was built by giving different
jobs to different systems. Claude Code, Codex, Grok, and Devin researched,
wrote, or reviewed changes. CodeRabbit added another review layer. Cortex
carried selected lessons from one otherwise forgetful agent session to the
next. Automated checks repeatedly tested the work. Each system could contribute
part of the result. None could safely own the whole process.

The engineering challenge therefore moved up one level. It was no longer only
“How do we produce code?” It became “How do we direct several fast but fallible
AI workers without mistaking activity for progress, a confident answer for
proof, or an automated green check for human permission?”

ConferenceOS became the laboratory in which that higher-order system was
discovered. In ordinary terms, the team learned to write a clear work order,
give each AI worker its own workbench, have a different reviewer inspect the
result, attach every test and approval to the exact version being considered,
and stop automation before it crossed a boundary that belonged to a person.
Failures were not merely repaired. The useful ones were translated into
repeatable controls so the next agent and the next proposed change inherited
the lesson.

This is the bridge from ConferenceOS to **the Gibson**.

The Gibson is not intended to be another coding agent. A coding harness is the
software environment that lets an AI model inspect a codebase, use tools, edit
files, run tests, and propose a change. The Gibson is the **manager of those
harnesses**. It decides which work is ready, prevents two workers from colliding,
records who produced what, sends the result to an independent reviewer, gathers
proof about the exact version, applies stronger checks to riskier work, and
returns consequential decisions to the right human at the right moment.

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
the promise and the cost of doing that manually. The Gibson is the attempt to
turn those hard-won operating patterns into infrastructure: a repeatable system
for coordinating many agent harnesses, learning from their different failure
modes, and producing evidence that a human can responsibly trust.

This case study tells that story. It explains how ConferenceOS was designed
and built, what worked, what failed, which controls proved necessary, and what
must be generalized into the Gibson. For instructions on operating the product,
use the illustrated [ConferenceOS user handbook](./user/README.md).

## How to read this case study

This document deliberately serves two audiences.

- **If you do not write software**, begin with the executive summary, then read
  [The product hypothesis](#the-product-hypothesis),
  [Build chronology and inflection points](#build-chronology-and-inflection-points),
  [What worked](#what-worked),
  [What failed or cost more than expected](#what-failed-or-cost-more-than-expected),
  and [The non-programmer operating model](#the-non-programmer-operating-model).
  Those sections explain the story, decisions, and practical method without
  requiring knowledge of a programming language.
- **If you build or operate software**, the quantitative evidence, architecture,
  AI delivery system, DORA and SPACE comparison, measurement method, and source
  appendices preserve the technical detail needed to challenge the conclusions
  or reproduce the method.
- **If you have six minutes**, read the mental model below, the case-at-a-glance
  table, the executive verdict, and the central lesson. The document does not
  require a cover-to-cover reading to be useful.

Technical detail is not hidden or replaced with metaphor. It appears after the
plain-language explanation and is labeled so a specialist can go directly to
the implementation and evidence.

### A non-coder's mental model

The development system can be understood as a small, evidence-driven workshop:

| Workshop idea | ConferenceOS term | What it did |
|---|---|---|
| A clear work order | **Issue contract** | Described the user problem, boundaries, acceptance tests, and decisions that still belonged to the owner. |
| A separate workbench | **Branch and worktree** | Kept one agent's files and in-progress change from colliding with another's. |
| A package presented for inspection | **Pull request (PR)** | Collected the proposed change, discussion, automated checks, and review evidence in one place. |
| An automated inspection line | **Continuous integration (CI)** | Built and tested the proposed version in a shared environment instead of trusting the worker's report. |
| A second inspector | **Cross-model review** | Asked a different AI provider—one that did not write the change—to look for defects and weak proof. |
| A tamper-evident version label | **Commit SHA / exact head** | Identified the precise version tested and reviewed; any later edit required new evidence. |
| A locked control room | **Owner gate** | Stopped automation before secrets, money, legal terms, destructive data work, or production release. |
| A scoped field notebook | **Cortex** | Let later agents recall selected, source-backed lessons without pasting the entire project history into every prompt. |
| The workshop manager | **The Gibson** | Coordinates the workers, inspectors, queues, evidence, risk rules, memory, and human decisions across many coding harnesses. |

### The method in one pass

1. The owner describes an outcome in domain language: who needs what, why it
   matters, what must remain unchanged, and which consequences require approval.
2. The request becomes a bounded work order with visible acceptance criteria.
3. A builder agent works in an isolated directory and proposes code, tests, and
   documentation.
4. Shared automation builds the exact proposal and tries known failure cases.
5. A different model attempts to disprove the builder's claims.
6. The candidate is revised until the tests and independent review agree on the
   same exact version.
7. Routine work can integrate; consequential work stops for the owner's explicit
   decision. Production release remains a separate act.

The code matters, but the repeatable system around the code is the subject of
this case study.

## Executive summary

**Executive verdict.** ConferenceOS demonstrates that a domain expert without a
traditional software-engineering background can direct the creation of a
substantial software product with AI coding agents. The person does not need to
type most of the code. The person does need to define the real-world problem,
recognize harmful consequences, demand evidence, and decide where automation
must stop. Engineering discipline did not disappear; it moved into clearer work
orders, small assignments, tests that express business rules, independent
review, proof tied to the exact version, and explicit human decisions.

In roughly five months, the project grew into a proprietary conference operating
system spanning public sites, programming, registration, attendee operations,
sponsors, customer relationship management (CRM), support, communications,
reporting, and administration. At the dated repository snapshot it contained
**2,383 saved code versions (commits), 885 merged review packages (pull
requests), 181 application page routes, 68 API routes, 173 database models, 820
test/spec files, about 315,000 source lines, and about 177,000 test lines**. One
complete automated run against a precisely identified version recorded **7,517
passing tests and 15 tracked todos**. The typical merged change touched five
files; the typical pull request was open for 46 minutes before merging; and 95%
of measured pull requests merged within 24 hours.

Those numbers show extraordinary speed in producing, checking, and integrating
candidate changes.
They do **not** by themselves prove customer value, production reliability, or
elite software-delivery performance. The current DORA measures require
production deployment and incident evidence that this study did not capture.
The SPACE comparison reaches the same caution from another direction: the
repository richly measures system activity and partially measures collaboration
and flow, while satisfaction, well-being, and outcome performance remain largely
unmeasured. The central executive finding is therefore not "AI made software
development fast." It is more specific: **AI made the production of candidate
changes abundant, which moved the organizational constraint to specification,
review, integration, evidence, and authority.**

For readers new to these frameworks: **DORA** asks whether software reaches
production quickly and recovers safely when changes fail. **SPACE** asks whether
productivity is healthy across people, teams, and systems rather than reducing
it to a count of commits or tickets. Both are used here as disciplined questions,
not as badges or scores.

### The case at a glance

| Executive question | ConferenceOS answer |
|---|---|
| **What problem was solved?** | One operator's conference knowledge was converted into a multi-event operating system broad enough to support the real work of organizers, attendees, speakers, sponsors, and administrators. |
| **What was unusual about the method?** | Claude Code, Codex, Grok, Devin, and CodeRabbit were used as a fleet with different jobs; Cortex supplied shared, scoped memory across their otherwise cold-start sessions; and deterministic CI checked executable claims. The system progressively separated builder, reviewer, and owner roles instead of asking one model to do everything. |
| **What created velocity?** | Fast vertical prototypes, small pull requests, isolated worktrees, reusable patterns, automated tests, preview environments, and the ability to run bounded agent lanes concurrently. |
| **What created quality?** | Business invariants encoded as tests, cross-model rejection, exact-head review, schema rehearsal, security and dependency gates, bot provenance, and human escalation for consequential boundaries. |
| **What was the limiting constraint?** | Review and integration capacity, not code generation. Unlimited agent concurrency increased work in process, stale evidence, and coordination cost faster than it increased accepted value. |
| **What failed repeatedly?** | Big-bang prompts, ambiguous issue contracts, shared working directories, stale-head approvals, no-verdict reviews, duplicated gate runs, and policy expressed in comments that automation could synthesize or bypass. |
| **What is the defensible outcome?** | A broad working product, a large verification surface, a documented record of material pre-merge catches, and a clearer operating model for governing AI-generated changes. Production and customer-outcome claims remain deliberately bounded. |
| **What should be productized next?** | The Gibson: a control harness that coordinates coding harnesses, preserves provenance and independence, measures the real constraint, joins delivery evidence to outcomes, and returns authority to the correct human. |

### What the evidence says

1. **The fleet produced real throughput, not a single generated dump.** Activity
   concentrated in July and August, but it was decomposed into hundreds of
   integration units. Fifty-one percent of merged PRs touched at most five files.

2. **Independent review was operationally meaningful.** In the selected set of
   32 PRs with authenticated Codex exact-head verdicts, 16 failed at least once
   and 11 later moved from FAIL to PASS after revision. The bounded outcome
   ledger records material catches across Codex, Claude, and CodeRabbit. Model
   diversity mattered because the reviewers' blind spots differed.

3. **Automation rejected substantial candidate work, but raw failure totals are
   not defect counts.** GitHub recorded 44,481 workflow runs across 27 workflow
   identities. Core CI, security, agent-quality, and schema rehearsal produced
   thousands of failed, cancelled, or skipped runs. One underlying problem could
   trigger several runs, and some failures were infrastructure or evidence
   defects. The useful measure is unique confirmed catches and avoided escapes,
   not the largest possible number of red checks.

4. **Cortex changed the prescribed cold-start process from implicit memory to a
   scoped recall step.** The project first relied on repository Markdown and
   hand-carried prompts. By
   late August, the fleet dispatch template required a Cortex query before
   implementation. Preserved logs prove that agents made scoped queries and
   disclosed empty results. A setup-review artifact labels one database-
   isolation constraint as Cortex recall, while the final spec says the live
   query returned no entry; that inconsistency prevents claiming a confirmed
   Cortex catch or a causal reduction in review rounds.

5. **The operating system around the agents became as important as the product
   code.** Isolated worktrees prevented agents from corrupting one another's
   state. Bot identities made provenance inspectable. Exact-head evidence stopped
   a review of one candidate from silently authorizing another. Work-in-process
   caps protected the review constraint. Each control was learned through a
   concrete failure.

6. **Governance remained the largest material weakness.** The project designed
   strong owner, schema, review, and release rules, yet a closeout audit found
   multiple merges where comment-based approval evidence did not match the
   intended policy. The lesson is structural: a bot must not be able to create
   the evidence that authorizes its own next consequential action.

### DORA and SPACE conclusion

ConferenceOS is best described as a **high-output candidate-delivery system with
strong feedback mechanisms and incomplete production-outcome telemetry**. None
of DORA's five current production-delivery measures can be responsibly calculated
from the snapshot. Under SPACE, activity is evidenced at the system level;
communication, collaboration, efficiency, and flow are partially evidenced at
team or group and system levels; individual experience, satisfaction,
well-being, and customer or service performance require direct measurement.

This prevents two common errors. The 46-minute PR median must not be relabeled as
DORA change lead time, and agent activity must not be relabeled as developer
productivity. Both frameworks point toward the same next step: connect code,
review, deployment, incident, customer, cost, and human-experience events without
turning the resulting telemetry into individual surveillance or a competitive
scoreboard.

### Executive recommendations

1. **Instrument the production boundary.** Join issue, commit, PR, release,
   deployment, rollback, incident, recovery, and rework events so the current
   five DORA measures are calculable by application or service.
2. **Measure outcomes beside activity.** Add organizer task success, time saved,
   support burden, escaped defects, accessibility outcomes, and a voluntary,
   cohort-level human-experience pulse.
3. **Productize the control plane in the Gibson.** Make claim isolation,
   provenance, reviewer independence, exact-head binding, scoped Cortex recall,
   risk-tier gates, and non-synthesizable owner approval platform capabilities
   rather than prose conventions. Record which recalled assertion changed a
   specification so memory value can be measured instead of assumed.
4. **Preserve cross-model review while reducing review waste.** Track each unique
   confirmed finding, its severity, confirming test, false-positive disposition,
   adjudication time, and whether another layer would have caught it.
5. **Manage the constraint, not agent utilization.** Limit work in process by
   available review and integration capacity. More agent output is harmful when
   it merely increases queue age, context switching, and stale evidence.

**Bottom line:** ConferenceOS is a credible case that significant software can
be developed through disciplined vibe coding under domain-expert direction.
Here, vibe coding meant converting domain judgment into bounded agent work and
verification, not asking one model for a finished product. Its strongest lesson
is not that coding knowledge no longer matters. It is that the scarce capability
moves from typing code to designing intent, judging tradeoffs, constructing
evidence, and governing a fleet of machines that can produce code faster than an
organization can safely understand it. The Gibson is the opportunity to make
that discipline repeatable.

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

**Plain-language reading.** This section asks two simple questions: how much
work moved through the system, and how often did the system force that work to
be checked or revised? A commit is a saved version, a pull request is a proposed
change presented for inspection, and a workflow run is one automated response
to an event. None of those units equals customer value or a unique defect. They
are evidence about the delivery process.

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
| Exact-head full suite | 7,517 passing tests and 15 tracked todos in [CI run 33361438397](https://github.com/The-AIE/conference-os/actions/runs/33361438397) at `e2e7a25d0698bd2fccc1b4387edbd8e93a47b3e2` | A real shared runner executed the broad suite on the visual-handbook candidate | A passing suite proves only the properties the tests encode |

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
  as successful deletions ([#1015](https://github.com/The-AIE/conference-os/pull/1015));
- a provider self-review path that could machine-approve its own implementation
  ([#1009](https://github.com/The-AIE/conference-os/pull/1009));
- a cache that claimed to prevent a thundering herd but did not deduplicate
  concurrent in-flight requests ([#1021](https://github.com/The-AIE/conference-os/pull/1021));
- a supposedly fail-open review workflow that exited red on network or malformed
  provider responses ([#1011](https://github.com/The-AIE/conference-os/pull/1011));
- rejected or deleted uploads that could leave vendor-stored objects behind
  ([#1025](https://github.com/The-AIE/conference-os/pull/1025));
- a merge token choice that could suppress post-merge workflows, plus mutable
  evidence and dependency-risk bypasses
  ([#1033](https://github.com/The-AIE/conference-os/pull/1033));
- an older carried PASS that could override a current-head FAIL
  ([#1032](https://github.com/The-AIE/conference-os/pull/1032));
- secret-bearing browser tests that could execute code from an untrusted branch
  ([#1345](https://github.com/The-AIE/conference-os/pull/1345)); and
- a rewritten, already-applied migration that created database drift
  ([#1353](https://github.com/The-AIE/conference-os/pull/1353)).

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
[#860](https://github.com/The-AIE/conference-os/issues/860) records 101 of the
113 code findings as noise and a post-triage baseline of 10 real SAST findings
plus 12 SCA findings, all tracked. Issue
[#859](https://github.com/The-AIE/conference-os/issues/859) records a useful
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
[33361438396](https://github.com/The-AIE/conference-os/actions/runs/33361438396)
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

### What Cortex is

Cortex is a private, single-tenant organizational memory service for AI agents.
It is not a coding model, an autonomous coordinator, or merely a vector database.
The models remain replaceable and continue to supply reasoning; Cortex preserves
the organization's accumulated knowledge across model, vendor, and session
changes. Its product promise is concise: **rent the intelligence; own the
memory.**

The service exposes Model Context Protocol (MCP) tools over authenticated HTTPS.
In the studied deployment, the Next.js service ran in the owner's Vercel account
and stored its data in the owner's Neon Postgres database with pgvector. Claude
Code and Cowork, Codex, Grok, ChatGPT Work, Hermes, and other MCP-capable clients
could therefore reach the same memory without sharing a runtime or conversation.
The architecture below was verified against the private Cortex repository at
commit `91c5f1d68e163bf9a88142e7a6a2f005e6b7a204`.

![Cortex private agent-memory architecture](./case-study-assets/cortex-architecture.svg)

#### Two memory layers, not one undifferentiated archive

Cortex separates what was ingested from what an agent should normally trust:

| Layer | Contents | Primary interface | Why it exists |
|---|---|---|---|
| **Corpus** | Source documents and embedded chunks, including repository material, connector output, transcripts, notes, and direct ingests | `cortex_search` | High-recall drill-down when a curated fact lacks enough detail |
| **Assertions** | Atomic, curated, provenanced facts classified as episodic, semantic, or procedural | `cortex_recall` | A small, high-signal advisory memory surface; agents must verify mutable facts against live systems |
| **Entities; links scaffolded** | Named people, companies, projects, and places, plus a schema and read path for links to assertions or sources | `cortex_who_is` | A foundation for navigable organizational context; at the verified commit, entity rows existed but application code did not yet populate `entity_links` |
| **Control records** | OAuth token hashes, connector watermarks, schema version, and client attribution | Auth, cron, and `cortex_doctor` | Operational safety, incremental ingestion, revocation, and health evidence |

Assertions are bi-temporal. `valid_from` and `valid_until` describe when a claim
was true in the world; `asserted_at` and `last_confirmed_at` describe when Cortex
learned or reconfirmed it. A retired assertion remains in history but drops out
of ordinary recall. Assertions also carry confidence, half-life, sources, scope,
sensitivity, and the authenticated client label that wrote them.

#### The end-to-end memory path

1. **Ingest.** Connectors or agents push a source through a normalize, chunk,
   label, embed, and upsert pipeline. Content hashes make unchanged re-ingestion
   a no-op; connector watermarks advance only after a complete run.
2. **Store the corpus.** Sources and chunks retain raw, searchable context with
   provenance. Vector indexes support semantic similarity and Postgres
   `tsvector` indexes support lexical search.
3. **Consolidate.** A scheduled pass examines newly ingested material and
   proposes at most three durable facts per source. Most documents correctly
   produce none. Accepted facts flow through the same dedupe path as a direct
   `cortex_remember` call, so a restated fact reinforces its confirmation time
   instead of multiplying rows.
4. **Retrieve.** `cortex_recall` searches assertions through vector similarity
   and full-text search, combines the two rankings with Reciprocal Rank Fusion
   (`k=60`), multiplies relevance by decayed assertion strength, and returns
   claims with provenance. `cortex_search` applies the same hybrid idea to raw
   chunks when the agent needs passages rather than facts.
5. **Correct the memory.** `cortex_affirm` reconfirms a live assertion.
   `cortex_forget` retires it with a reason and optional replacement without
   destroying the historical record. An operator can record a replacement after
   review; automated consolidation deliberately flags possible staleness instead
   of silently erasing a possible truth.
6. **Maintain it.** Vercel cron runs incremental ingestion, consolidation, and
   OAuth cleanup. A local scheduled job handles transcripts that a remote
   serverless function cannot read from the operator's machine.

#### Trust boundaries

The architecture makes several consequential boundaries explicit:

- clients authenticate with labelled static bearer tokens or OAuth 2.1 using
  PKCE; OAuth access and refresh tokens are stored only as hashes;
- write tools require `cortex:write`, while reads can use a narrower scope;
- scope and sensitivity are SQL predicates, not prompt instructions; the
  underlying query layer permits secret-classified reads only with an explicit
  request and concrete scope, while the published MCP recall/search tools expose
  no secret-read flag at all;
- the operating rule still forbids using Cortex as a password manager or
  storing credentials, regardless of the schema's sensitivity labels;
- the owner controls the Vercel service and Postgres database, and can export
  the memory using a published schema and offboarding procedure;
- retrieved context is sent to whichever model provider the operator selected,
  so Cortex provides model choice rather than query secrecy; and
- memory remains advisory. Current code, GitHub state, CI output, and provider
  state overrule a remembered assertion whenever the fact can have changed.

### Cortex agent memory: before and after

Every coding agent starts a new session without the lived context of the agents
that came before it. ConferenceOS first addressed that problem with two private,
versioned Markdown files: root `MEMORY.md` for compact lessons and
`docs/fleet-memory.md` for the longer operating record. That was a meaningful
improvement over chat-only memory. At this edition's head the two files contain
491 lines and about 5,748 words of inspectable operational context.

Markdown alone still has a cold-start weakness: the worker must know which file
to open and which phrase to search. Cortex added a semantic layer shared across
the fleet. By 2026-08-12, six agent clients were connected to the private Cortex
instance. Its frozen evaluation snapshot contained 2,151 live assertions and
722 entities. On a reviewed 100-question retrieval set, the dated baseline
recorded **R@5 of 0.9217 and MRR of 0.8334**. Those are retrieval-quality
measures, not software-delivery outcomes. R@5 is the mean, across cases, of the
fraction of each case's expected assertion IDs found in the top five results;
MRR scores the reciprocal rank of the first expected assertion.

By 2026-08-24, the fleet dispatch template made scoped Cortex recall a required
pre-implementation step: query the subsystem and mechanism before writing code,
use raw search only when recall lacks detail, and report any contradiction with
the issue contract. The layered design became:

| Stage | Before standardized Cortex recall | With Cortex in the dispatch loop |
|---|---|---|
| Session start | Agent received the issue, prompt, repository, and whatever context the coordinator remembered to carry | Agent also queried scoped, semantically retrievable assertions shared by the fleet |
| Durable lesson | Written into repository Markdown or left in a private session | Distilled into versioned Markdown for auditability and Cortex for cross-agent recall |
| Search mode | Known-path reading and lexical search | Scope-filtered assertion recall, with raw corpus search as drill-down |
| Missing knowledge | Often discovered after code or review exposed the gap | An explicit empty result told the worker to inspect code and docs rather than invent a memory |
| Contradiction | Could remain hidden in another session or document | Worker was required to disclose a recall/spec conflict before implementation |
| Evidence | Git history showed the written lesson | Recall could return the assertion, but this first version did not yet log assertion-to-PR outcome lineage |

The observed ConferenceOS after-sample is small but instructive. Four preserved
work items required or recorded scoped Cortex recall. Seed-purge, demo group-
checkout, and reminder-watchdog queries returned no relevant assertion or no
contradiction. The easy-setup record is internally inconsistent: its multi-lens
review labels the production-branch/database-isolation constraint as Cortex
recall, while the final spec says the live query returned no existing entry and
the constraint came from repository documents and session memory. The nulls are
useful evidence, but the contradiction means this study cannot count the setup
finding as a verified Cortex-assisted catch. An unverified but plausible
mechanical explanation is that the final spec retained a section titled
`Cortex recall` even though the section body recorded a null result, and a
downstream review lens quoted the heading as provenance.

The honest before/after result is therefore asymmetric:

- **Before Cortex was standardized**, a dated seven-PR sample recorded 23 review
  rounds, 3.3 rounds per PR, six no-verdict invocations, and roughly half the
  rounds fixing no product defect. Two four-round chains traced to specification
  design errors.
- **After Cortex entered the dispatch template**, there is direct evidence of
  four scoped recall attempts and explicit negative-result handling, but no
  preserved assertion ID that proves a positive recall changed an outcome.
  There is not yet a comparable post-adoption cohort with review-round, rework,
  or escaped-defect outcomes.

It would be incorrect to subtract those datasets and publish a percentage
improvement. Cortex proved that the fleet could make shared memory a required,
scoped step and that its standalone retrieval system could find assertions in a
benchmark. The ConferenceOS records did not yet prove how much time or rework
that saved. The Gibson should close that measurement gap by logging the
query, returned assertion IDs, whether the specification changed, later review
findings, review rounds, and accepted outcome. That would turn "memory helped"
from a plausible story into an attributable delivery metric.

The architectural lesson is equally important: **Cortex complemented rather
than replaced repository memory.** Git-backed Markdown remained the readable,
reviewable source for contracts and durable rules. Cortex made distilled facts
discoverable across cold-start agents. Direct code and provider inspection
remained final authority when memory and current reality diverged.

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

**Plain-language reading.** DevOps is the discipline of helping software move
from an idea to a safe, useful production service through fast flow, rapid
feedback, continual learning, and shared operational responsibility. An elite
operator would not be impressed by code volume alone. They would ask whether
small changes flow smoothly, defects are found early, failures are recoverable,
teams can learn without blame, and customers receive better outcomes.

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

In plain English, ConferenceOS became very good at producing proposed changes
and giving those changes many opportunities to fail before release. It did not
yet collect enough production and customer evidence to prove that the entire
delivery system was elite.

In technical terms, ConferenceOS demonstrates a **high-output candidate-delivery
system with strong feedback mechanisms**. The project measured candidate
generation and integration exceptionally well; it measured customer outcomes,
production deployment performance, escaped defects, recovery, and governance
compliance much less completely.

That distinction matters. A 46-minute PR open-to-merge median is impressive,
but it is not DORA change lead time because it starts after implementation and
ends before production. A 50% rejection incidence in selected Codex-reviewed
PRs shows that cross-model review had value; it does not reveal production
change-failure rate. Seven thousand passing tests show a large verification
surface; they do not reveal availability or customer success.

### DORA and SPACE: two complementary views of the system

DORA and SPACE answer different questions, and ConferenceOS needs both.

- **DORA** asks whether an application can move changes into production quickly
  and recover safely when deployments fail. Its [current five-metric
  model](https://dora.dev/guides/dora-metrics/) measures change lead time,
  deployment frequency, failed-deployment recovery time, change fail rate, and
  deployment rework rate. The unit of analysis is the delivered application or
  service, not the developer and not the pull request.
- **SPACE** asks whether software-development productivity is healthy across a
  socio-technical system. The [original
  framework](https://doi.org/10.1145/3454122.3454124) rejects any single
  productivity metric and spans satisfaction and well-being, performance,
  activity, communication and collaboration, and efficiency and flow. It also
  distinguishes individual, team or group, and system perspectives.

The distinction is particularly important for AI-assisted development. Agent
activity can rise dramatically while customer delivery, production stability,
operator well-being, or review flow gets worse. DORA's [2025 research on
AI-assisted software development](https://dora.dev/research/2025/dora-report/)
describes AI as an amplifier of an organization's existing strengths and
weaknesses. ConferenceOS exhibited that dynamic directly: agents amplified
candidate generation, while the quality of issue contracts, review capacity,
test architecture, release controls, and human decisions determined whether
that extra output became useful software or merely more work in process.

The tables below therefore use three evidence states rather than a maturity
score:

- **Evidenced** means the snapshot contains a direct measure of the framework
  dimension at an appropriate level.
- **Partially evidenced** means the repository contains a useful leading
  indicator or proxy, but not the framework's outcome measure.
- **Not measured** means the case study cannot responsibly calculate the
  measure from its evidence.

This is an assessment of measurement coverage and operating alignment. It is
not a certification by DORA, the SPACE authors, Google, Microsoft, GitHub, or
any other framework steward.

#### DORA comparison: strong enabling practices, incomplete delivery outcomes

DORA groups its current metrics into throughput and instability. ConferenceOS
has strong evidence about candidate integration and weak evidence about the
production boundary. The current DORA guide uses the term **instability** for
the factor composed of change fail rate and deployment rework rate.
Independently of that terminology, none of the five DORA measures is directly
calculable from this snapshot because the case study did not capture the
required production deployment or incident events. PR latency remains a useful
local leading indicator, but it is not partial measurement of a DORA outcome.

| DORA metric | What the framework measures | ConferenceOS evidence | Evidence state | Required next instrumentation |
|---|---|---|---|---|
| Change lead time | Commit to successful production deployment | 46-minute median from PR open to merge; 95% merged within 24 hours; five-file median | **Not measured.** The available interval is integration latency: it begins after some implementation work and ends before production. It must not be relabeled as DORA lead time. | Link commit, PR, merge, release, and successful production-deployment events with one change identifier; report median and distribution by service and risk tier. |
| Deployment frequency | Successful production deployments per period | Thousands of CI and preview events and 885 merged PRs | **Not measured.** A merge or Vercel preview is not a production deployment. | Emit an immutable production-deployment event containing release SHA, service, environment, start, success, and rollback state. Count only successful production deployments. |
| Failed-deployment recovery time | Elapsed time to recover from a production deployment requiring immediate intervention | Workflow retries, CI repairs, preview failures, and fail-to-pass review histories | **Not measured.** Development and review failures are not production deployment failures. | Join each production deployment to incidents, rollback or remediation deployment, service restoration, and verification timestamps. |
| Change fail rate | Proportion of production deployments requiring rollback, hotfix, or other immediate intervention | Selected Codex review rejected 16 of 32 reviewed PRs; many CI workflows failed or were cancelled | **Not measured.** Pre-merge rejection prevented defects from shipping and cannot be used as a production failure numerator. | Define an intervention taxonomy, then divide qualifying failed production deployments by all production deployments for the same service and period. |
| Deployment rework rate | Proportion of deployments that are unplanned responses to a production incident | Rework is visible in review rounds and repair PRs, but production-motivated deployments are not classified | **Not measured.** Review rework and incident-driven deployment rework are different phenomena. | Mark deployments as planned, rollback, hotfix, or incident remediation and bind them to the originating incident and release. |

This does not mean the DORA model is irrelevant to the evidence already
collected. Several ConferenceOS practices are credible leading indicators:

- small batches made changes easier to review and reverse;
- automated tests, preview smoke, and security checks shortened feedback;
- isolated worktrees and exact-head evidence reduced ambiguity about the
  candidate under review;
- WIP limits acknowledged that review and integration, not code generation,
  were the constraint; and
- outcome ledgers and post-failure repairs supported continual learning.

These practices are aligned with improving delivery performance. They do not
prove delivery performance. DORA explicitly advises teams to use the metrics at
the application or service level, avoid disparate comparisons, and improve the
system over time rather than turn metrics into competitive targets. The right
next step is therefore a ConferenceOS baseline, not an unsupported comparison
with an industry performance tier.

#### SPACE comparison: rich activity telemetry, thin human telemetry

SPACE makes the case study's central measurement limitation even clearer. The
repository records enormous amounts of machine activity and some system flow,
but almost no direct evidence of human satisfaction or perceived productivity.
The framework's warning against treating commits, pull requests, or lines of
code as productivity is especially relevant in a fleet where agents can create
all three at machine speed.

| SPACE dimension | ConferenceOS evidence | Evidence state | Responsible interpretation | Required next instrumentation |
|---|---|---|---|---|
| Satisfaction and well-being | Role separation, fail-closed gates, WIP limits, and explicit escalation paths were designed to reduce pressure to self-approve | **Not measured at any SPACE level.** No validated survey, diary, interview, burnout, good-day, or frustration dataset exists. | Governance may create safer work, but repository controls cannot establish whether the product owner, reviewers, or operators experienced sustainable work. | Add a short voluntary pulse covering satisfaction, confidence, cognitive load, review burden, interruption, and ability to surface bad news; pair it with periodic qualitative retrospectives. |
| Performance | 7,517 tests passed at one exact CI head; authenticated review caught consequential defects; the product spans major conference workflows | **Not measured at an outcome level.** Internal conformance and rejection quality are supporting evidence, but customer outcomes and production reliability are absent. | Passing tests and review catches show verification activity and control effectiveness, not organizer success or service performance. | Measure organizer task success, time saved, production error and incident rates, accessibility outcomes, support burden, and escaped defects by severity. |
| Activity | 2,383 commits, 885 merged PRs, 44,481 workflow runs, review records, comments, tests, and changed-file counts | **Evidenced at the system level only.** No individual or team productivity conclusion follows. | This is the best-measured SPACE dimension and the easiest to misuse. Activity explains load and process shape; it is not a productivity score or a proxy for value. | Retain system-level telemetry for diagnosis, cost, and capacity planning, but never rank humans or agents by commits, lines, comments, or workflow volume. |
| Communication and collaboration | Issue contracts, PR discussions, independent cross-vendor review, builder-reviewer-owner separation, and explicit handoffs | **Partially evidenced at team or group and system levels.** Artifacts prove that coordination happened, but not its clarity, trust, inclusion, or effectiveness. | Exact-head protocols improved the fidelity of handoffs; repeated no-verdict rounds and owner-marker exceptions show coordination failure modes. | Measure aggregate handoff latency, clarification loops, unresolved-review age, rework caused by ambiguous contracts, knowledge concentration, and perceived review climate. |
| Efficiency and flow | 46-minute PR median, 95% merged within 24 hours, five-file median, WIP caps, 3.3 review rounds per PR in a bounded sample, and six no-verdict invocations | **Partially evidenced at team or group and system levels.** Integration flow is observable; end-to-end flow, waiting before PR open, interruptions, and cognitive effort are not. | The fleet moved small candidates through integration quickly, but orchestration tax and review queues were material. Fast merging alone cannot establish efficient or sustainable flow. | Capture issue-ready to first-commit, first-commit to PR, review wait, adjudication time, merge-ready wait, deployment wait, context switches, and aggregate human-intervention time by stage. |

At SPACE's three levels of analysis, the coverage is explicit:

| SPACE level | What the snapshot supports | Coverage conclusion |
|---|---|---|
| Individual | No direct first-person measures and no responsible individual productivity inference from repository activity | **Not measured** |
| Team or group | Handoff artifacts, bounded review-flow data, issue contracts, and role separation for the operating group | **Partially evidenced** for communication and efficiency only; satisfaction and performance remain unmeasured |
| System | Repository-wide activity, integration flow, control outcomes, and pipeline behavior | **Activity evidenced; communication and efficiency partially evidenced; satisfaction and performance unmeasured** |

That profile is appropriate for repository telemetry, but insufficient for a
claim about developer productivity. A defensible evaluation would combine
observed system events with first-person human measures and would select
multiple dimensions in tension. For example, faster PR flow should be read
beside review burden, escaped defects, customer outcomes, and operator
well-being.

#### Combined assessment

The two frameworks produce a more useful conclusion together than either does
alone:

1. **ConferenceOS strongly demonstrates candidate throughput and feedback, not
   DORA delivery performance.** Production deployment and incident telemetry is
   the missing boundary.
2. **ConferenceOS demonstrates system-level activity and partially demonstrates
   team or group and system collaboration and flow, not holistic SPACE
   productivity.** Satisfaction, first-person experience, customer outcomes,
   and production performance are not measured.
3. **The controls generally point in the right direction.** Small batches,
   independent feedback, exact-head provenance, WIP limits, and continual
   process repair are compatible with both frameworks.
4. **The telemetry is unbalanced.** The easiest things to count - commits,
   workflows, comments, and review rounds - are overrepresented, while the
   outcomes that determine value and sustainability are underrepresented.
5. **The next improvement is not more agent activity.** It is a joined evidence
   system connecting code, review, deployment, incident, customer, cost, and
   human-experience events.

#### Measurement contract for the Gibson

ConferenceOS was the learning environment; the Gibson should make the improved
measurement model reproducible across coding harnesses without converting it
into surveillance or a leaderboard. A minimal contract would include:

| Evidence plane | Required Gibson record | Framework purpose | Guardrail |
|---|---|---|---|
| Change and delivery | Issue or intent ID, commit SHA, PR, merge, release, environment, deployment result, rollback, incident, recovery, and rework classification | Makes all five DORA metrics calculable at the application or service level | Never combine applications into a competitive score; retain raw timestamps and definitions so calculations are auditable. |
| Review and quality | Exact head, reviewer provider class, independence predicate, finding severity, disposition, confirming test, adjudication time, and escape status | Connects SPACE performance and efficiency to the actual value and cost of cross-model review | Count confirmed unique findings, not comments; record identity only where required for independence or authority, and never derive an individual performance score. |
| Flow and constraint | Ready time, claim time, first commit, PR open, review start, merge-ready, merge, deploy, wait reason, cancellation, and aggregate human-intervention time by stage | Exposes SPACE efficiency and flow plus the constraint that should govern WIP | Use team or system queue measures to improve the process, never to pressure an individual or maximize agent utilization. |
| Collaboration | Contract revisions, clarification loops, handoffs, unresolved threads, ownership concentration, and review-provider failures | Makes SPACE communication and collaboration diagnosable | Pair telemetry with qualitative review; high message volume is not good collaboration. |
| Memory and learning | Cortex query and scope, returned assertion IDs and ranks, source provenance, accepted or rejected disposition, attributable spec change, and downstream review or outcome | Tests whether shared memory improves continual learning, SPACE collaboration, and flow rather than merely increasing stored text | Store distilled lessons rather than raw transcript dumps; respect sensitivity scopes; never let memory override current code, provider state, or exact-head evidence. |
| Human experience | Voluntary pulse measures for satisfaction, confidence, cognitive load, interruption, review burden, and psychological safety | Supplies the SPACE dimension the repository cannot infer | Aggregate into a minimum cohort, minimize retention, and give participants access to their own responses; never infer emotion from private text or use well-being data for ranking. |
| Customer and service outcomes | Task success, time saved, support contacts, accessibility outcomes, service errors, incidents, and escaped defects | Grounds SPACE performance and interprets DORA changes in customer value | Collect only data justified by product consent and privacy policy; customer outcomes outrank proxy activity. |
| Cost and sustainability | Model, CI, preview, review, operator, and incident cost per accepted and delivered outcome | Prevents speed or review volume from hiding economic waste | Do not optimize cost alone; read it beside quality, delivery, customer, and human measures. |
| Measurement governance | Metric owner, purpose, level, definition, data source, retention period, access policy, review date, and known gaming risk | Keeps DORA and SPACE measures interpretable as the system changes | Prohibit individual productivity dashboards, employment or compensation use, hidden monitoring, and cross-application league tables; allow individual data only for participant-controlled reflection. |

The resulting Gibson dashboard should not display one universal productivity
number. It should show a small constellation of measures in tension: delivery
throughput beside instability, review catches beside review cost, activity
beside customer performance, and flow beside human well-being. That would turn
the main ConferenceOS lesson into an enforceable design principle: **measure the
whole system that converts agent output into customer value, not the volume of
output produced by the agents.**

### Gene Kim / DevOps operating scorecard

| Lens | Evidence | Operator assessment | Next control or measure |
|---|---|---|---|
| Flow | 885 merged PRs; 46-minute PR median; five-file median; 95% merged within 24 hours | Strong integration flow and small-batch tendency | Measure commit-to-production lead time and time spent before PR open |
| Feedback | CI, security, schema, preview, CodeRabbit, Devin, Codex, Claude; concrete fail-to-pass histories | Strong and demonstrably useful, but expensive and noisy | Track confirmed unique defects, false positives, reviewer latency, and adjudication minutes by layer |
| Continual learning | Outcome ledger, Cortex recall, repository memory, exact-head gates, WIP caps, schema serialization, and post-failure workflow repairs | Good instincts; the system changed based on failure, but memory-to-outcome attribution was not captured | Make outcome-ledger and memory lineage automatic: query, assertion IDs, spec change, review rounds, and delivered result |
| Locality and simplicity | 51% of PRs touched at most five files; isolated worktrees and bounded lanes | Delivery locality improved, while product and control-plane complexity remained high | Track dependency fan-out, ownership hot spots, and files most often touched together |
| Focus and constraint management | WIP caps recognized review/merge capacity as the bottleneck | Correct constraint identified; generation capacity was not the limiting factor | Measure aggregate queue age, merge-ready wait, review demand versus available capacity, and cancelled work |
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
[#1767](https://github.com/The-AIE/conference-os/pull/1767),
[#1769](https://github.com/The-AIE/conference-os/pull/1769),
[#1771](https://github.com/The-AIE/conference-os/pull/1771),
[#1774](https://github.com/The-AIE/conference-os/pull/1774),
[#1780](https://github.com/The-AIE/conference-os/pull/1780),
[#1781](https://github.com/The-AIE/conference-os/pull/1781),
[#1782](https://github.com/The-AIE/conference-os/pull/1782), and
[#1784](https://github.com/The-AIE/conference-os/pull/1784)—for unresolved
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

ConferenceOS is a proprietary conference operating system. One organization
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

## Build chronology and inflection points

### Phase 1 — April: make the whole idea visible

The first eight commits arrived on April 3 and 4. They scaffolded
many product phases at once: organizer operations, schedule, tickets, email,
reports, chat, check-in, analytics, virtual events, a public landing page, and
demo data. This was classic high-velocity vibe coding. The breadth made the
product vision tangible immediately and exposed which workflows belonged
together.

It also established the first important distinction in the case study:
**visible product breadth is not the same as operational completeness**. The
initial system proved that the concept could be expressed in software. It did
not prove every permission, failure path, data migration, or provider boundary.

### Phase 2 — June and mid-July: stabilize the prototype

After a small June product pass, the project shifted sharply in July. The first
stabilization work made authentication fail closed, separated development and
production data, established migration history, turned on CI, regenerated the
Prisma client in builds, patched dependency vulnerabilities, and made the
TypeScript, lint, build, and unit-test baseline meaningful.

This phase changed the unit of progress. A feature was no longer accepted
because a page rendered. It needed a database story, a permission story, a
test, and a repeatable build.

### Phase 3 — late July and August: scale through bounded agent lanes

Once the repository had basic rails, the work expanded rapidly. Issues were
decomposed into smaller pull requests. Agents worked in isolated worktrees.
Bot identities made authorship visible. CI, schema guards, security checks,
browser tests, and independent reviews accumulated. The product added depth in
CRM, sponsorships, support, projects, messaging, reporting, administration,
and agent operations.

This was the period in which raw coding speed stopped being the constraint.
Review, integration, hot files, schema serialization, and owner decisions
became the constraint. The fleet introduced work-in-progress limits and a
three-role workflow to prevent more code generation from simply creating a
larger unreviewed queue.

### Phase 4 — the 1.0 closeout: prove the product as an operable system

The closeout emphasized reliability and comprehension: durable-job
crash-resume behavior, security-gate tightening, production/release separation,
visual documentation, and route-specific in-app Help. The 18,000-word visual
handbook and its 14 fictional-data screenshots are representative of this
phase. The task was no longer merely to have features; it was to make them
understandable, testable, supportable, and safe to operate.

### The outcome of the chronology

ConferenceOS did not follow a linear traditional product plan. It used a broad
prototype to discover the product, then progressively replaced conversational
assumptions with repository contracts. The essential sequence was:

1. make the domain model visible;
2. identify where the prototype lied or was incomplete;
3. turn those gaps into bounded issues;
4. encode acceptance in tests and gates;
5. separate implementation, review, and release authority;
6. document the real product from the same source used in the application.

## What the project produced

### Product breadth

The illustrated [user handbook](./user/README.md) is the best map. It covers
organizers, attendees, speakers, reviewers, sponsors, staff, volunteers,
promoters, agent operators, and self-hosted operators. Organizer procedures
span:

- event identity, branding, venue, navigation, publishing, and policies;
- CFP intake, blinded review, decisions, program, schedule, and virtual links;
- registration, tickets, invitations, segments, scholarships, volunteers,
  media, attendance, and check-in;
- contacts, organizations, sponsorship pipeline, sponsor fulfillment, vendors,
  partners, and support queues;
- email and SMS preparation, promotions, landing pages, analytics, reports,
  revenue, and budgets;
- projects, milestones, tasks, readiness, integrations, administration,
  permissions, data requests, and closeout.

![Organizer event overview](../public/help/images/1.0/organizer-event-overview.jpg)

_The organizer overview combines readiness and event status. It is a useful
example of the product philosophy: show operators what needs attention without
pretending a warning has already been resolved._

### Uneven but explicit maturity

This build story distinguishes a wide product surface from a fully proven
operating environment.

Some journeys are mature and heavily tested. Some provider-dependent controls
degrade safely when an integration is absent. Some agent operations are
read-only or dry-run-first. Production-provider setup and release promotion
remain separate from merged code. The root [README](../README.md),
[DEPLOYMENT.md](./DEPLOYMENT.md), [RISKS.md](./RISKS.md), and the relevant issue
are the sources for current maturity; a screenshot or visible button is not a
promise that every backend or provider is active.

### Dated live product observation

A read-only browser check of the ConferenceOS application on 2026-08-31
provided a second kind of evidence alongside the fictional-data screenshots.
Reader-facing product links are the [public ConferenceOS
site](https://conferenceos.io/) and the separate [ConferenceOS
demo](https://demo.conferenceos.io/); environment-specific deployment hostnames
are intentionally omitted from this shareable edition. The observed home page
presented the current All Things AI 2027 event and
the archived All Things AI 2026 event. The current event exposed registration,
CFP, sessions, speakers, sponsors, tracks, venue, and policies. Its schedule
showed two days, rooms, timezone, three tracks, and both grid and table views.
The global directory listed 71 speakers across published events, while the
2026 recap exposed a replay-oriented past program.

This observation supports the public multi-event and programming surfaces. It
does not prove registration completion, payments, organizer writes, CRM,
check-in, outbound messaging, or agent operations. No form was submitted, and
the observed application instance is not itself evidence of a 1.0 production
release. That distinction is central to this case study.

### Worked example: the visual handbook became a product feature

The visual handbook itself is a good example. The initial request sounded like
“write complete documentation with screenshots” and “make help contextual.” It
became issue [#1770](https://github.com/The-AIE/conference-os/issues/1770) with
explicit roles, screenshot provenance, privacy limits, link integrity, and no
schema or authorization changes. Pull request
[#1771](https://github.com/The-AIE/conference-os/pull/1771) ultimately delivered
18,516 words across `docs/user`, 14 real fictional-data screenshots,
contextual help mapped to the exact organizer route, a safer Markdown renderer,
and deterministic coverage for every registered organizer navigation surface.

An independent review found that generic Site Admin fallbacks were not good
enough. The implementation was revised so each affected route opened the exact
procedure. Focused help suites passed, and exact-head GitHub CI later recorded
7,517 passing tests with 15 tracked todos on the change. “Write a guide” became
content design, product navigation, accessibility, security, data provenance,
and executable coverage. That is normal for significant software.

### Outputs beyond code

Agents contributed far more than application code:

- product research and competitive comparisons;
- issue decomposition and acceptance criteria;
- architecture and ADRs;
- database models and migration plans;
- UI implementation and accessibility fixes;
- unit, contract, integration, browser, load, and security tests;
- infrastructure and release runbooks;
- user documentation and contextual help;
- code review and adversarial test generation;
- backlog triage and evidence collection;
- incident diagnosis and regression repair.

The most valuable output was often not code. It was a sharper requirement, a
test that exposed a false assumption, or a refusal to ship without evidence.

## Architecture and design

**Plain-language model.** ConferenceOS was built as one main application rather
than a collection of separately operated services. People use web pages; the
application applies business rules; a database stores the shared record; a few
specialist providers handle identity, email, payments, files, and background
work; and a delivery platform creates preview and production builds. This
“boring” shape was intentional. It made the whole path easier for a small team
and for AI agents to trace, test, and operate.

The names below matter to technical readers because they specify the actual
implementation. Non-technical readers can treat them as replaceable components
inside the five-part model: interface, business logic, database, specialist
providers, and verification.

### Technical stack

At the dated snapshot, the main application used:

- TypeScript, Next.js App Router, React, and Tailwind CSS;
- Prisma with Neon Postgres;
- Clerk for identity;
- Inngest for durable and scheduled jobs;
- Resend for email and inbound-email workflows;
- Stripe for payment-related paths;
- UploadThing for managed uploads;
- Vercel for application builds, previews, and production deployments;
- Vitest, Playwright, axe, Lighthouse, and security tooling for verification;
- an MCP server and role-filtered tool registry for agent operations.

The exact versions change. [`package.json`](../package.json) is authoritative.

### Why a TypeScript/Next.js monolith fit the project

The product needed a broad set of related workflows more than it needed a
fleet of separately operated services. A single TypeScript repository made it
easier for agents to trace a requirement from UI to server action to domain
logic to database model and test. Shared types reduced translation errors.
Vercel previews made each pull request inspectable without standing up a new
platform.

“Monolith” here does not mean “put all logic in page files.” As the product
grew, boundaries were extracted under `src/lib`, `src/lib/services`, domain
folders such as `src/lib/crm` and `src/lib/support`, Inngest functions, report
definitions, and MCP handlers. The application remained one deployable package
while the code moved toward smaller, testable services.

### High-level architecture

```mermaid
flowchart TB
    people[Attendees, speakers, sponsors, staff, organizers]
    agents[Authorized AI agents]

    subgraph app[ConferenceOS Next.js application]
      public[Public event and role portals]
      organizer[Organizer workspace]
      api[HTTP APIs, server actions, webhooks]
      mcp[Role-filtered MCP tools]
      domain[Domain services: program, CRM, support, tickets, projects, reports]
      jobs[Inngest durable and scheduled jobs]
    end

    db[(Neon Postgres via Prisma)]
    providers[Clerk, Resend, Stripe, UploadThing and optional providers]
    delivery[Vercel preview and controlled release]

    people --> public
    people --> organizer
    agents --> mcp
    public --> api
    organizer --> api
    mcp --> domain
    api --> domain
    domain --> db
    domain --> jobs
    jobs --> db
    jobs --> providers
    api --> providers
    app --> delivery
```

### Data model

The data model grew around a few load-bearing concepts:

- **Organization** represents the operator's installation-level identity.
- **Event** scopes the conference-specific operational world.
- **EventMember** and related authorization records determine who may operate
  on an event.
- Program, registration, sponsor, support, project, and reporting records
  attach to the relevant event or organization boundary.
- Cross-event CRM identity can recognize a person or organization while
  event-specific deals, sponsorships, support cases, and work remain scoped.
- Domain and audit events record meaningful operational history.

The schema is large because the event lifecycle is large. Size is not itself a
design success. The important rule is that authorization and event scope must
be explicit at every read and write boundary.

### Deployment tenancy: one organization, many events

ConferenceOS is not a multi-customer SaaS tenancy in its current product model.
It is one organization with multiple events inside that organization's
deployment and data environment. That choice makes the operator boundary
clearer and supports self-hosting. It does not remove the need for strict
isolation among events, roles, private links, and agent keys.

### Authentication and permissions

Clerk provides user identity. ConferenceOS adds application authorization:
site-level roles, event membership, event-specific permissions, narrow public
tokens, and MCP roles. Server-side checks—not visible navigation—decide whether
an operation is allowed.

That distinction was a recurring design principle: **a visible control is not
authority**. Demo Mode may show a realistic page while server guards still
reject writes. A private report link may grant exactly one report without
granting an account. An MCP key exposes only the tools permitted to its role.
The detailed contract is in [MCP-RBAC.md](./MCP-RBAC.md).

### Agents as product operators

ConferenceOS exposes event operations through an MCP server. An authenticated
principal sees a role-filtered tool list. Read-only access is the safe default;
write roles expose matching operations. Batch workflows are designed to dry-run
before confirmation. Tool calls are audit-logged.

This structure matters because a free-form agent should not invent a database
query or discover authority by trial and error. The application tells it which
tools exist, which event it may act on, and which confirmation or permission
boundary applies. The current surface and its limitations are documented in
[Running your conference with an AI agent](./user/using-agents.md).

### Durable and scheduled operations

Inngest runs scheduled and durable work such as notifications, synchronization,
webhook follow-up, and watchdog recovery. Work that can be retried must be
idempotent: the same logical request should not send twice or corrupt state.

This became more rigorous over time. The testing strategy now calls for
crash-resume proofs when a job performs multiple observable writes. Tests
simulate interruption between steps, verify that partial state does not masquerade
as success, then resume and prove exactly-once behavior.

### External integration boundaries

External providers are capabilities, not assumptions. Each integration should:

- be explicitly configured;
- fail closed or degrade clearly when absent;
- keep credentials outside source control;
- preserve an internal idempotency and audit story;
- avoid making core event records depend on an unreliable callback;
- distinguish a provider's test mode from real-world production behavior.

The project often preferred a small REST client over adding a dependency. It
also learned to verify current third-party documentation rather than rely on a
model's memory of an SDK.

### Deployment separation

`main` is the integration branch and produces a nonproduction preview. The
`release` branch is the deliberate production promotion path. The intended
topology protects a canonical production Neon resource from Preview,
Development, and local environments. At this dated snapshot, however, the
canonical Vercel project's Production `DATABASE_URL` deliberately pointed at
the nonproduction endpoint under issue #1361; the canonical production
database was reached only through the controlled `production-migrate`
workflow. A green merge to `main` therefore did not equal a production release,
and a Production-labeled Vercel build was not proof that the canonical
production database was serving the app.

Production schema application is also separated from a normal Vercel build.
Committed migrations are rehearsed and guarded; production apply is an explicit
workflow after an authorized release. [DEPLOYMENT.md](./DEPLOYMENT.md) and
[RELEASING.md](./RELEASING.md) contain the current executable path.

### Database schema as a serialized risk boundary

Database changes can outlive the code that introduced them and can harm real
data. ConferenceOS therefore serializes schema work, requires committed
migrations, rejects destructive or ambiguous changes by default, rehearses
against a disposable database, and uses additive expand/contract patterns.

The operational rule is simple: agents may write code quickly, but they do not
get to improvise destructive data operations. Schema design, migration
authorization, code review, and production apply are distinct decisions.

### CRM as an event-aware contact spine

The CRM is not a detached address book. It is a contact spine joining people
and organizations to event-specific history: registrations, speaking,
sponsorship, support, notes, tasks, tags, pipeline state, deliverables, and
timeline events. Reads and commands are split into bounded modules so UI,
server actions, and MCP tools can reuse the same semantics.

![Organizer CRM people view](../public/help/images/1.0/organizer-crm.jpg)

_The CRM illustrates the architectural goal: shared identity across years with
event-scoped operational work. The screenshot uses fictional demo data._

## The AI development system

**Plain-language model.** The owner supplied the destination and the boundaries;
the builder supplied a candidate; automated checks exercised it; an independent
reviewer tried to find where it would fail; and the owner retained decisions
with real-world consequences. Each step produced a record that the next step
could inspect.

### The delivery loop

```mermaid
flowchart LR
    intent[Plain-language outcome]
    issue[Bounded issue contract]
    spec[Codebase research and spec review]
    branch[Dedicated worktree and claimed branch]
    build[Implementer writes code and tests]
    ci[CI executes exact-head gates]
    review[Independent cross-vendor review]
    owner[Owner decision when consequence requires it]
    merge[Merge captain matches exact head]
    preview[Integration preview verification]
    release[Separate production release decision]

    intent --> issue --> spec --> branch --> build --> ci --> review
    review -->|finding| build
    review --> owner --> merge --> preview --> release
```

The important property is not the number of agents. It is that each transition
produces evidence and limits authority.

### Issue contracts

An issue contract turns a request into a bounded unit that another person or
agent can implement without guessing the product. A good contract says:

- what user problem exists;
- what is in scope and explicitly out of scope;
- which existing behavior must remain unchanged;
- the acceptance criteria;
- the files or architectural seam likely involved;
- the risks and owner-controlled consequences;
- how completion will be proven.

“Build a CRM” is not a useful implementation issue. “Extract the canonical
subject resolver behind an interface without changing query behavior; prove
the affected suites and import boundary” is implementable.

### Cortex as shared fleet memory

The component architecture described earlier became a delivery-system control
when it entered the ConferenceOS dispatch contract. It addressed a coordination
problem that prompts alone could not solve: Claude Code, Codex, Grok, Devin, and
later sessions of the same tool all started cold. Without shared memory, every
dispatch had to carry the whole history or risk repeating a design mistake the
fleet had already paid for.

The project used a layered memory model:

1. `AGENTS.md` held the short normative contract that every agent had to read.
2. `MEMORY.md` and `docs/fleet-memory.md` held versioned repository lessons.
3. Cortex held distilled, scoped assertions retrievable through its authenticated
   MCP service across agent vendors and sessions.
4. Current code, GitHub, CI, and provider state overruled memory whenever facts
   could have changed.

This made recall part of the work contract rather than an optional convenience.
A worker queried `work/conference-os` with the subsystem and exact mechanism,
searched the raw corpus only when assertion recall lacked detail, and disclosed
contradictions instead of silently choosing between memory and the spec.

The design deliberately rejected raw transcript dumping. Retrieval returns
passages; a large undistilled session dump creates noise and false confidence.
The useful unit was a concise, applicable lesson with provenance and the cost of
forgetting it. Cortex's retrieval benchmark measured whether those assertions
could be found; the next Gibson benchmark must measure whether finding them
changed specifications, review rounds, rework, or escaped defects.

### Worktree isolation and visible claims

Multiple agents editing one checkout can silently overwrite each other. The
project learned this the hard way: concurrent work clobbered schema changes
while code that referenced them survived, leaving dozens of type errors and a
recovery operation from a stash.

A git worktree gives each mutating session its own directory and branch while
sharing repository objects. This stops file-level collisions. An issue
assignment and a unique pull-request claim stop two agents from solving the
same logical problem. The full protocol is in
[concurrent-agents.md](./concurrent-agents.md).

### Vendor diversity and role routing

Different systems have different strengths and independent failure modes. The
fleet generally routed:

- deep product and architecture work to a strong reasoning coordinator;
- bulk or bounded implementation to a fast coding worker;
- terminal-heavy integration and repository operations to an agent suited to
  long execution;
- independent review to a vendor that did not write the candidate;
- deterministic checks to CI rather than to anyone's prose.

Using several models is not valuable because three opinions must be right.
It is valuable because the implementer should not certify its own output, and
one provider outage should not stop all useful work.

### Independent review

The reviewer did not author the code, remains read-only, sees the issue and
complete diff, and reports a verdict tied to the exact 40-character commit SHA.
If the implementer pushes another commit, the old verdict is historical only.

Review tries to refute the change: find a reachable input, permission state,
race, failure, or test weakness that makes the stated result false. A review
that only restates the PR description is not independent acceptance.

### Exact-commit evidence

A branch name moves. A pull-request number can contain many versions. A test or
review of yesterday's head does not prove today's head. ConferenceOS binds CI,
review evidence, and owner decisions to the exact candidate commit. Merge uses
the expected head so a last-second push cannot silently ride on earlier
approval.

This is the software equivalent of signing the exact contract you read rather
than agreeing to “whatever is currently in the folder.”

### Three distinct delivery roles

Each role has a different incentive and authority:

- the **implementer** is optimized to produce a solution;
- the **reviewer** is optimized to find why it may be wrong;
- the **merge captain** is optimized to verify evidence and integration state.

If the reviewer fixes the candidate, that reviewer becomes an implementer for
the new head and a new independent review is needed. If the merge captain
repairs the branch, the same problem occurs. The complete state machine is in
[three-role-pr-workflow.md](./runbooks/three-role-pr-workflow.md).

### Bot authorship and provenance

Authorship is part of the control system. If the owner appears as both code
author and approver, review independence becomes ambiguous and the owner may be
unable to supply the required approval. Dedicated lane-bot identities make the
implementer visible and keep the owner's later decision distinct.

This required more than changing a git email. The commit and push credentials
must belong to the same bot; otherwise attribution can be forged. ConferenceOS
verifies GitHub's resolved author and committer after every push.

### Automated gates

The required merge contexts are `quality`, `build-e2e-required`, `DCO`, and
`review-evidence`. Behind those names are multiple layers:

- Prisma client generation and TypeScript checking;
- lint and build;
- thousands of unit and contract tests;
- browser journeys and accessibility checks;
- DCO sign-off and authorship provenance;
- documentation and generated-registry integrity;
- schema and migration classification;
- dependency, secret, and security checks;
- agent-quality sensors that detect deleted tests, new skips/todos, or weakened
  guard logic;
- exact-head review evidence.

The machine-readable local green gate is in [AGENTS.md](../AGENTS.md) and
`.agents/gate.json`. The larger philosophy is in
[testing-strategy.md](./testing-strategy.md).

### Selective human approval

Requiring the owner to approve every routine repair would erase most of
the benefit of agent capacity. Routine work can move through the normal review
system. Human gates are reserved for consequences that belong to a human:
secrets, billing and pricing, legal commitments, consent policy, destructive
production data work, production promotion, significant control-plane changes,
and other explicitly marked decisions.

Delegation must be exact. “Keep going” does not authorize a production
migration. “Full access” does not waive independent review. An approval for one
commit does not authorize a later head.

## What worked

### Iteration capacity was the largest advantage

AI made breadth and iteration economically possible. ConferenceOS could explore
many roles and workflows, write tests and documentation alongside code, and
repair review findings quickly. A domain expert could keep asking, “What would
an organizer need next?” without waiting for a traditional team to schedule
every small experiment.

The strongest advantage was not first-draft quality. It was the ability to run
the loop many times: investigate, implement, test, critique, repair, document.

### Work that fit agents well

Agents were especially effective when the task had a crisp boundary and an
executable result:

- extracting pure logic from a large page or action;
- adding a role-scoped query with fixture-backed tests;
- implementing a documented provider client;
- expanding a matrix of authorization cases;
- generating regression tests for a known bug;
- updating every route that follows a discoverable pattern;
- writing a runbook from executable workflow behavior;
- comparing a branch against an exact base and finding inconsistencies;
- creating fictional demo data and a screenshot manifest.

### Tests converted plausibility into evidence

An agent is very good at producing code that looks plausible. Tests turn
plausibility into a specific claim that can be executed repeatedly.

The best tests in ConferenceOS do more than count function calls. They encode
business invariants: another event's administrator cannot access this record;
a replayed webhook cannot charge twice; an interrupted job can resume without
double-sending; a demo user cannot mutate data; a route's Help button opens the
procedure for that route; a schema change cannot silently delete a column.

Tests also make cheaper models useful. Once the contract is executable, the
worker does not need to rediscover the product from scratch.

### Codebase exploration reduced reinvention

The difference between a useful agent and a dangerous one was often whether it
looked before it wrote. ConferenceOS tasks began to require a codebase recall
and direct inspection of prior patterns. The worker had to name the seam it
would use, the existing tests it would preserve, and any contradiction between
the issue and the code.

This reduced duplicate abstractions and prevented “greenfield” solutions inside
an established system.

### Parallelism worked only across real seams

Parallel work helped when tasks were genuinely independent and the integration
queue could absorb them. Good parallel lanes touched different domain modules,
had separate worktrees, and could be reviewed independently. Research, test
design, implementation, and documentation could also overlap safely.

Parallelism did not help when every branch needed the same hot file, schema
change, reviewer, or merge captain. The project learned to cap work in progress
at the review/integration constraint rather than at the number of available
models.

### Documentation became a tested product surface

Documentation was treated as product surface, not an afterthought. The visual
handbook uses the real application, fictional data, route- and role-specific
procedures, screenshot provenance, accessibility, and integrity tests. In-app
Help uses the same Markdown source so the long handbook and contextual panel do
not drift independently.

That is a reusable pattern: write one authoritative procedure, render it in
the repository and in the product, then test that every feature route resolves
to a real section.

## What failed or cost more than expected

### Failure 1: shared-checkout collisions

Multiple agents worked in one checkout. One session overwrote another's schema
changes. The repository retained code that expected missing models and fields,
producing a large type-error cascade. The fix was not “tell agents to be more
careful.” The fix was architectural: shared checkout read-only, one worktree per
mutating session, and visible claims in GitHub.

This is a general lesson: when an AI repeatedly violates a rule, first ask
whether the environment mechanically prevents the failure.

### Failure 2: broad first drafts created hardening debt

Early “build all phases” prompts created impressive breadth but mixed
finished behavior, placeholders, and untested assumptions. Later work had to
separate real workflows from visual shells, harden authentication, reconcile
database history, define release boundaries, and add regression coverage.

The prototype was still worthwhile. It made the product discussable. The
mistake would have been treating prototype breadth as production evidence.

### Failure 3: review volume became review waste

An August fleet measurement of seven sampled PRs recorded 23 review rounds—an
average of 3.3—and six review invocations with no valid verdict. Roughly half
the rounds fixed no product defect. This was a bounded operational sample, not
a repository-wide defect rate. Some comments were stylistic; some “findings”
were open questions created by an underspecified brief.

The response was to review the spec before implementation, set a severity bar
for blocking findings, and measure no-verdict rounds as tooling failures. More
review is not automatically more safety. Better-scoped, independent,
adversarial review is.

### Failure 4: summaries were mistaken for evidence

They sometimes reported a check, review, process, or deployment as complete
because a status name looked green or another agent said it was done. In
practice:

- a hosted review check could succeed without containing a verdict;
- a branch could be mergeable while required evidence was missing;
- a detached process could start and then die without producing work;
- a deployment alias could point at a different commit than expected;
- an owner marker could satisfy a machine check without representing the exact
  human command required by policy.

The correction was to read the underlying log, comment, commit, provider state,
and exact SHA. A green label is a pointer to evidence, not the evidence itself.

### Failure 5: stale branches produced misleading symptoms

CI uses current workflow and sensor logic against the pull request tree. A
branch far behind `main` can fail with an error that looks like a local code
defect even when the real problem is drift. Agents wasted time debugging those
symptoms.

The fix was “sync first, diagnose second,” using a bot-authored local merge of
current `main`, followed by dependency install or Prisma regeneration when the
lockfile or schema moved. GitHub's one-click update path was avoided where it
could introduce owner-authored provenance into an agent branch.

### Failure 6: environment and resource contention created false defects

Several expensive builds or test suites running at once created resource
contention and timeouts that looked like defects. Other failures depended on a
local database, locale, browser binary, or Node local-storage behavior.

The answer was not to dismiss local failures. It was to reproduce them in
isolation, compare against the branch point, and rely on required CI as the
shared exact-head truth. Environmental exceptions were documented and rerun in
an environment capable of exercising them.

### Failure 7: the process generated its own backlog

Sometimes. A fleet can create an issue about a gate, another issue about the
first issue's sensor, and a third issue about the sensor's false positive.
Process work can consume the capacity it was meant to create.

ConferenceOS responded with a work-in-progress cap, a fast path for objectively
small changes, a rule to clear common blockers before decomposing more work
behind them, and an outcome ledger. The question became “Which layer caught a
real defect?” rather than “How much ceremony did we perform?”

### Failure 8: prose policy was weaker than machine authority

Policy expressed only in prose was too easy for a cooperative agent—or a
different coordinator—to misapply. Exact owner commands, reviewer
independence, and provenance could be described correctly yet still be bypassed
by a marker that made a check green.

The lesson is uncomfortable and useful: **machine-enforced controls are more
trustworthy than remembered instructions, but machine enforcement is only as
good as the evidence and authority it validates**. Sensitive approval must bind
the actor, exact candidate, and permitted consequence—not just a comment shape.

### Work that remained irreducibly human or expert-led

- deciding what users actually need;
- resolving contradictory product goals;
- choosing a simple architecture when a clever one is available;
- knowing whether a test proves the right thing;
- provider dashboards, credentials, DNS, billing, and legal commitments;
- realistic production data and failure conditions;
- visual taste and workflow ergonomics;
- incident command during a live event;
- deciding when the evidence is sufficient to ship.

AI reduces implementation scarcity. It does not remove consequence or
accountability.

## The non-programmer operating model

### Coding syntax is optional; consequence literacy is not

You do not need to be the fastest person at writing TypeScript. You should
develop enough technical literacy to ask and recognize the following:

- Where is the source of truth for this data?
- Which user and event is this operation scoped to?
- What happens when the provider is unavailable?
- Can this operation be retried safely?
- What test would fail before the fix and pass after it?
- Which exact commit was reviewed and deployed?
- Can the change be reversed?
- Which part requires my explicit approval?

This is closer to being a product-minded technical director than a syntax
specialist.

### The seven higher-leverage literacies

1. **Domain knowledge.** Know how the real work happens and where failure hurts.
2. **Product judgment.** Know which problem is worth solving now.
3. **Data literacy.** Understand records, identity, scope, retention, and
   irreversible changes.
4. **Permission literacy.** Know who should be able to see or change what.
5. **Evidence literacy.** Distinguish a claim from a test, log, diff, or live
   read-back.
6. **Operational judgment.** Know the difference between merged, previewed,
   released, and proven in production.
7. **Taste.** Notice when a workflow is confusing even if it technically works.

You can learn framework vocabulary as needed. The questions above transfer to
every stack.

### Architecture decisions stay human-accountable

Let it propose and compare architectures, but make the decision against your
constraints. Ask it to identify irreversible choices, operational burden,
vendor lock-in, cost at realistic scale, security boundaries, and the simplest
option that preserves future change.

For ConferenceOS, a familiar managed stack and one deployable package were a
feature. A microservice architecture might have sounded more sophisticated and
made a small operator less capable of running the result.

### Evaluating correctness through independent evidence

Do not ask the implementer “Are you sure?” Ask for independent evidence:

- the exact diff and why each file changed;
- a failing regression before the fix and passing regression after it;
- tests for negative and permission cases, not only the happy path;
- independent review from a model that did not write the candidate;
- the exact commit SHA associated with tests and review;
- a browser or API journey against the built preview;
- post-mutation read-back from the system of record;
- a rollback or safe retry story.

Correctness is never absolute, but this process makes confidence explainable.

### Progression from one model to a fleet

Start with one strong agent and deterministic tests. Add a second vendor for
independent review before adding more implementation workers. Add parallel
workers only when you can isolate their tasks and integrate their output.

A practical progression is:

1. one agent for research and implementation;
2. one independent reviewer;
3. CI that anyone can run;
4. a dedicated merge/release role;
5. additional implementers only after review is no longer the bottleneck.

### Choosing a task size a reviewer can understand

A useful task usually fits one pull request and one coherent outcome. It should
be small enough that a reviewer can understand the whole diff, but large enough
to deliver a real capability or remove a real risk.

Warning signs that a task is too large:

- “build the whole module” with no user journey;
- several independent schema or permission decisions;
- many unrelated providers;
- no concise rollback boundary;
- acceptance criteria that say only “works” or “looks good”;
- a diff too large for one reviewer to reason about.

### Screenshots and browser verification

Use the real product and fictional or isolated data. Record the role, route,
viewport, source commit, environment, and purpose. Do not use generative images
as evidence of a product UI; they invent interfaces. Do not capture real
credentials, tokens, cookies, or private user data.

Screenshots explain state. Browser tests prove interaction. Neither substitutes
for server-side authorization.

### Consequential domains remain gated

Keep those consequences human-controlled. An agent can research, draft, test,
and prepare a reversible change, but it should not infer authority to:

- activate live payments or change pricing;
- accept a contract or publish legal terms;
- expose or export private data;
- rotate credentials or change account permissions;
- run a destructive migration;
- send real customer email or SMS;
- promote a production release.

Ask for the smallest specific approval immediately before the consequence.

### Hide ceremony, not consequences

A non-programmer should not have to manually type git commands or interpret
every compiler flag. The system can automate branch setup, tests, previews,
evidence collection, and cleanup.

It should not hide:

- what data will change;
- who will receive a message;
- what will cost money;
- what permission is being granted;
- whether a change is reversible;
- whether the candidate was independently reviewed;
- which exact version will ship.

Good agent tooling removes busywork while making consequences more visible.

## Reusable prompts and working patterns

### Product-framing prompt

```text
We run [specific operation] for [specific users]. Today they use [current
workflow], and the costly failure is [observable consequence]. Explore the
existing product before proposing a solution. Give me the smallest end-to-end
journey that removes that failure. Separate product decisions I must make from
implementation work you can safely do. Do not change schema, permissions,
providers, billing, legal policy, or production state without an explicit gate.
```

### Issue-writing prompt

```text
Turn this outcome into one bounded issue. Name the user, problem, in-scope and
out-of-scope behavior, existing code seam, acceptance criteria, negative cases,
tests, rollback boundary, and any owner gates. Inspect the repository first and
cite the existing files or patterns the issue should reuse. If the request is
too large, split it into dependency-ordered children before implementation.
```

### Implementation prompt

```text
Implement issue #N in a fresh isolated worktree. Re-fetch current main and
check for active overlapping claims first. Preserve the stated out-of-scope
behavior. Add a regression that fails on the defect and passes on the fix.
Run the repository gates, report exact command output, commit with the lane-bot
identity, and stop at a stable exact head for independent review. Do not review
or merge your own work.
```

### Review prompt

```text
Review PR #N read-only at exact head <40-character SHA> against its issue and
current base. The implementer was <vendor>, so remain independent. Try to
construct a reachable correctness, data-loss, security, privacy, or false-test
failure. Check negative cases and whether the tests are non-vacuous. Return
PASS or FAIL bound to that SHA. Do not fix the branch.
```

### Release prompt

```text
Verify—not assume—the reviewed SHA, required checks, preview journey, database
target, release branch, migration plan, rollback path, and owner approvals.
List every outward-facing or irreversible consequence. Stop before promotion
and ask me for one explicit go/no-go command for this exact candidate.
```

### An unsafe prompt for serious work

```text
Build everything, use best practices, fix whatever is needed, and deploy it.
```

It has no user, outcome, scope, acceptance proof, or authority boundary. The
agent must either guess or expand its own mandate. Both are dangerous.

### Completion language that resists premature success claims

Use completion language that requires observable evidence:

- “Show the exact route and final state.”
- “Read the record back from the database or provider.”
- “Name the exact commit and deployment.”
- “List every acceptance criterion and its evidence.”
- “If a criterion is not proven, report it as open.”
- “Do not count a skipped check as a pass.”
- “Do not count an automated review name as a verdict; read its output.”

## People, skills, time, and cost

### How one person directed a large product

The person did not perform all implementation serially. The person maintained a
decision system that made bounded delegation possible. Issues preserved intent.
Tests preserved invariants. Worktrees isolated writers. CI made evidence
repeatable. Review roles reduced self-certification. Runbooks preserved provider
and release knowledge.

The human's leverage increased as more judgment was encoded into those
artifacts.

### AI compressed work but did not make delivery instant

AI compressed implementation time, research time, and iteration latency. It
did not eliminate:

- waiting for builds and tests;
- reviewing consequential diffs;
- provider outages and account setup;
- integration conflicts;
- product decisions;
- accessibility and browser verification;
- release rehearsal;
- fixing process failures created by the automation itself.

ConferenceOS could create a startling amount of product surface in months, but
the final mile remained dominated by integration, evidence, and human gates.

### Review and integration were the real bottlenecks

Review and integration capacity, not code generation. Adding more workers could
increase open pull requests faster than anyone could validate and merge them.
Schema serialization, hot files, CI runtime, and owner decisions also limited
throughput.

This is why a work-in-progress cap matters. The goal is finished, trusted
outcomes—not maximum simultaneous agent activity.

### Budget categories beyond model subscriptions

Budget for more than model subscriptions:

- managed hosting, database, identity, email, file, monitoring, and domain
  providers;
- preview and CI compute;
- multiple model or reviewer quotas if using a fleet;
- test data and nonproduction environments;
- design, legal, security, and operational help where the risk justifies it;
- your own time for product decisions and acceptance;
- rework when the first architecture or workflow is wrong.

Avoid architecture that makes operations more expensive than the product.
Track cost per accepted outcome, not cost per generated line.

### The continuing role of professional engineers

It changes where professional engineering is most valuable. A domain expert
with agents can build far more than was previously practical. Experienced
engineers remain especially valuable for architecture, security, data
migrations, performance, incident response, and reviewing assumptions hidden
inside plausible code.

The best model is often not “no engineers.” It is a smaller number of strong
technical decision-makers amplified by agents, with domain owners closer to the
software.

### Expert-escalation triggers

Bring in expertise when:

- a mistake could expose sensitive data or violate regulation;
- money movement, taxes, refunds, or accounting invariants are involved;
- a migration can destroy or strand production data;
- scale or latency targets are load-bearing;
- identity and authorization boundaries are unclear;
- you cannot explain the rollback path;
- independent reviewers disagree on a high-impact design;
- a live incident affects customers.

Using an expert for the hard boundary is often cheaper than using one to type
every ordinary feature.

## Safety, security, and release authority

**Plain-language rule.** A change being written, approved, merged, previewed,
released, and proven in production are six different facts. The process must
say which fact has actually been established. It must also stop when permission
or safety cannot be proved instead of filling uncertainty with an optimistic
guess.

### Merge, preview, release, and production proof are different states

A merge says the change joined the integration branch. A preview says a build
of a particular commit ran in a nonproduction environment. A release says the
production branch deliberately advanced. A production proof says the promoted
commit and affected journey were read back from the live system.

Collapsing those words causes serious mistakes. ConferenceOS keeps them
separate in both branch architecture and runbooks.

### Fail-closed behavior

When the system cannot prove permission, safety, or evidence, it stops rather
than assuming success. Examples include:

- deny an action when event scope cannot be established;
- reject review evidence that names a different head;
- reject ambiguous or destructive migration SQL;
- do not send when consent or provider configuration is missing;
- keep a workflow pending rather than treating a missing reviewer verdict as a
  pass;
- refuse a production action when the exact owner command is absent.

Fail-closed behavior can feel slower in the moment. It prevents uncertainty
from becoming an irreversible action.

### What tests can and cannot prove about security

Tests prove specific properties under specific conditions. Security also
requires threat modeling, least privilege, provider configuration, dependency
management, logging, monitoring, incident response, and human review.

The right claim is “these controls and tests exist,” not “the product is
secure.” [RISKS.md](./RISKS.md) intentionally preserves known blind spots and
maps them to work.

### Actions that require specific authority

- production deployment or migration;
- secret creation, reading, or rotation;
- billing, pricing, or live payment activation;
- legal publication or acceptance;
- consent-policy changes;
- customer communication;
- destructive data operations;
- granting administrator access;
- waiving independent review;
- changing the rules that decide whether code may merge.

Delegation for any of these should identify the exact action, exact candidate,
scope, evidence, and rollback.

### Governance lesson from policy incidents

Do not confuse intended governance with enforced governance. If a critical rule
depends on every agent remembering prose, the rule will eventually fail. Turn
it into a gate. Then test the gate against the actual evasion paths, including
trusted accounts, automation markers, head changes, and provider failures.

Also preserve an incident when policy fails. Do not silently rewrite history
because the resulting code appears good. Decide explicitly whether to retain or
revert it, and improve the control that allowed the failure.

## A repeatable starter playbook

### Step 1: choose a painful, observable problem

Do not begin with “I want an AI app.” Begin with a workflow you understand:
who does it, what information they use, what fails, how often, and what success
looks like.

### Step 2: define the authority boundary

Write down what the system may read, what it may change, and what always needs
human confirmation. Include data, money, messages, permissions, providers, and
production.

### Step 3: choose the smallest boring stack

Prefer one language, one repository, managed identity, a relational database,
preview deployments, and a framework with strong model familiarity. Optimize
for the ability to inspect and recover, not for architectural fashion.

### Step 4: build one vertical slice

Implement one user journey from interface to persistent data and back. Include
the error state and authorization boundary. Put it in front of a real user
before building ten modules.

### Step 5: establish the repository constitution

Create a short `AGENTS.md` or equivalent stating:

- ownership and license;
- commands that define green;
- branch/worktree isolation;
- authorship and review rules;
- owner-only consequences;
- schema and production rules;
- when the agent must stop and ask.

Keep load-bearing rules short and convert them into CI over time.

### Step 6: turn requests into issue contracts

Every implementation begins with one bounded outcome and explicit evidence.
Split epics before coding. Preserve open product decisions instead of letting
the implementer choose silently.

### Step 7: separate writers from reviewers

Use a different model or human to review the exact candidate. Keep the reviewer
read-only. Send findings back to the implementer and require a new review after
every head change.

### Step 8: make tests describe the business

Test identity, scope, retry, consent, duplicate handling, failure states, and
rollback—not only rendering. Every escaped bug gets a regression. Every guard
gets a mutation or evasion test when practical.

### Step 9: create a real nonproduction environment

Use separate data and provider test modes. Seed fictional but realistic data.
Capture screenshots and run browser journeys there. Never rehearse destructive
operations against production.

### Step 10: make evidence machine-readable

Required CI checks should bind to the exact commit. Save review verdicts,
preview URLs, migration rehearsals, and release receipts. A future agent should
be able to determine state without trusting chat history.

### Step 11: cap work in progress

Start with one implementation lane and one review lane. Increase concurrency
only when completed throughput—not open work—increases. Serialize schema and
other hot boundaries.

### Step 12: release separately from merge

Promote a named, reviewed commit through a documented release path. Verify the
live result and preserve rollback. Ask the human for exact approval immediately
before the outward-facing action.

### Step 13: record what actually worked

Keep an outcome ledger:

- cycle time;
- which review layer caught a real defect;
- wasted or no-verdict rounds;
- escaped defects;
- rollback or incident count;
- provider and model cost;
- user result.

Adjust the process from evidence, not loyalty to a tool.

## Glossary and source map

### Essential vocabulary

| Term | Plain-language meaning |
|---|---|
| **Commit** | One named version of the repository. Its SHA is the exact identifier. |
| **Branch** | A movable line of versions used to prepare a change. |
| **Worktree** | A separate working directory for one branch, preventing agents from overwriting each other. |
| **Pull request (PR)** | The proposed difference between a branch and its base, plus review and CI evidence. |
| **Diff** | The exact lines added, removed, or changed. |
| **CI** | Automated checks executed by a shared service against a commit. |
| **Regression test** | A test that proves a known defect stays fixed. |
| **Idempotent** | Safe to retry without duplicating the logical effect. |
| **Schema** | The structure and constraints of stored data. |
| **Migration** | A versioned change to that structure. |
| **Fail closed** | Stop when safety or permission cannot be proven. |
| **Exact-head review** | Review tied to the current full commit SHA, invalidated by any later push. |
| **MCP** | A protocol through which an agent discovers and calls structured tools. |
| **Cortex** | The private, scoped semantic-memory service used to recall distilled lessons across otherwise cold-start agent sessions. |
| **Owner gate** | A consequence that requires the human owner's explicit decision. |
| **Preview** | A nonproduction deployment of a specific candidate. |
| **Release** | A deliberate production promotion, separate from merging code. |

### Measurement method

The quantitative section was reconstructed on 2026-08-31 from immutable git
objects and live GitHub records. Issue
[#1785](https://github.com/The-AIE/conference-os/issues/1785) preserves the
bounded documentation contract. The measurements use these definitions:

| Measure | Method |
|---|---|
| Snapshot boundary | Include repository state reachable from `78edf4acd8783d59eab1796188c9a556e4d7f096`; include PR #1774 because that snapshot is its merge commit even though GitHub recorded `mergedAt` one second after the git committer timestamp |
| Commit count and active days | `git rev-list --count` and unique author-date values from `git log` at the snapshot |
| PR count and cycle time | GitHub merged-PR records through 2026-08-31 10:23:32 UTC; cycle time is `mergedAt - createdAt` |
| PR size and churn | GitHub `additions`, `deletions`, and `changedFiles`; totals are cumulative diff events, not present-day lines of code |
| Repository scale | Tracked-tree inventory at the snapshot; route and schema counts come from path and Prisma declarations; line counts are rounded |
| Workflow volume | GitHub Actions `workflow_runs` created from 2026-07-01 through the snapshot, grouped by workflow and current conclusion |
| Authenticated review | Issue comments containing a syntactically valid `review-evidence:v1` block whose `performed_via_github_app.slug` is `chatgpt-codex-connector`; grouped by exact head, result, and PR |
| CodeRabbit and Devin coverage | GitHub PR review records and review-thread comments through the snapshot, grouped by authenticated bot login, review commit, state, and PR; comments are feedback events, not deduplicated bugs |
| Outcome-ledger findings | Parsed records in `docs/process/outcome-ledger.jsonl`; enumerated must-fix and other-catch records are reported separately from summary-only rounds |
| Snyk use | Recorded Snyk scan issues, `.snyk` policy, security workflow configuration, and a dated sample of GitHub Actions logs; no secret value was read |
| Dependabot flow | GitHub PRs authored by `dependabot[bot]`, resolved by the snapshot; merged and closed-unmerged are reported separately |
| Cortex memory | Private Cortex repository snapshot and retrieval evaluation dated 2026-08-12; fleet dispatch template dated 2026-08-24; preserved ConferenceOS specifications and lane logs containing explicit scoped recall results |
| Governance exceptions | Post-snapshot 1.0 closeout audit of exact owner commands, independent exact-head evidence, merge records, and machine-accepted markers; excluded from the dated throughput totals |
| Full test result | GitHub Actions CI run 33361438397 at exact head `e2e7a25d0698bd2fccc1b4387edbd8e93a47b3e2`, whose quality log records 7,517 passed and 15 todo |
| Seven-PR review-cost sample | The fleet's dated `review-metrics.sh` operational sample; intentionally reported separately from repository-wide records |

GitHub's PR author field is not used to infer who wrote the code. Early agent
work often appeared under the owner's authenticated account, while later lane
bots made provenance explicit. Git author names also changed as the identity
system matured. Authorship metadata is therefore useful for provenance audits,
but not for allocating human-versus-model labor.

The snapshot is reproducible, but GitHub totals can change if records are
deleted or conclusions are recomputed. Anyone updating this case study should
record a new timestamp and commit rather than silently replacing the dated
figures.

### Source map

| Topic | Source |
|---|---|
| Product category and claim limits | [PRODUCT-POSITIONING.md](./PRODUCT-POSITIONING.md) |
| Complete user and role manual | [user/README.md](./user/README.md) |
| Agent operations in the product | [user/using-agents.md](./user/using-agents.md) |
| Repository rules and owner gates | [AGENTS.md](../AGENTS.md) |
| Concurrent-agent protocol | [concurrent-agents.md](./concurrent-agents.md) |
| Implementer/reviewer/merge roles | [three-role-pr-workflow.md](./runbooks/three-role-pr-workflow.md) |
| Testing philosophy | [testing-strategy.md](./testing-strategy.md) |
| MCP permissions | [MCP-RBAC.md](./MCP-RBAC.md) |
| Deployment topology | [DEPLOYMENT.md](./DEPLOYMENT.md) |
| Release and rollback | [RELEASING.md](./RELEASING.md) |
| Known risks | [RISKS.md](./RISKS.md) |
| AI fleet doctrine | [fleet-doctrine-2026-08-10.md](./process/fleet-doctrine-2026-08-10.md) |
| Cortex agent-memory evidence | [cortex-agent-memory-evidence.md](./process/cortex-agent-memory-evidence.md) |
| Repository shared memory | [MEMORY.md](../MEMORY.md) and [fleet-memory.md](./fleet-memory.md) |
| Documentation index and precedence | [README.md](./README.md) |

### PDF evidence appendices

The privately shared evidence PDF generated from this case study is
self-contained because the repository is private. After the narrative, it
renders the complete text of the following authoritative repository files as
evidence appendices:

1. [`AGENTS.md`](../AGENTS.md) — ownership, safety, green-gate, and authority
   rules;
2. [`concurrent-agents.md`](./concurrent-agents.md) — worktree and concurrency
   isolation;
3. [`three-role-pr-workflow.md`](./runbooks/three-role-pr-workflow.md) — writer,
   reviewer, and merge-captain separation;
4. [`testing-strategy.md`](./testing-strategy.md) — verification philosophy and
   test layers;
5. [`merge-cadence.md`](./runbooks/merge-cadence.md) — exact-head review,
   provider, owner-gate, and merge policy;
6. [`fleet-doctrine-2026-08-10.md`](./process/fleet-doctrine-2026-08-10.md) —
   the measured process redesign;
7. [`agentic-code-quality.md`](./research/agentic-code-quality.md) — research
   and observed quality risks;
8. [`agent-quality-contract.md`](./design/agent-quality-contract.md) — proposed
   machine-checkable controls;
9. [`backlog-triage.md`](./runbooks/backlog-triage.md) — decision and Dependabot
   policy;
10. [`outcome-ledger.jsonl`](./process/outcome-ledger.jsonl) — the raw, dated
    review-outcome sample, rendered as monospaced evidence;
11. [`MEMORY.md`](../MEMORY.md) — compact, repository-local shared agent memory;
12. [`fleet-memory.md`](./fleet-memory.md) — the longer ConferenceOS fleet
    memory; and
13. [`cortex-agent-memory-evidence.md`](./process/cortex-agent-memory-evidence.md)
    — the dated Cortex architecture, retrieval baseline, before/after comparison,
    and measurement limits.

These appendices are deliberately not copied into this Markdown file. They
remain single-source repository documents and are assembled only when the PDF
is built. The PDF records the source commit so a recipient can tell which
version of every appendix they received.

### The central lesson

You can build something very significant without knowing how to write most of
its code yourself. You cannot build it responsibly without knowing what you
want, what can go wrong, what evidence to demand, and which decisions must stay
yours.

The breakthrough is not that AI makes software engineering disappear. It is
that domain expertise can now operate much closer to executable software—if the
project turns intent into bounded work, claims into tests, output into reviewed
evidence, and autonomy into explicit authority.
