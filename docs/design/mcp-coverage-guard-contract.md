# Organizer MCP coverage guard contract — 190-D1

**Status: design for independent review; implementation HOLD.** Refs
[#190](https://github.com/The-AIE/Conference-OS/issues/190). This document does
not implement or prove MCP coverage, and it does not close the issue.

This is the design-only replacement authorized after
[#735](https://github.com/The-AIE/Conference-OS/pull/735) was closed. It is
based on `origin/main` at `c2850f350979922bc8d6704c2c84336388a1d609` and the
pinned Next.js 16.5.0 conventions. The failed rounds in `review-735a.grok.md`
through `review-735j.grok.md` are historical evidence, not an implementation to
copy.

## Boundary and exact contract

The future guard is an offline repository check. It receives these inputs and
no others:

| Input | Exact contract | Owner |
|---|---|---|
| Next configuration | The object returned by normal `loadConfig(PHASE_PRODUCTION_BUILD, repositoryRoot)`, with no `rawConfig` option, and that object's own `pageExtensions` value | `next.config.ts` owners |
| Extension authority | One readonly literal string array exported by future `src/lib/page-extensions.ts` and imported by both `next.config.ts` and the guard | routing/configuration owners |
| Route tree | `src/app/(admin)/organizer/`, interpreted relative to `src/app/`; filesystem access is through an injected adapter | organizer route owners |
| Coverage manifest | Raw bytes of future `docs/mcp-coverage.json`: one JSON object whose keys are normalized route keys and whose values are exactly one of `{ "tools": [<name>...] }`, `{ "exempt": <reason> }`, or `{ "gap": <positive issue number> }` | route owners |
| Reviewed bindings | Future `docs/mcp-coverage-bindings.json`, an independently written literal policy record keyed by route, plus independent issue-evidence records | MCP/route reviewers |
| Tool authority | `BY_NAME` tool descriptors from `src/lib/mcp-tools/registry.ts` and exposure policy from `src/lib/mcp-acl.ts` | MCP registry/ACL owners |

Normal `loadConfig` returns the finalized configuration object itself; it does
not return `{ config }`, a namespace wrapper, or the imported module. The guard
must consume that returned object and `config.pageExtensions`. It must not scan
`next.config.ts`, parse comments, infer assignments, or inspect `.default` on a
wrapper. Next's `rawConfig` branch can return a module-shaped value, so the guard
must not use it. This follows `node_modules/next/dist/server/config.js` and
avoids the comment, alias, wrapper, and late-assignment failures found in
reviews 735f–735i.

The shared literal array is the single source of truth for production and the
guard. `next.config.ts` must set `pageExtensions` from it. The guard validates
both arrays as nonempty, unique extension tokens without leading dots and
requires exact order and values. An unreadable config, a load/validation error,
an absent or malformed value, or any mismatch fails; there is no fallback to
Next's defaults after an attempted config read. Comments and indirect/wrapped
configuration expressions are irrelevant: only the loaded object is observed.

The pure result is `{ inventory, diagnostics }`. `inventory` is the
code-unit-sorted list of normalized route keys with source provenance;
`diagnostics` is a code-unit-sorted list of stable, path-specific errors. The
thin command exits zero only when diagnostics is empty. It writes nothing,
rewrites no manifest, calls no network, and does not grant MCP access.

## Manifest and reviewed policy

The manifest parser must preserve source keys long enough to reject duplicate
JSON keys before ordinary JSON object semantics can discard them. Wrapper keys
such as `routes`, arrays, null, unknown fields, mixed discriminators, empty tool
sets, duplicate tool names, blank/padded exemptions, and nonpositive or
noninteger issues are unsupported entry shapes and fail closed. Manifest keys
must be canonical route keys in code-unit order. Inventory and manifest keys
must be equal: missing, stale, duplicate, or colliding keys fail.

The reviewed-bindings input makes policy substitution detectable. Each route
record has:

- its exact discriminator (`tools`, `exempt`, or `gap`);
- a nonempty list of stable operation ids and `read` or `write` modes;
- for tool coverage, the exact operation-to-tool assignment;
- for an exemption, the exact permanent rationale; or
- for a gap, the exact issue number and the issue-evidence revision it was
  reviewed against.

Issue evidence is literal, not derived from manifest gaps or bindings. Each
record has the issue number, canonical repository URL, exact title, `OPEN`
state, and a positive monotonically increasing evidence revision. A gap is
route-specific: its issue must bind that route and every uncovered operation.
A missing record, closed state, wrong URL/title/number, missing operation,
unused binding, or binding revision different from evidence revision is stale
and fails. Freshness is this repository-owned revision relationship, never
`Date.now()`, a seven-day window, or another wall-clock comparison. The guard
cannot observe GitHub after the snapshot; review must confirm the issue is
still open whenever evidence changes.

The manifest discriminator and value must exactly match the reviewed route
record. Therefore an exemption cannot replace a reviewed tool or gap contract,
a gap cannot be substituted between routes, and a tool set cannot be changed
without changing reviewed policy. Placeholder exemption intent (`n/a`, `todo`,
`tbd`, `later`, `future`, `pending`, `none`, `coming soon`, or “not yet” forms,
including punctuation, spacing, Unicode normalization, and prefixes) fails in
addition to exact-rationale matching.

`tools` is truthful only when every reviewed operation on the route is assigned
to a tool present in `BY_NAME` and not excluded by MCP exposure policy. A tool
descriptor with `write: false` can never satisfy a write operation. Tool names
are not inferred from source imports, descriptions, or similarly named
fragments. A route with any uncovered operation uses its reviewed gap until the
gap is fully resolved. Redirect-only pages use exact, route-specific permanent
exemptions that pin their destination; `.` and `events/[slug]` must not be
described as list/read coverage. Human review remains responsible for verifying
that a registered tool actually performs the named operation—the guard enforces
the reviewed relationship but does not discover UI behavior by parsing source.

## Next.js 16 route normalization

The walker inventories every `page.<extension>` and `route.<extension>` for
every configured extension. The filename is matched exactly; an extension such
as `mdx` admits `page.mdx` and `route.mdx`. Ordinary directories add literal
segments. `[id]`, `[...slug]`, and `[[...slug]]` remain literal, case-preserved
segments in the key. POSIX `/` separates keys and the organizer root key is
`.`.

Normalization follows the pinned App Router rules:

1. Prune a `_private` folder and its entire subtree. Remove route-group segments
   such as `(admin)` and named parallel-slot segments such as `@modal` from the
   URL; neither consumes an interception level.
2. Preserve source provenance, including route-group and slot lineage. Pages in
   different named slots may share a URL and become one manifest key without a
   false collision. The implicit children slot and `@children` are the same
   slot, so two sources there conflict. Distinct ordinary sources in the same
   slot that normalize to one URL also conflict.
3. On the group/slot-normalized app path, recognize interception markers in
   Next's order: `(..)(..)`, `(.)`, `(..)`, `(...)`. Apply only the first marker.
   Later different marker-looking text stays literal. If that same marker text
   occurs again, or the first marker over-climbs, has no target, or otherwise
   cannot be modeled, fail with an invalid-interception diagnostic.
4. `(.)` starts from the intercepting route, `(..)` climbs one route segment,
   `(..)(..)` climbs two, and `(...)` starts at the `src/app` root. After
   resolution, include the route only when its target is under `/organizer` and
   strip that prefix for the inventory key. A conclusively outside target is
   outside this guard's URL boundary; an ambiguous construct fails rather than
   disappearing.
5. A canonical page and its valid intercepting or named-slot companion may
   share the key. Two canonical sources, two sources in the same slot, a page
   and handler conflict, or any other unmodeled alias is a path collision and
   fails.

These rules reflect the pinned docs at
`node_modules/next/dist/docs/app/getting-started/project-structure.md` and
`app/api-reference/file-conventions/{route-groups,parallel-routes,intercepting-routes,dynamic-routes}.md`.
They also reflect the first-marker behavior in
`node_modules/next/dist/shared/lib/router/utils/interception-routes.js` without
importing a private Next module into repository code.

### Filesystem containment

Resolve the organizer root once, then inspect each entry with `lstat` and each
symlink hop with `readlink`. Follow a file or directory link only when every
hop remains beneath the resolved organizer root. A hop outside the root fails
even if a later hop returns inside; a final outside target, broken link,
permission error, unsupported special file, or unreadable directory also
fails. Nothing outside the root is traversed.

Retain lexical source paths while resolving targets. Bound traversal by both a
visited `(device,inode)` or canonical-path set and explicit limits of 40
symlink hops per path and 10,000 visited entries. A cycle, exhausted bound,
empty inventory, or I/O error is a diagnostic, never a skipped subtree. These
bounds are guard constants covered by tests, not configurable escape hatches.

## Fail-closed summary

| Condition | Required result |
|---|---|
| Config cannot load/validate, or configured and shared extensions differ | Fail; never substitute default extensions |
| Manifest or reviewed policy cannot be read/parsed | Fail; report the input, not partial coverage |
| Traversal is empty, partial, unreadable, cyclic, over budget, or encounters an unsupported entry | Fail; never accept a vacuous inventory |
| Route or manifest keys are duplicate, missing, stale, noncanonical, or collide | Fail with all deterministic key diagnostics |
| Tool is unknown, denied, unregistered, wrong for the reviewed binding, or read-only for a write | Fail that route and operation |
| Exemption is free text, padded, placeholder-like, or not the exact reviewed route rationale | Fail; exemptions never erase reviewed tools/gaps |
| Gap issue/evidence is missing, non-open, substituted, unbound, unused, or revision-stale | Fail offline; live open-state confirmation remains a review checkpoint |
| Symlink escapes on any hop, breaks, cannot be inspected, or cycles | Fail before visiting the target |
| Route construct cannot be normalized exactly under the contract | Fail; do not guess, drop, or map it to a nearby route |

## Future architecture and red-first cases

The implementation should keep I/O at the edge:

- `loadCoverageConfig` loads normal Next config and validates it against the
  shared extension export.
- `walkOrganizer(fs, roots, extensions)` uses an injected filesystem interface
  and returns provenance-rich candidates or typed traversal errors.
- `normalizeRoute(candidate, appRoot, organizerPrefix)` is pure and implements
  the rules above.
- `parseCoverage(rawManifest, rawBindings)` is pure, duplicate-aware, and
  returns typed data only after complete schema validation.
- `validateCoverage(inventory, manifest, bindings, byName, isDenied)` is pure
  and returns every deterministic policy diagnostic.
- the command only composes these seams and sets the exit code.

Tests are written red before each seam. Mutation cases must change the real
consumer or input, not merely test a helper or search for a call-site string.

| Red-first acceptance or mutation | Required proof |
|---|---|
| Config source contains misleading `pageExtensions` comments; config reaches its value through an alias/wrapper | Normal loaded object wins; matching shared value passes, mismatch or load error fails with no default fallback |
| Shared literal changes | Both loaded production config and guard expectation change; an independently changed config fails |
| Configured `jsx`, `tsx`, and `mdx` | `page.*` and `route.*` for all three enter inventory; omitting each manifest key fails |
| Route groups, private folders, `[id]`, `[...slug]`, and `[[...slug]]` | Groups disappear, private subtree disappears, and dynamic spelling is preserved exactly |
| Canonical page plus named-slot siblings | One URL key, no false collision; two sources in one slot and ordinary group aliases fail |
| `@modal/(...)organizer/(..)secret/page.tsx` | Exact key `(..)secret`; a manifest without it fails `missing route key: (..)secret` |
| `events/@modal/(...)organizer/events/(.)settings/page.tsx` | Exact key `events/(.)settings`; classifying only `events/settings` still fails missing key |
| `events/[slug]/(.)photo/(..)detail/page.tsx` beside `events/[slug]/detail/page.tsx` | Exact distinct key `events/[slug]/photo/(..)detail`; neither collapses nor collides |
| `a/(.)b/(.)c/page.tsx` and analogous repeated markers | Invalid interception failure; never inventory `a/b/c` |
| In-root link, outside link, outside bounce back in, broken link, and cycle | In-root target is followed; every other case fails before escape or omission |
| Host cannot create native symlinks | Always-run fake-filesystem cases prove all link behavior; a native integration may record the classified platform limitation but cannot turn an unexecuted assertion into a pass |
| Duplicate/stale/missing route keys and malformed discriminator shapes | Each mutation fails through the public command seam |
| Unknown/denied tool, misspelled name, or read tool substituted for a write | Exact route/operation diagnostic |
| Tool, gap, and exemption discriminators substituted between reviewed routes | All substitutions fail even when the substituted tool or issue is otherwise valid |
| Gap issue number/URL/title/state/revision or route binding changed independently | Missing, closed, substituted, and stale evidence each fail without time or network |
| Placeholder or padded exemption, and redirect rationale/destination substitution | Exact reviewed exemption failure |
| Walker returns zero or an I/O adapter omits a directory | Empty/partial traversal failure; no manifest can make it green |

The four nested-interception rows are the final blocker from
`review-735j.grok.md`. Reviews 735a–735i additionally motivate the symlink-hop,
parallel-slot, loaded-config, exact-binding, redirect, issue-evidence, and
read-versus-write mutations above.

## One later implementation PR

Implementation remains blocked until this design receives an independent
review PASS. Before code, that review must separately approve (1) the loaded
configuration and extension source, (2) the route-normalization table against
the pinned Next version, and (3) the reviewed operation/tool/exemption/gap
bindings against current route behavior and open issues.

After those checkpoints, one small single-vendor PR may add the shared extension
module and its `next.config.ts` use, the two checked-in coverage inputs, one
guard module plus thin command, focused tests/portable fixtures, the package
gate, and the short contributor rule. Sequence it as red tests, pure seams,
composition, then the checked-in reviewed inventory. Keep one canonical
implementation of normalization and comparison; do not add a generator or a
second parser that reconstructs policy.

Non-goals are MCP tools or handlers, runtime route behavior, RBAC/tiers/scopes,
schema or migrations, workflows, dependencies, secrets or configuration
variables, hosted issue lookups, deployment/repository settings, UI changes,
whole-source semantic inference, and automatic approval of coverage claims.
The later PR must still say `Refs #190`: a green structural guard proves only
that the reviewed contract is internally complete, not that every organizer
capability is truly agent-operable or that #190 is finished.
