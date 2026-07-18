<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Running multiple concurrent sessions/agents against this repo

Full protocol: `docs/concurrent-agents.md`. Summary — read that file before starting
any mutating work if another session might be active:

1. **One git worktree per concurrent mutating session.** Never let two sessions
   share the single `/Users/mrhinkle/conference-os` working tree at the same
   time — `git worktree add ../conference-os-<slug> -b <branch>` and work
   there. Read-only recon/analysis agents are the only exception; they can run
   against the shared tree freely since they never write.
2. **Claim your scope first.** Before editing, `git pull` on `main`, read
   `docs/active-work.md`, and append a claim line for the files/feature
   you're touching. Remove your line when you push and merge. If your scope
   overlaps an existing claim, stop and coordinate (ask Mark) rather than
   proceeding.
3. **Migrations are still serialized against prod**, worktrees or not — only
   one `prisma migrate deploy` against the prod URL at a time. Follow the
   drift-safe protocol (`docs/agent-harness.md`) immediately before applying,
   even if you generated the migration file earlier in a different worktree.
4. **Merge fast, merge often.** Push your worktree branch and fast-forward
   into `main` (or open a PR) as soon as a unit of work is green
   (`npm run build`) — long-lived divergent branches are what cause the
   clobbering this protocol exists to prevent.
