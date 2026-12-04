# Project status

This committed policy page is not a generated status snapshot and is never a
write target for the status command. With authenticated GitHub CLI access, run:

```bash
npm run status
```

The default invocation reads current issues, pull requests, claims, and recent
merges and prints an informational report to standard output. No mode writes to
the repository tree. `--summary` appends the report to `GITHUB_STEP_SUMMARY`.
`--publish` stages a temporary body file outside the repository, updates or
creates the labeled GitHub issue, and removes the temporary file afterward.

Without local `gh` authentication, use the maintained
[`status-report` issue](https://github.com/The-AIE/Conference-OS/issues?q=is%3Aissue+label%3Astatus-report)
or the job summary from [the status refresh workflow](../.github/workflows/status-refresh.yml).
That workflow refreshes both fallback outputs on pushes to `main` and every six
hours without committing derived state.

Shipped behavior must be verified from the code and tests, following the
precedence rules in [`docs/README.md`](./README.md).
