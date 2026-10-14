# ConferenceOS case-study evidence appendices

The shareable ConferenceOS build case-study PDF is deliberately self-contained.
A recipient may not have the repository, so the PDF does not rely on relative
links to the operating documents that support its conclusions.

The PDF builder renders the case study followed by the complete, snapshot-bound
contents of:

1. `AGENTS.md`
2. `docs/concurrent-agents.md` (removed from the tree; in the PDF)
3. `docs/runbooks/three-role-pr-workflow.md` (removed from the tree; in the PDF)
4. `docs/testing-strategy.md`
5. `docs/runbooks/merge-cadence.md` (removed from the tree; in the PDF)
6. `docs/process/fleet-doctrine-2026-08-10.md` (removed from the tree; in the PDF as appendix F)
7. `docs/research/agentic-code-quality.md`
8. `docs/design/agent-quality-contract.md`
9. `docs/runbooks/backlog-triage.md`
10. `docs/process/outcome-ledger.jsonl` (removed from the tree; in the PDF)

Items 2, 3, 5, 6, and 10 described the original author's private agent
setup and were removed from the open source tree. The committed PDF in
`output/pdf/` preserves them as of its recorded source commit; to rebuild the
PDF with those appendices, check out that commit (the builder,
`scripts/build-conferenceos-case-study-pdf.mjs`, still lists them and fails on
a tree where they are absent). The assembled PDF records the git commit used
for the narrative and every appendix.

The appendices are evidence, not a claim that every policy was followed. The
case study separately records known enforcement gaps, inactive or report-only
controls, measurement limits, and the distinction between candidate integration
and production delivery.
