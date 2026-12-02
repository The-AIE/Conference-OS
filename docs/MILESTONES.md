# Release milestones

Current release scope is maintained in the repository's GitHub milestones and
issues. ConferenceOS does not keep a second milestone ledger in the source
tree, because dated snapshots become inaccurate as issues move.

## Legacy execution filters (M0–M3)

The status and agent-routing scripts still recognize these pre-publication
aliases so historical issue metadata remains classifiable. They are routing
definitions, not a second statement of current release scope:

| Alias | Historical title | Routing behavior |
|---|---|---|
| M0 | M0 — Launch foundation | Included in the default active view |
| M1 | M1 — Luma path | Included in the default active view |
| M2 | M2 — Core OS | Included in the default active view |
| M3 | M3 — Later / nice-to-have | Parked; shown only with `--include-later` or an explicit filter |

Current named milestones in GitHub determine present scheduling. Run
`npm run status` to render both current classifications and these legacy
filters from live tracker data.

For the mechanics of cutting and promoting a release, see
[`RELEASING.md`](./RELEASING.md). For contribution and verification rules, see
[`AGENTS.md`](../AGENTS.md).
