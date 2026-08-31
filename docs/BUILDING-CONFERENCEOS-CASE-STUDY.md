# Case study: From vibe coding to ConferenceOS

ConferenceOS is a useful case study in how a domain expert can build a large,
consequential software product with AI coding agents without first becoming a
professional programmer. It is also a case study in why "just prompt it" is
not enough.

The short version is that AI supplied extraordinary implementation capacity,
but product judgment, scope, evidence, permissions, and release authority still
had to be designed. The project became more reliable as it moved from informal
vibe coding toward an explicit operating system for vibe coding: bounded issues,
isolated worktrees, executable tests, independent review, exact-commit evidence,
and human gates for consequential actions.

This case study tells that story. It explains how ConferenceOS was designed
and built, what worked, what failed, and what a non-programmer can reuse. For
instructions on operating the product, use the illustrated
[ConferenceOS user handbook](./user/README.md).

## Executive summary

| | ConferenceOS case study |
|---|---|
| **Challenge** | Turn one conference operator's domain knowledge into a multi-event operating system spanning public sites, programming, registration, attendee operations, sponsors, CRM, support, communications, reporting, and administration. |
| **Constraint** | The product owner was not trying to become a full-time software engineer, yet the system would handle consequential data, permissions, money-adjacent workflows, and production operations. |
| **Approach** | Use AI agents for exploration, implementation, tests, documentation, and review; progressively surround them with issue contracts, isolated worktrees, bot provenance, exact-commit CI, cross-vendor review, and explicit human authority gates. |
| **Result** | In roughly five months, a broad prototype became a large proprietary product repository with thousands of commits, hundreds of merged pull requests, hundreds of application and API routes, an extensive test corpus, and a screenshot-backed operator handbook. |
| **What worked** | Rapid vertical prototyping, bounded agent lanes, independent review, tests written around business invariants, explicit provider boundaries, and documentation treated as a product surface. |
| **What did not** | Big-bang prompts, shared checkouts, unlimited parallelism, stale-branch reviews, trusting check names or summaries, and relying on prose alone to enforce consequential approval rules. |
| **Transferable lesson** | A non-programmer can direct significant software when domain judgment becomes precise acceptance criteria and agent output is treated as an untrusted candidate until evidence and the right human authority make it releasable. |

> **Dated repository snapshot**
>
> The figures below were measured on 2026-08-31 at commit
> `78edf4acd8783d59eab1796188c9a556e4d7f096`. They are a dated scale snapshot,
> not a permanent product claim. At that point the repository contained 2,383
> commits, 3,118 tracked files, 2,100 TypeScript/TSX files, 181 application page
> routes, 68 API routes, 173 Prisma models, 83 Prisma enums, and 820 test/spec
> files. Source files contained about 314,000 lines; tests about 177,000 lines;
> and Markdown documentation about 21,000 lines. GitHub recorded 885 merged pull
> requests. A recent full suite on the visual-handbook change recorded 7,508
> passing tests. Counts include generated code, fixtures, merge commits, and
> small repair PRs, so they describe scale and activity—not elegance or quality.

![ConferenceOS Demo Mode event and role picker](../public/help/images/1.0/demo-mode-event-picker.jpg)

_A real ConferenceOS screen captured from a local isolated database with
fictional data. The visual handbook records screenshot provenance in
[`public/help/images/1.0/manifest.json`](../public/help/images/1.0/manifest.json)._

## Case study map

1. [The product hypothesis](#the-product-hypothesis)
2. [Build chronology and inflection points](#build-chronology-and-inflection-points)
3. [What the project produced](#what-the-project-produced)
4. [Architecture and design](#architecture-and-design)
5. [The AI development system](#the-ai-development-system)
6. [What worked](#what-worked)
7. [What failed or cost more than expected](#what-failed-or-cost-more-than-expected)
8. [The non-programmer operating model](#the-non-programmer-operating-model)
9. [Reusable prompts and working patterns](#reusable-prompts-and-working-patterns)
10. [People, skills, time, and cost](#people-skills-time-and-cost)
11. [Safety, security, and release authority](#safety-security-and-release-authority)
12. [A repeatable starter playbook](#a-repeatable-starter-playbook)
13. [Glossary and source map](#glossary-and-source-map)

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

A read-only browser check of a
[hosted ConferenceOS integration deployment](https://conference-os-vercel-k5hjkmipy-the-aie.vercel.app/)
on 2026-08-31 provided a second kind of evidence alongside the fictional-data
screenshots. Its home page presented the current All Things AI 2027 event and
the archived All Things AI 2026 event. The current event exposed registration,
CFP, sessions, speakers, sponsors, tracks, venue, and policies. Its schedule
showed two days, rooms, timezone, three tracks, and both grid and table views.
The global directory listed 71 speakers across published events, while the
2026 recap exposed a replay-oriented past program.

This observation supports the public multi-event and programming surfaces. It
does not prove registration completion, payments, organizer writes, CRM,
check-in, outbound messaging, or agent operations. No form was submitted, and
the hosted integration deployment is not itself evidence of a 1.0 production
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
procedure. Focused help suites and the full 7,508-test run passed on that
change. “Write a guide” became content design, product navigation,
accessibility, security, data provenance, and executable coverage. That is
normal for significant software.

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
| **Owner gate** | A consequence that requires the human owner's explicit decision. |
| **Preview** | A nonproduction deployment of a specific candidate. |
| **Release** | A deliberate production promotion, separate from merging code. |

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
| Documentation index and precedence | [README.md](./README.md) |

### The central lesson

You can build something very significant without knowing how to write most of
its code yourself. You cannot build it responsibly without knowing what you
want, what can go wrong, what evidence to demand, and which decisions must stay
yours.

The breakthrough is not that AI makes software engineering disappear. It is
that domain expertise can now operate much closer to executable software—if the
project turns intent into bounded work, claims into tests, output into reviewed
evidence, and autonomy into explicit authority.
