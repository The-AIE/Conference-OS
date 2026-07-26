# ConferenceOS status — moved

This file used to hold an auto-generated snapshot of live repo state. It no
longer does, on purpose.

**To get current state, re-derive it:**

```bash
node scripts/generate-status.mjs
```

That prints open epics and their children, open PRs bucketed by gate, in-flight
`docs/active-work.md` claims, and recent merges — read straight from GitHub at
the moment you run it.

**If you cannot run it** (no `gh`, no token), read the mirror issue labeled
[`status-report`](https://github.com/mrhinkle/conference-os/issues?q=is%3Aissue+is%3Aopen+label%3Astatus-report).
`.github/workflows/status-refresh.yml` refreshes it on every push to `main` and
every 6 hours, and also writes the report into each run's job summary. Check the
`_Generated:` timestamp before trusting it.

## Why this changed (#672)

The old design committed the generated report to `main` on every run. When `main`
became branch-protected, those pushes started failing (`GH006: Protected branch
update failed`) — and because a stale file still looks authoritative, the report
sat two days out of date while `docs/CODEX-HANDOFF.md` instructed every incoming
agent to "read this first." That produced at least one materially wrong
assessment of repo state.

The lesson is general: **do not commit derived state, and do not weaken a branch
control in order to publish it.** A command that always re-derives is more
trustworthy than a file carrying a freshness promise it cannot keep. The rejected
alternative — a bypass PAT stored as a repo secret — would have let any workflow
able to read secrets push unreviewed to `main`.
