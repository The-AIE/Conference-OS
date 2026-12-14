# Organizer MCP coverage guard contract — 190-D1

**Status: design for independent review; implementation HOLD.** Refs
[#190](https://github.com/The-AIE/Conference-OS/issues/190). This document does
not implement or prove MCP coverage, and it does not close the issue.

This design-only replacement was authorized after
[#735](https://github.com/The-AIE/Conference-OS/pull/735) was closed. It is
corrected on `origin/main` at `74c85a2672357daf8ab0b8dc5b7e404dbb923cfe`
and pinned Next.js 16.5.0 conventions. The failed rounds in
`review-735a.grok.md` through `review-735j.grok.md` are historical evidence,
not implementation copy.

## Boundary and exact contract

The future guard is an offline repository check. It receives these inputs and
no others:

| Input | Exact contract | Owner |
|---|---|---|
| Next configuration | The object returned by normal `loadConfig(PHASE_PRODUCTION_BUILD, repositoryRoot)`, with no `rawConfig` option, and that object's own `configOrigin` and `pageExtensions` values | `next.config.ts` owners |
| Extension authority | The syntax and runtime value of one readonly literal string array named `PAGE_EXTENSIONS`, exported by future `src/lib/page-extensions.ts`; the guard imports it and proves with TypeScript AST symbol resolution that production `next.config.ts` consumes that exact named export | routing/configuration owners |
| Route tree | `src/app/(admin)/organizer/`, interpreted relative to `src/app/`; filesystem access is through an injected adapter whose directory reads explicitly report either a complete listing or an incomplete/error result | organizer route owners |
| Coverage manifest | Raw bytes of future `docs/mcp-coverage.json`: one JSON object whose keys are normalized route keys and whose values have exactly one of the `tools`, `exempt`, `redirect`, or `gap` shapes defined below | route owners |
| Reviewed bindings | Future `docs/mcp-coverage-bindings.json`, an independently written literal policy record keyed by route, plus independent issue-evidence records | MCP/route reviewers |
| Tool authority | `BY_NAME` tool descriptors from `src/lib/mcp-tools/registry.ts` and exposure policy from `src/lib/mcp-acl.ts` | MCP registry/ACL owners |

Normal `loadConfig` returns the finalized configuration object itself; it does
not return `{ config }`, a namespace wrapper, or the imported module. The guard
must consume that returned object, `config.configOrigin`, and
`config.pageExtensions`. It must not scan raw config text, parse comments,
infer a config value from an assignment, or inspect `.default` on a wrapper.
The sole source-level config check is the TypeScript AST symbol proof specified
below; runtime truth still comes from the normally loaded object. Next's
`rawConfig` branch can return a module-shaped value, so the guard must not use
it. This follows `node_modules/next/dist/server/config.js` and avoids the
comment, alias, wrapper, and late-assignment failures found in reviews
735f–735i.

Before loading configuration, the guard must reject a present
`__NEXT_PRIVATE_STANDALONE_CONFIG`, including the empty string. It must require
the repository-root `next.config.ts` file to exist and require the loaded
object's own `configOrigin` to equal `next.config.ts`; `configOrigin: "default"`
or any other origin fails. A missing file therefore cannot be accepted merely
because `loadConfig` returns Next's finalized defaults.

The shared array is the single source of truth for production and the guard.
Its only accepted declaration is an exported `const` named `PAGE_EXTENSIONS`
whose initializer is an `as const` assertion directly around an array literal
of string-literal elements. The syntax check operates on the TypeScript AST;
parenthesized or otherwise wrapped expressions, spreads, identifiers,
`Object.freeze`, conditionals, environment reads, `||`, `??`, and defaulting
expressions fail even when their runtime value equals the accepted array or
Next's defaults. Type annotations and alternate assertions are not substitutes
for the direct readonly literal. Comments and the copyright header do not
affect this syntax check.

`next.config.ts` must set `pageExtensions` from that export. Using the TypeScript
AST and checker, the guard requires exactly one named `PAGE_EXTENSIONS` import
whose resolved declaration is the export in `src/lib/page-extensions.ts`; the
initializer of the production config object's sole `pageExtensions` property
must resolve to that imported symbol. The object may reach the default export
through local identifiers, conditionals, and wrapper calls only when every
config-valued branch carries that same property-bearing object; another
`pageExtensions` property, assignment, spread that can supply the property, or
an unresolved or ambiguous flow fails. This proof inspects binding identity,
not spelling: a separately written array literal fails even when its strings
equal `PAGE_EXTENSIONS` exactly.

The guard then validates the shared declaration's literal syntax and imported
runtime value, validates the normally loaded configuration's own value, and
requires both arrays to be nonempty with unique extension tokens that have no
leading dot and to match in exact order and value. Equality with Next's default
extensions, an independent equal-valued literal, an environment fallback, or a
defaulting expression is not proof of the shared export dependency. An
unreadable or missing config or extension module, a load or validation error,
an absent or malformed own property, an unacceptable origin or syntax, an
unproved config binding, or any mismatch fails. There is no fallback to Next's
defaults after any attempted read.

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
has exactly one of these closed records; every listed field is required and
unlisted or mixed fields fail:

- A tool record has discriminator `tools` and a nonempty `operations` array of
  stable operation IDs, `read` or `write` modes, and exact tool assignments.
- A gap record has discriminator `gap`, a nonempty `operations` array of stable
  operation IDs and `read` or `write` modes, plus the exact positive issue
  number and issue-evidence revision reviewed for those operations.
- A permanent non-redirect exemption has discriminator `exempt`, zero
  operations, and its exact non-placeholder rationale.
- A redirect exemption has discriminator `redirect`, zero operations, an exact
  non-placeholder rationale, and a `destination` that is a different canonical
  inventory key. It cannot contain `operations`, an operation ID, a mode, a
  tool, an issue, or an evidence revision. A redirect rationale or destination
  placed in a tool, gap, or ordinary exemption record is an unknown or mixed
  field and fails.

The manifest carries the corresponding closed value: `{ "tools": [<name>...] }`,
`{ "exempt": <rationale> }`,
`{ "redirect": { "destination": <canonical-key>, "rationale": <rationale> } }`,
or `{ "gap": <positive-issue-number> }`. The manifest discriminator and value
must match the independently reviewed route record exactly.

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

Therefore an exemption cannot replace a reviewed tool or gap contract, a gap
cannot be substituted between routes, and a tool set cannot be changed without
changing reviewed policy.

Placeholder rejection is deterministic. Normalize the rationale with Unicode
NFKC, apply full Unicode default case folding, remove every Unicode format
character (`General_Category=Format`), replace each maximal run of Unicode
punctuation or whitespace with one ASCII space, and trim leading and trailing
spaces, in that order. Apply the same normalization to the deny phrases `n/a`,
`na`, `todo`, `tbd`, `later`, `future`, `pending`, `none`, `coming soon`,
`not yet`, and `not currently exposed`. Reject when the normalized rationale
equals a normalized deny phrase or begins with that complete phrase followed by
an ASCII space. Do not use raw substring matching: a deny phrase inside a
larger token does not match. This check is in addition to exact-rationale
matching.

`tools` is truthful only when every reviewed operation on the route is assigned
to a tool present in `BY_NAME` and not excluded by MCP exposure policy. A tool
descriptor with `write: false` can never satisfy a write operation. Tool names
are not inferred from source imports, descriptions, or similarly named
fragments. A route with any uncovered operation uses its reviewed gap until the
gap is fully resolved.

The two current redirect-only pages are pinned to their real canonical
destinations: `.` redirects to `events`, and `events/[slug]` redirects to
`events/[slug]/analytics`. Each must use the distinct redirect-exemption record
and must not claim list, read, or write operations. Combining either redirect
record with any operation coverage, changing either destination independently
in the manifest or reviewed binding, substituting its rationale into a tool or
gap record, or using an ordinary exemption record fails. Human review remains
responsible for verifying that a registered tool actually performs its named
operation and that redirect source still matches the pinned destination. The
guard enforces the reviewed relationship but does not discover UI behavior by
parsing route source.

## Next.js 16 route normalization

The walker inventories every `page.<extension>` and `route.<extension>` for
every configured extension. The filename is matched exactly; an extension such
as `mdx` admits `page.mdx` and `route.mdx`. Ordinary directories add literal
segments. `[id]`, `[...slug]`, and `[[...slug]]` remain literal, case-preserved
segments in the key. POSIX `/` separates keys and the organizer root key is
`.`.

Normalization follows the pinned App Router rules:

1. Prune any filesystem directory whose name starts with `_` and its entire
   subtree before any decoding. For every retained segment, replace each exact
   uppercase three-character sequence `%5F` with `_` in the inventory key; do not decode
   lowercase `%5f`. Because manifest keys are already normalized route keys,
   any manifest key containing `%5F` is noncanonical and fails rather than
   being decoded. Remove route-group segments such as `(admin)` and named
   parallel-slot segments such as `@modal` from the URL; neither consumes an
   interception level.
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

Every adapter directory read returns a closed result: either
`{ status: "complete", entries }`, produced only after the underlying listing
finishes without error, or `{ status: "incomplete", entries, error }`. The
production adapter must translate an interrupted, partial, or failed underlying
read into the incomplete result and must never expose accumulated entries as
complete.
The walker reports the path and fails on an incomplete result, including one
that carries some entries. A complete result is the walker's authoritative view
of that directory: an apparently complete listing alone cannot prove that an
unreported directory existed, so neither the guard nor its tests may claim to
detect a silent omission by an adapter that violates this contract.

Retain lexical source paths while resolving targets. Bound traversal by both a
visited `(device,inode)` or canonical-path set and explicit limits of 40
symlink hops per path and 10,000 visited entries. A cycle, exhausted bound,
empty inventory, or I/O error is a diagnostic, never a skipped subtree. These
bounds are guard constants covered by tests, not configurable escape hatches.

## Fail-closed summary

| Condition | Required result |
|---|---|
| Standalone-config environment is present; config file or shared module is missing; `configOrigin` is `default` or not `next.config.ts`; shared export is not a direct readonly literal; production config's exact binding to that export is unproved; config cannot load/validate; or configured and shared extensions differ | Fail; equality with defaults or an independent literal is not proof and defaults are never substituted |
| Manifest or reviewed policy cannot be read/parsed | Fail; report the input, not partial coverage |
| Traversal is empty, explicitly incomplete, unreadable, cyclic, over budget, or encounters an unsupported entry | Fail; never accept a vacuous inventory or entries from an incomplete read |
| Route or manifest keys are duplicate, missing, stale, noncanonical, or collide | Fail with all deterministic key diagnostics |
| Tool is unknown, denied, unregistered, wrong for the reviewed binding, or read-only for a write | Fail that route and operation |
| Exemption is free text, padded, placeholder-like, not the exact reviewed route rationale, or a redirect record has operations or a changed/noncanonical destination | Fail; exemptions never erase reviewed tools/gaps and redirects never claim operations |
| Gap issue/evidence is missing, non-open, substituted, unbound, unused, or revision-stale | Fail offline; live open-state confirmation remains a review checkpoint |
| Symlink escapes on any hop, breaks, cannot be inspected, or cycles | Fail before visiting the target |
| Route construct cannot be normalized exactly under the contract | Fail; do not guess, drop, or map it to a nearby route |

## Future architecture and red-first cases

The implementation should keep I/O at the edge:

- `loadCoverageConfig` rejects standalone input, proves the config origin,
  shared-export syntax, and exact AST symbol binding from the production config,
  loads normal Next config, and validates it against the shared extension
  export.
- `walkOrganizer(fs, roots, extensions)` uses an injected filesystem interface
  with closed complete/incomplete directory-read results and returns
  provenance-rich candidates or typed traversal errors.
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
| `__NEXT_PRIVATE_STANDALONE_CONFIG` is present as an empty string or matching JSON | Rejected before `loadConfig`; standalone input is never configuration proof |
| `next.config.ts` is missing, or load returns `configOrigin: "default"` with default `pageExtensions` | Both fail; a returned default object is not proof that repository configuration exists |
| Shared `PAGE_EXTENSIONS` is `[...] as const` with only string-literal elements | Syntax and runtime validation pass when the loaded config has the same own value and `configOrigin: "next.config.ts"` |
| Shared export uses any syntax other than the direct readonly literal, including an alias, spread, wrapper, `Object.freeze`, environment fallback, conditional, `\|\|`, `??`, or another defaulting expression whose value equals the literal or Next defaults | Syntax validation fails; runtime equality is insufficient |
| Config source contains misleading `pageExtensions` comments; config reaches its value through an alias/wrapper | Normal loaded object wins only after origin, shared-literal, and exact symbol-binding proof; matching shared value passes, mismatch or load error fails with no default fallback |
| Production config replaces its imported `PAGE_EXTENSIONS` initializer with a separately written array literal containing the exact same strings | AST symbol-binding proof fails before value comparison; equal values cannot substitute for dependency on the shared export |
| Shared literal changes | Both loaded production config and guard expectation change; an independently changed config fails |
| Configured `jsx`, `tsx`, and `mdx` | `page.*` and `route.*` for all three enter inventory; omitting each manifest key fails |
| `_private/page.tsx` and `_private/child/page.tsx` | The directory and subtree are pruned; neither produces an inventory key |
| `%5Fprivate/page.tsx` and `%5fprivate/page.tsx` | Exact keys are `_private` and `%5fprivate`, respectively; neither filesystem directory is pruned |
| `events/%5Fagenda/page.tsx`, plus manifest keys `events/_agenda` and `events/%5Fagenda` in separate cases | Exact inventory key is `events/_agenda`; the first manifest key is canonical and the second fails as noncanonical |
| Route groups, `[id]`, `[...slug]`, and `[[...slug]]` | Groups disappear and dynamic spelling is preserved exactly |
| Canonical page plus named-slot siblings | One URL key, no false collision; two sources in one slot and ordinary group aliases fail |
| `@modal/(...)organizer/(..)secret/page.tsx` | Exact key `(..)secret`; a manifest without it fails `missing route key: (..)secret` |
| `events/@modal/(...)organizer/events/(.)settings/page.tsx` | Exact key `events/(.)settings`; classifying only `events/settings` still fails missing key |
| `events/[slug]/(.)photo/(..)detail/page.tsx` beside `events/[slug]/detail/page.tsx` | Exact distinct key `events/[slug]/photo/(..)detail`; neither collapses nor collides |
| `a/(.)b/(.)c/page.tsx` and analogous repeated markers | Invalid interception failure; never inventory `a/b/c` |
| In-root link, outside link, outside bounce back in, broken link, and cycle | In-root target is followed; every other case fails before escape or omission |
| Host cannot create native symlinks | Always-run fake-filesystem cases prove all link behavior; a native integration may record the classified platform limitation but cannot turn an unexecuted assertion into a pass |
| Duplicate/stale/missing route keys and malformed discriminator shapes | Each mutation fails through the public command seam |
| Unknown/denied tool, misspelled name, or read tool substituted for a write | Exact route/operation diagnostic |
| Tool, gap, ordinary-exemption, and redirect discriminators substituted between reviewed routes | All substitutions fail even when the substituted tool, issue, rationale, or destination is otherwise valid |
| Gap issue number/URL/title/state/revision or route binding changed independently | Missing, closed, substituted, and stale evidence each fail without time or network |
| Redirect record gains a read/write operation; `.` destination changes from `events`; `events/[slug]` destination changes from `events/[slug]/analytics`; redirect rationale is placed in a tool or gap record | Every case fails through the public command seam |
| Placeholder inputs `todo\u200b`, `NA`, `n/a - add later`, and `not currently exposed: waiting` | All fail after deterministic normalization and whole-phrase boundary matching |
| Unrelated rationale `navigation is handled by the event index` | Passes placeholder screening because the `na` characters are inside a larger token, not a whole-token or prefix boundary |
| Padded exemption or redirect rationale/destination substitution | Exact reviewed exemption failure |
| Walker returns zero | Empty traversal failure; no manifest can make it green |
| Adapter reports `{ status: "incomplete", entries, error }`, including after accumulating some directory entries or encountering an underlying listing error | Typed path-specific traversal failure; no accumulated entries or manifest can make it green |
| Adapter returns an apparently complete listing that does not mention a directory | The listing alone cannot prove the directory existed; this is an adapter-contract violation, not a detectable walker omission, and no test may claim otherwise |

The four nested-interception rows are the final blocker from
`review-735j.grok.md`. Reviews 735a–735i additionally motivate the symlink-hop,
parallel-slot, loaded-config, exact-binding, redirect, issue-evidence, and
read-versus-write mutations above.

## One later implementation PR

Implementation remains blocked until this design contract receives an
independent review PASS. That design review approves only the specified config
proof, normalization rules, record schemas, failure behavior, and red-first
matrix against pinned Next.js 16.5.0. It does not approve files that this
design-only PR forbids creating, and it does not claim that route coverage or
issue evidence already exists.

After that design checkpoint, one small single-vendor implementation PR may add
the literal extension module and its `next.config.ts` binding, the manifest,
the reviewed bindings and issue-evidence records, one guard module plus thin
command, focused tests and portable fixtures, the package gate, and the short
contributor rule. Sequence it as red tests, pure seams, composition, then the
checked-in reviewed inventory. Keep one canonical implementation of
normalization and comparison; do not add a generator or a second parser that
reconstructs policy.

The implementation PR's independent review must then compare those actual
artifacts with current route source, registered and exposed tools, and live
open issues. It must fail review when a redirect is represented as tool/gap or
ordinary-exemption coverage, carries operations, or does not pin the real
destination. It must also fail when a gap lacks route-and-operation-bound issue
evidence, the issue is missing or closed, or the binding and evidence revisions
differ. Only that later review can approve the created extension, config
binding, manifest, bindings, and issue evidence.

Non-goals are MCP tools or handlers, runtime route behavior, RBAC/tiers/scopes,
schema or migrations, workflows, dependencies, secrets or configuration
variables, hosted issue lookups, deployment/repository settings, UI changes,
whole-source semantic inference, and automatic approval of coverage claims.
The later PR must still say `Refs #190`: a green structural guard proves only
that the reviewed contract is internally complete, not that every organizer
capability is truly agent-operable or that #190 is finished.
