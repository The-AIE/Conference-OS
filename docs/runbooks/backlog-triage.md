# Backlog triage by decision

**Issue:** #777  
**Audience:** the project owner (decisions), maintainers, and anyone triaging issues  
**Goal:** Turn the GitHub issue inbox into a **plan**. Every open issue must have a
**decision**, not only a future implementation path.

`docs/BACKLOG.md` retains only stable historical identifier definitions cited
by surviving design documents; it is not a row ledger. Live decisions, dates,
priority, and status belong to GitHub issues and milestones. The substance of
each keep/kill call stays with Mark — this file is the process.

---

## Why decision triage exists

Agents pick work from open issues. When the only exit from the backlog is
*implementation*, easy claims win and day-one items never get a no. Two failures
follow:

1. **Dispatch quality** — a long enhancement-heavy list cannot express priority.
2. **`later` misuse** — deferred items stay in the inbox forever instead of
   leaving the dispatch pool or being declined.

The five oldest day-one issues (#6, #9, #13, #20, #22 class) are the canary:
either schedule them, park them out of dispatch, or close them as `wontfix`.

---

## Decision taxonomy

Every open issue older than **14 days** must sit in exactly one bucket:

| Decision | Meaning | GitHub representation | In agent dispatch pool? |
|----------|---------|------------------------|-------------------------|
| **Build** | We will implement this in a named execution window | Open + **active** milestone (`1.0 — General Release`, `Mercury (shipped 2026-08)`, or a future launch window) · not `later` · not `proposal` | **Yes** (subject to preflight: not `agent-claimed` / `mini-pool` / status mirror) |
| **Park** | Real idea, not now | Open + label **`later`** · preferably milestone **Enhancements** (or historical M3) · short park reason in the issue body | **No** |
| **Decline** | Will not build (as stated) | Closed + label **`wontfix`** · one-line reason | **No** |
| **Needs decision** | Ambiguous product/ops call | Open + label **`proposal`** · assignee Mark (or comment `@` Mark) · optional milestone | **No** until re-labeled |

### Optional labels (do not invent parallel taxonomies)

| Label | Use |
|-------|-----|
| `blocks-launch` | Only for **money-taking / real-registration launch** gates. Never process work. See below. |
| `priority:P0` | Ordering *within* Build; does not replace a milestone. |
| `mini-pool` / `agent-claimed` | Agent work-routing labels only; not product priority. |
| `owner-gate-*` | PR / issue risk gates; not backlog decisions. |

Do **not** create `decision:build` style labels unless Mark asks. Milestone +
`later` + `wontfix` + `proposal` is enough and matches existing tooling.

### Mapping historical M0–M3

`docs/MILESTONES.md` and `scripts/agent-harness-lib.mjs` still speak M0–M3.
Live product boards (2026-07-27) are:

| Live milestone | Role |
|----------------|------|
| **1.0 — General Release** | Near-term launch / MVP path — **Build** |
| **1.1 — Ticketing (Oct 2026)** | Paid ticketing window — **Build** (time-boxed) |
| **Enhancements** | Default parking lot for non-MVP product — treat like **Park** unless Mark promotes to 1.0/1.1 |

Dispatcher code treats the **`later` label** (and historical **M3** titles) as
parked. Prefer **`later` on every parked issue** so preflight stays correct even
when milestone titles change.

---

## Label policies

### `later` — out of the dispatch pool

**Definition:** `later` means *consciously deferred / out of the agent dispatch
pool*, not “maybe next week if someone is bored.”

| Rule | Detail |
|------|--------|
| Dispatch | `scripts/agent-preflight.mjs` / `evaluatePreflight` **block** `later` and historical M3 unless `--allow-later` (the owner re-prioritized). |
| Status view | `node scripts/generate-status.mjs` default view hides parked/M3; use `--include-later` for the full set. |
| #699 | Control-plane dispatcher (#699) **must** exclude `later` (and `proposal` / status mirrors). Current preflight is the enforceable stand-in until #699 lands; do not re-introduce `later` into any new dispatch queue. |
| vs `wontfix` | Use **`later`** when the idea remains valid. Use **`wontfix`** when the idea is rejected or obsolete. Do not leave forever-parked ghosts that should be declines. |
| Re-entry | Remove `later`, assign an active milestone (1.0 / 1.1), comment the decision date, then dispatch. |

Label description (canonical text for GitHub):

> Out of the agent dispatch pool — consciously deferred. Not “someday maybe.” Re-enter only by removing this label and scheduling an active milestone.

### `blocks-launch` — money path only

**Definition:** An open issue that must be resolved (or explicitly waived by Mark
in writing) before ConferenceOS takes **real registrations or payments** in
Production.

| Rule | Detail |
|------|--------|
| Membership | Keep the set **small and well-chosen** (on the order of ~5). Prefer real gates: live Clerk, live Stripe, Neon/PITR or credential lockdown, domain/DNS, checkout compliance. |
| Not for | Process, docs, velocity, agent harness, Dependabot, “nice polish,” or anything that does not gate money/registration. |
| Review trigger | Whenever the **launch / 1.0 milestone moves** (title, due date, or “we are going live” decision), re-read every `blocks-launch` issue: still blocking? still open? still correctly labeled? Record the pass date in the issue or this runbook’s change log. |
| Register | Narrative risk table lives in `docs/RISKS.md`; GitHub labels remain the machine filter. |

Label description (canonical text for GitHub):

> Must resolve before real registrations/payments. Money-path only — not process or polish. Review membership when the launch milestone moves.

### `wontfix` — closed by decision

Closing with `wontfix` is a **valid completion**. Prefer it over eternal
`later` when Mark will not fund the work. Comment one sentence of reason so a
future agent does not reopen it as new work.

### `proposal` — needs decision

Work that is not ready to Build or Park until Mark chooses. Agents must not
claim `proposal` issues for implementation. After a decision: remove `proposal`,
then apply Build / Park / Decline.

---

## Targets and SLAs

| Metric | Target |
|--------|--------|
| Open issues **older than 14 days** | Each is Build (active milestone), Park (`later`), or Decline (`wontfix`). No unlabeled limbo. |
| Open issue count | **≤ 30** preferred active+parked total once triage is current; if higher, the monthly pass explains why (e.g. intentional park set). |
| `blocks-launch` count | Stay tight (~5); expand only for true launch gates. |
| Dependabot **major** | Owner decision within **14 days** of the PR opening (merge, close, or explicit defer with date). |
| Dependabot **patch/minor** | Merge when green under the routine path (see Dependabot policy). |

---

## Dependabot policy

Canonical config: `.github/dependabot.yml`  
Semver labeling: `.github/workflows/dependabot-risk-triage.yml`  
Merge lifecycle: `AGENTS.md`, `docs/RELEASING.md`

### Rules

1. **Group PR never carries a major.**  
   The npm `minor-and-patch` group is limited to `update-types: ["minor", "patch"]`.
   Majors open as **separate** PRs. Do not expand that group to include `version-update:semver-major`.

2. **Patch and minor (including the group PR, e.g. historical #765 class).**  
   - Labeled **`routine`** by Dependabot risk triage.  
   - **Eligible for expedited merge when CI is green** on the current head.  
   - DCO and active-work gates already exempt `dependabot[bot]`.  
   - Prefer **batching green routine Dependabot PRs** in a merge-captain pass rather than leaving them beside majors.  
   - If GitHub auto-merge is enabled for Dependabot later, restrict it to **`routine`** only and never to `owner-gate-major-bump`. Until then, “auto-merge on green” means **merge-captain merges without owner-gate delay** once required checks are green (and exact-head review policy for Dependabot is satisfied per merge-cadence).

3. **Majors.**  
   - Labeled **`owner-gate-major-bump`** from official `dependabot/fetch-metadata` (not a guess).  
   - Require authenticated exact-head review evidence **and** explicit owner authorization.  
   - **Owner decision within 14 days:** accept (merge), reject (close), or defer (comment with next review date). Sitting open without a decision is a triage failure.  
   - Bumping the major is a **dedicated PR per dependency** (or a tightly related pair), never folded into the minor/patch group.

4. **Unlabeled Dependabot PR (unverified commit signature).**  
   `dependabot/fetch-metadata` refuses to read metadata when Dependabot's head
   commit is not signature-verified, so the `triage` job emits a warning
   annotation and applies no label instead of failing the PR. Label such a PR by
   hand from the bump table in its description (`routine` for minor/patch,
   `owner-gate-major-bump` for a major); the label is advisory, the merge policy
   above still applies.

5. **Security advisories.**  
   Follow GitHub security updates; majors that are security-driven still get
   `owner-gate-major-bump` but should be prioritized above cosmetic majors.

### Quick commands

```bash
# Open Dependabot PRs
gh pr list -R The-AIE/conference-os --author "app/dependabot" --state open

# Majors waiting on owner
gh pr list -R The-AIE/conference-os --label owner-gate-major-bump --state open
```

---

## Monthly triage pass (recurring)

**Cadence:** once per calendar month (first working day recommended), or any
week the open count climbs past **40**, or when the **1.0 / launch milestone**
moves.

**Owner:** Mark for keep/kill; any agent may prepare the inventory and propose
dispositions in a comment without applying closes.

### 1. Snapshot

```bash
# Counts
gh issue list -R The-AIE/conference-os --state open --limit 300 \
  --json number,title,labels,createdAt,milestone \
  > /tmp/cos-open-issues.json

node -e '
const issues = require("/tmp/cos-open-issues.json");
const day = 864e5, now = Date.now();
const older = issues.filter(i => (now - new Date(i.createdAt)) / day > 14);
const byLabel = {};
for (const i of issues) for (const l of i.labels) {
  byLabel[l.name] = (byLabel[l.name] || 0) + 1;
}
console.log("open", issues.length, "older14d", older.length);
console.log("blocks-launch", byLabel["blocks-launch"] || 0);
console.log("later", byLabel["later"] || 0);
console.log("proposal", byLabel["proposal"] || 0);
'

# Status (active vs parked)
node scripts/generate-status.mjs
node scripts/generate-status.mjs --include-later | head -100
```

### 2. Force a decision on every issue older than 14 days

For each older open issue without a clear decision:

1. **Build** — set/confirm active milestone (`1.0` / `1.1`); remove `later` / `proposal` if present.  
2. **Park** — add `later`; move to Enhancements if needed; comment “Parked YYYY-MM-DD: \<reason\>”.  
3. **Decline** — close with `wontfix` and a one-line reason.  
4. **Needs decision** — label `proposal`, @ Mark, stop.

Agents prepare a table; Mark approves. Do not mass-close features without Mark.

### 3. Review `blocks-launch`

```bash
gh issue list -R The-AIE/conference-os --label blocks-launch --state open
```

Confirm each still gates real money/registration. Remove the label from process
or polish. Add only true gates. If the launch milestone moved this month, note
the review in the milestone description or a short comment on each remaining
blocker.

### 4. Dependabot

```bash
gh pr list -R The-AIE/conference-os --author "app/dependabot" --state open
```

- Merge green **routine** patch/minor (and the minor-and-patch group PR).  
- For each **major**, ensure a decision ≤ 14 days old (or close/defer with date).

### 5. Keep stable identifiers truthful

Do not copy live GitHub status into `docs/BACKLOG.md`. Update one of its stable
identifier definitions only when a surviving design or research document would
otherwise cite the wrong meaning. Priority, scheduling, and decision dates stay
on the GitHub issue or milestone.

### 6. Record the pass

Record the date, open count, older-than-14 count, blocks-launch count, and open
majors on the standing GitHub triage issue. Do not add a derived tracker
snapshot to `docs/BACKLOG.md`.

### Automation note

This pass is a **runbook**, not an unattended closer. A future scheduled
workflow may *remind* (issue comment / Actions summary) but must not auto-close
product issues. Wire reminders only after Mark asks.

---

## First-pass snapshot (process establish, 2026-07-27)

Point-in-time when #777 process docs landed (re-derive; do not treat as live):

| Signal | Approx. value |
|--------|----------------|
| Open issues | ~80 |
| Older than 14 days | 0 (repo age ~10 days from 2026-07-17); **the 14-day rule becomes binding immediately as calendar rolls** |
| `later` | 17 (already out of dispatch via preflight) |
| `blocks-launch` | 5 (#1348, #229, #108, #99, #92) — re-check #108 (IP/legal): keep only if it truly gates money launch |
| Live milestones | 1.0 (~13), 1.1 (~7), Enhancements (~59), unassigned (#673 status mirror) |
| Dependabot | minor/patch group exists; majors get `owner-gate-major-bump` separately |

**Getting to ≤ 30 open** requires Mark’s keep/kill on Enhancements and day-one
survivors — this PR does not silently close product work. Use the monthly pass
table; prefer closing `wontfix` over infinite `later` when the answer is no.

Suggested first human pass order:

1. `blocks-launch` membership (confirm five or fewer true gates).  
2. Day-one survivors still open without Build commitment.  
3. Enhancements with no recent comment — Park or Decline.  
4. Dependabot majors older than a few days.

---

## Agent rules (dispatch)

```bash
node scripts/agent-preflight.mjs --issue <n>     # exit 1 → do not spend tokens
node scripts/agent-dispatch-packet.mjs --issue <n>
```

- Never claim `later`, `proposal`, or status-report mirrors.  
- Prefer **1.0** then **1.1** over open-ended Enhancements.  
- `--allow-later` only when Mark re-prioritized in writing.  
- Closing by **decision** (`wontfix`) is success for triage agents with the owner’s OK.

Related: `docs/MILESTONES.md`,
`docs/RISKS.md`, `docs/BACKLOG.md`, issue #699 (control plane).

---

## Change log

| Date | Change |
|------|--------|
| 2026-07-27 | Created for #777: decision taxonomy (build / park / decline / needs-decision), `later` out of dispatch, `blocks-launch` policy, Dependabot policy, monthly pass. |
