# Organizer MCP coverage guard contract — 190-D1

**Status: design for independent review; implementation HOLD.** Refs
[#190](https://github.com/The-AIE/Conference-OS/issues/190). This document does
not implement or prove MCP coverage, and it does not close the issue.

This design-only replacement was authorized after
[#735](https://github.com/The-AIE/Conference-OS/pull/735) was closed. That PR is
historical context, not evidence needed to implement or review this contract.
The self-contained rules and acceptance matrix below are authoritative. An
independent reviewer can verify their framework basis in the checked-in
`package.json`, `package-lock.json`, the pinned Next.js 16.5.0 documentation
under `node_modules/next/dist/docs/`, and the repository paths named here.

## Boundary and exact contract

The future guard is an offline repository check. It receives these inputs and
no others:

| Input | Exact contract | Owner |
|---|---|---|
| Framework compatibility | Raw bytes of root `package.json` and `package-lock.json`; both must pin the same exact supported Next version | dependency owners |
| Extension authority | Raw bytes of future `src/lib/page-extensions.ts`: one readonly literal string array named `PAGE_EXTENSIONS`; and raw bytes of root `next.config.ts`, whose final exported object must override `pageExtensions` with that exact imported symbol | routing/configuration owners |
| Route tree | Repository-root traversal of `src/app/`; filesystem access is through an injected adapter whose directory reads explicitly report either a complete listing or an incomplete/error result | App Router route owners |
| Coverage manifest | Raw bytes of future `docs/mcp-coverage.json`: one JSON object whose keys are normalized route keys and whose values have exactly one of the `tools`, `exempt`, `redirect`, or `gap` shapes defined below | route owners |
| Reviewed bindings | Future `docs/mcp-coverage-bindings.json`, an independently written literal policy record keyed by route, plus independent issue-evidence records | MCP/route reviewers |
| Tool authority | Raw bytes of future `src/lib/mcp-tools/coverage-descriptors.ts`, the side-effect-free literal descriptor authority shared by the runtime registry and this guard; runtime list/call gates continue to enforce the matching policy in `src/lib/mcp-acl.ts` | MCP registry/ACL owners |

The future guard is deterministic, offline, and side-effect-free: it reads
bytes and filesystem metadata only. It must not import or call
`next/dist/server/config`, `loadConfig`, `next.config.ts`, either wrapper in that
file, any route module, or `src/lib/page-extensions.ts`. It must not run Git,
consult environment variables (including
`__NEXT_PRIVATE_STANDALONE_CONFIG`), load plugins, call the network, or evaluate
JavaScript or TypeScript. It parses the config, extension-authority, and
descriptor TypeScript sources with the public
compiler API already used by the repository. A parse/read/symbol-resolution
failure produces the stable diagnostic `unreadable extension authority:
<repository-relative-path>: <reason>` and a nonzero command exit; defaults are
never substituted.

`src/lib/mcp-tools/coverage-descriptors.ts` is the sole authority for every
field the guard uses: tool name, denied status, tier, write mode, minimum role,
required permission and scopes, and event-targeting/principal restrictions.
Its only executable declaration is exported readonly literal data; it may also
export types, but it has no imports, calls, spreads, computed values, or
environment reads. The guard obtains the records by AST parsing its raw bytes,
never by importing the module. The runtime registry and list/call gates must
import those same descriptor objects and attach handlers separately; they must
not restate or override a covered field. A focused static binding check proves
that attachment without loading either consumer. The guard must not import
`src/lib/mcp-tools/registry.ts`, whose current handler graph reaches database
code, or `src/lib/mcp-acl.ts`; it receives only the literal descriptor policy
and its own pure principal comparison inputs. An unknown, duplicated, or
runtime-only registry entry is not usable coverage; descriptor/consumer drift
fails rather than being repaired by loading handlers in the guard process.

`src/lib/page-extensions.ts` is the single literal authority for the effective
`pageExtensions` contract. Its only accepted declaration is an exported `const`
named `PAGE_EXTENSIONS` whose initializer is an `as const` assertion directly
around an array literal of string-literal elements. The AST-derived values must
be nonempty, unique, and contain no leading dot. Parenthesized or otherwise
wrapped expressions, spreads, identifiers, `Object.freeze`, conditionals,
environment reads, `||`, `??`, and defaulting expressions fail. Nothing imports
the module to obtain a runtime value.

The guard proves that Next receives that authority without evaluating config.
`next.config.ts` must have exactly one named `PAGE_EXTENSIONS` import whose
resolved declaration is the authority above. Its default export must resolve
through local `const` identifiers to one final object literal. That literal may
spread a base or wrapped config first, but its last property that could affect
`pageExtensions` must be the explicit shorthand or property assignment
`pageExtensions: PAGE_EXTENSIONS` bound to the imported symbol. A later spread
or property, computed property, assignment outside that final literal,
alternative export branch, unresolved flow, or separately written equal array
fails. Thus wrappers may construct the spread value during a real Next build,
but cannot replace the final literal override, and the guard never executes
them. Comments, aliases, plugin output, and environment-sensitive values are
not extension authorities.

Compatibility is explicit and upgrade-aware. The first implementation supports
exactly Next `16.5.0`; `package.json`'s dependency,
`package-lock.json`'s `packages[""].dependencies.next`, and its
`packages["node_modules/next"].version` must all be exact `16.5.0`. Missing,
ranged, different, or later values fail with `unsupported Next pageExtensions
contract: <manifest-version>/<root-lock-version>/<resolved-lock-version>`.
Supporting an upgrade requires a reviewed contract/test change against the new
checked-in Next App Router documentation before adding that exact version to
the guard. This check uses no private Next import. A missing/unreadable config
or authority, malformed literal, absent final override, unsupported version,
or ambiguous binding fails with no fallback to Next defaults.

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

Placeholder rejection is deterministic and normalization happens before any
acceptance decision. The implementation must vendor the Unicode 16.0.0
`NFKC_CF` mapping from `DerivedNormalizationProps.txt`, plus the Unicode 16.0.0
`UnicodeData.txt`, `CompositionExclusions.txt`, and `PropList.txt` data needed
for trailing NFC and the category/property decisions below. Missing, malformed,
mixed-version, or incomplete tables fail closed. It must not use Node's current
Unicode tables as an authority.

Apply the vendored `NFKC_CF` mapping per code point (identity when the property
is absent, as that file specifies), then perform the mapping's required trailing
NFC with the vendored Unicode 16.0.0 normalization data and algorithmic Hangul
rules.
Next remove every code point whose Unicode 16.0.0 general category is `Cf`
(`Format`). Replace each maximal run of code points whose Unicode 16.0.0
general category is one of `Pc`, `Pd`, `Pe`, `Pf`, `Pi`, `Po`, or `Ps`, or
whose Unicode 16.0.0 `White_Space` property is true, with one ASCII space.
Finally trim leading and trailing ASCII spaces. Apply this complete pipeline to
both rationale and deny entries. In particular, U+002F SOLIDUS is `Po`, so it
collapses to a space. `normalize("NFKC").toLowerCase()` is not a substitute:
for example, it leaves U+00DF as `ß`, while Unicode 16.0.0 `NFKC_CF` maps it to
`ss`.

Reject first when the normalized rationale is empty. This includes raw empty or
whitespace-only text, punctuation-only values such as `—` or `...`, a lone
zero-width character such as `\u200b`, and compatibility-only punctuation such
as `﹣` (U+FE63 SMALL HYPHEN-MINUS) that normalizes away, even when the reviewed
binding contains the exact same raw placeholder. Then reject only an exact
full-string match in this closed normalized deny set: `n a`, `na`, `todo`,
`tbd`, `later`, `future`, `pending`, `none`,
`coming soon`, `not yet`, `not currently exposed`, `n a add later`, and
`not currently exposed waiting`. There is no prefix or substring rejection.
Consequently reviewed explanations such as `None of this page's controls mutate
state; it renders a static help panel`, `Future-dated events only display a
read-only countdown`, `Pending invoices are displayed read-only`, `Later
sessions remain visible in the draft schedule`, `Not yet finalized sessions are
visibly labelled draft`, and `Navigation is handled by the event index` pass
placeholder screening. Exact raw-rationale binding and every other exemption
rule still apply.

The intended principal for organizer-route coverage is one event-scoped API
key with `role: "event_admin"`, the event being organized as `eventId`, and
exactly `DEFAULT_SCOPES_FOR_ROLE.event_admin`. This pins the ordinary organizer
authority instead of assuming a system-wide, Clerk-only, or specially minted
principal. `tools` is truthful only when every reviewed operation is assigned
to an authoritative coverage descriptor that all MCP list/call gates expose to
that principal:
the name is not denied; `roleCanReach("event_admin", tool.tier)` is true; the
descriptor ACL's `minRole` agrees with its tier and is no higher than
`event_admin`; `requiredPermission` is `mcp`; every `requiredScopes` entry is in
the pinned principal's scope set; and event targeting/options do not require a
system-wide or content-only principal. A `system`/`cos_admin` tool, a tool with
an extra scope such as `expenses:write`, or a `noEventTarget` system-wide tool
cannot cover an ordinary organizer route. A descriptor with `write: false`
cannot satisfy a write operation. Tool names are not inferred from imports,
descriptions, or similar fragments. Any operation without a callable compatible
tool remains a reviewed gap until fully resolved.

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

Starting at repository root, the walker traverses all of `src/app/`, not a
physical `(admin)/organizer` subtree. It inventories every
`page.<extension>` and `route.<extension>` for every configured extension. The
filename is matched exactly; an extension such as `mdx` admits `page.mdx` and
`route.mdx`. For each candidate it derives the App Router URL from the complete
path relative to `src/app` using the rules below, then keeps every URL whose
first URL segment is exactly `organizer`. It strips that segment to form the
manifest key; `/organizer` is `.`. Thus `(ops)/organizer/payouts/page.tsx` and
`@modal/(...)organizer/x/page.tsx` are in scope even though neither is below
`(admin)/organizer`. Ordinary URL directories add literal segments. `[id]`,
`[...slug]`, and `[[...slug]]` remain literal, case-preserved segments. POSIX
`/` separates keys.

Normalization follows the pinned App Router rules:

1. Prune any filesystem directory whose name starts with `_` and its entire
   subtree before any decoding. For every retained segment, replace only the
   exact uppercase escape `%5F` with `_`; lowercase `%5f` remains literal.
   Because manifest keys are already normalized route keys, a key that still
   contains exact uppercase `%5F` is noncanonical and fails rather than being
   decoded, while lowercase `%5f` is canonical. Remove route-group segments
   such as `(admin)` and named
   parallel-slot segments such as `@modal` from the URL; neither consumes an
   interception level.
2. Preserve repository-relative source provenance, including route-group and
   slot lineage, before filtering for `/organizer`. Pages in different named
   slots may share a URL and become one manifest key without a false collision.
   The implicit children slot and `@children` are the same slot, so two sources
   there conflict. Distinct canonical sources such as `(admin)/organizer/x` and
   `(ops)/organizer/x`, two exact uppercase `%5F` aliases, or
   distinct ordinary sources in one slot that derive one URL conflict and fail
   with all source paths. A physical `_private` directory remains pruned before
   decoding; the normalized key `_private` from uppercase `%5Fprivate` is not.
   A lowercase `%5fprivate` directory is also not pruned and retains the
   distinct literal key `%5fprivate`.
3. On the group/slot-normalized app path, recognize interception markers in
   Next's order: `(..)(..)`, `(.)`, `(..)`, `(...)`. Apply only the first marker.
   Later different marker-looking text stays literal. If that same marker text
   occurs again, or the first marker over-climbs, has no target, or otherwise
   cannot be modeled, fail with an invalid-interception diagnostic.
4. `(.)` starts from the intercepting route, `(..)` climbs one URL segment,
   `(..)(..)` climbs two, and `(...)` starts at the `src/app` URL root. Route
   groups and slots never consume a climb. Resolve the full target URL first;
   then apply the exact first-segment `/organizer` filter. A conclusively
   outside target is outside this guard's URL boundary; an ambiguous construct
   fails rather than disappearing.
5. A canonical page and its valid intercepting or named-slot companion may
   share the key. Two canonical sources, two sources in the same slot, a page
   and handler conflict, or any other unmodeled alias is a path collision and
   fails.

The extension and route rules are reviewable in the pinned files
`node_modules/next/dist/docs/app/api-reference/config/next-config-js/pageExtensions.md`,
`node_modules/next/dist/docs/app/getting-started/project-structure.md`,
`node_modules/next/dist/docs/app/api-reference/file-conventions/route-groups.md`,
`node_modules/next/dist/docs/app/api-reference/file-conventions/parallel-routes.md`,
`node_modules/next/dist/docs/app/api-reference/file-conventions/intercepting-routes.md`,
and `node_modules/next/dist/docs/app/api-reference/file-conventions/dynamic-routes.md`.
The first-marker rule is independently pinned to
`node_modules/next/dist/shared/lib/router/utils/interception-routes.js` without
importing a private Next module into repository code.
Exact uppercase underscore decoding and pre-decode private-directory pruning
are independently pinned to
`node_modules/next/dist/shared/lib/router/utils/app-paths.js`,
`node_modules/next/dist/server/normalizers/underscore-normalizer.js`, and
`node_modules/next/dist/build/route-discovery.js`, also without importing those
private modules.

### Filesystem containment

Resolve the `src/app` traversal root once, then inspect each entry with `lstat`
and each symlink hop with `readlink`. Follow a file or directory link only when
every hop remains beneath the resolved `src/app` root. A hop outside the root fails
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
| Package/lock Next versions are absent, ranged, mismatched, or unsupported; config or authority is missing/unreadable; shared export is not a direct readonly literal; or final config override does not bind exactly to it | Fail without executing config; equality with Next defaults or an independent literal is not proof, and defaults are never substituted |
| Descriptor authority is missing, unreadable, nonliteral, executable, or not statically shared by registry/list/call consumers | Fail without importing a consumer, handler, ACL, database, or environment-reading module |
| Manifest or reviewed policy cannot be read/parsed | Fail; report the input, not partial coverage |
| Traversal is empty, explicitly incomplete, unreadable, cyclic, over budget, or encounters an unsupported entry | Fail; never accept a vacuous inventory or entries from an incomplete read |
| Route or manifest keys are duplicate, missing, stale, noncanonical, or collide | Fail with all deterministic key diagnostics |
| Tool is unknown, denied, unregistered, wrong for the reviewed binding, above `event_admin`, requires a scope absent from the pinned principal, requires a system-wide/content-only principal, or is read-only for a write | Fail that route and operation; registration alone is never callability proof |
| Exemption is free text, padded, empty after normalization, an exact closed-set placeholder, not the exact reviewed route rationale, or a redirect record has operations or a changed/noncanonical destination | Fail; exemptions never erase reviewed tools/gaps and redirects never claim operations |
| Gap issue/evidence is missing, non-open, substituted, unbound, unused, or revision-stale | Fail offline; live open-state confirmation remains a review checkpoint |
| Symlink escapes on any hop, breaks, cannot be inspected, or cycles | Fail before visiting the target |
| Route construct cannot be normalized exactly under the contract | Fail; do not guess, drop, or map it to a nearby route |

## Future architecture and red-first cases

The implementation should keep I/O at the edge:

- `readExtensionAuthority(rawPackage, rawLock, rawConfig, rawAuthority)` parses
  bytes only, checks the supported exact Next version, and proves the literal
  plus final config override by AST symbol identity without importing any input.
- `walkAppRoutes(fs, appRoot, extensions)` uses an injected filesystem interface
  with closed complete/incomplete directory-read results and returns
  provenance-rich candidates or typed traversal errors.
- `normalizeRoute(candidate, appRoot, organizerPrefix)` is pure and implements
  the rules above.
- `parseCoverage(rawManifest, rawBindings)` is pure, duplicate-aware, and
  returns typed data only after complete schema validation.
- `validateCoverage(inventory, manifest, bindings, descriptors, principal)` is
  pure and receives the statically parsed side-effect-free descriptor
  authority, never live `BY_NAME`, ACL, or handler modules; it returns every
  deterministic policy and
  callability diagnostic.
- the command only composes these seams and sets the exit code.

Tests are written red before each seam. Mutation cases must change the real
consumer or input, not merely test a helper or search for a call-site string.

| Red-first acceptance or mutation | Required proof |
|---|---|
| The plain-Node public command runs once with `DATABASE_URL` unset and once with a production-shaped value, with a Git executable that would fail and wrapper modules that throw when imported | Inventory and diagnostics are byte-for-byte identical; no `server-only` or database-safety throw occurs because config, wrappers, handlers, registry, Git, and environment are never executed or consulted |
| Descriptor authority contains an import, call, spread, computed value, or environment read; or runtime registry/list/call attachment restates or overrides guarded metadata | AST/static-binding check fails; the command never loads a consumer or forbidden module to recover coverage |
| `next.config.ts` or authority is missing/unreadable, or only Next's default extensions remain | Stable `unreadable extension authority: <path>: <reason>` or binding diagnostic; defaults never make the guard pass |
| Manifest dependency, root lock dependency, and resolved lock package all pin `16.5.0`; one changes independently, becomes a range, or upgrades without a contract change | Exact triple passes compatibility; every mismatch or unsupported version fails with the pinned compatibility diagnostic |
| Shared `PAGE_EXTENSIONS` is `[...] as const` with only string-literal elements and the final default-export object ends in `pageExtensions: PAGE_EXTENSIONS` | Static syntax, value, and symbol-binding validation pass without importing either file |
| Shared export uses any syntax other than the direct readonly literal, including an alias, spread, wrapper, `Object.freeze`, environment fallback, conditional, `\|\|`, `??`, or another defaulting expression whose value equals the literal or Next defaults | Static validation fails; equality and defaults are insufficient |
| Final config object spreads wrapped config before its explicit authority override; then a spread/property is moved after the override or an alternative export branch is added | First form passes; each later or ambiguous source fails without executing the wrapper |
| Production config replaces imported `PAGE_EXTENSIONS` with a separately written array containing the exact same strings | AST symbol-binding proof fails; equal values cannot substitute for the authority |
| Shared literal changes without changing any guard constant | Discovered extensions change from the parsed authority; there is no duplicated runtime/default array to update |
| Configured `jsx`, `tsx`, and `mdx` | `page.*` and `route.*` for all three enter inventory; omitting each manifest key fails |
| `_private/page.tsx` and `_private/child/page.tsx` | The directory and subtree are pruned; neither produces an inventory key |
| `%5Fprivate/page.tsx` and `%5fprivate/page.tsx`, each alone | Uppercase source inventories exact key `_private`; lowercase source inventories exact key `%5fprivate`. Neither filesystem directory is pruned |
| `%5Fprivate/page.tsx` and `%5fprivate/page.tsx` together | Both distinct keys coexist without collision: `_private` and `%5fprivate` |
| `events/%5Fagenda/page.tsx`, plus manifest keys `events/_agenda` and `events/%5Fagenda` in separate cases | Exact inventory key is `events/_agenda`; literal underscore is canonical, while the uppercase escape is rejected as noncanonical |
| `events/%5fagenda/page.tsx` plus manifest key `events/%5fagenda` | Lowercase source and manifest spelling remain literal and canonical; exact inventory key is `events/%5fagenda` |
| Route groups, `[id]`, `[...slug]`, and `[[...slug]]` | Groups disappear and dynamic spelling is preserved exactly |
| `(ops)/organizer/payouts/page.tsx` outside `(admin)` | Repository-root traversal derives `/organizer/payouts`, inventories `payouts`, and a manifest without it fails |
| `@modal/(...)organizer/x/page.tsx` outside every physical organizer subtree | Root interception derives `/organizer/x`, inventories `x` with slot/interceptor provenance, and a manifest without it fails |
| Canonical page plus named-slot siblings | One URL key, no false collision; two sources in one slot and ordinary group aliases fail |
| `@modal/(...)organizer/(..)secret/page.tsx` | Exact key `(..)secret`; a manifest without it fails `missing route key: (..)secret` |
| `events/@modal/(...)organizer/events/(.)settings/page.tsx` | Exact key `events/(.)settings`; classifying only `events/settings` still fails missing key |
| `events/[slug]/(.)photo/(..)detail/page.tsx` beside `events/[slug]/detail/page.tsx` | Exact distinct key `events/[slug]/photo/(..)detail`; neither collapses nor collides |
| `a/(.)b/(.)c/page.tsx` and analogous repeated markers | Invalid interception failure; never inventory `a/b/c` |
| In-root link, outside link, outside bounce back in, broken link, and cycle | In-root target is followed; every other case fails before escape or omission |
| Host cannot create native symlinks | Always-run fake-filesystem cases prove all link behavior; a native integration may record the classified platform limitation but cannot turn an unexecuted assertion into a pass |
| Duplicate/stale/missing route keys and malformed discriminator shapes | Each mutation fails through the public command seam |
| Event-tier read tool with no extra scopes covers a reviewed read for the pinned event-admin principal | Passes registration, deny, role/minimum-role, scope, targeting, and mode checks |
| Event-tier write tool whose required scopes are all in `DEFAULT_SCOPES_FOR_ROLE.event_admin` covers a reviewed write | Passes only when the descriptor is writable and all callability checks agree |
| Unknown/denied tool, misspelled name, or read tool substituted for a write | Exact route/operation diagnostic |
| System-tier/minimum-`cos_admin` tool is assigned to an event-admin route operation | Fails role/minimum-role compatibility even when registered and not denied |
| Event-tier tool requiring `expenses:write` or another scope absent from the pinned principal | Fails required-scope compatibility even when role, registration, and mode match |
| Tool requires a system-wide `noEventTarget` or content-only principal | Fails targeting/principal compatibility for the event-scoped API-key principal |
| Tool, gap, ordinary-exemption, and redirect discriminators substituted between reviewed routes | All substitutions fail even when the substituted tool, issue, rationale, or destination is otherwise valid |
| Gap issue number/URL/title/state/revision or route binding changed independently | Missing, closed, substituted, and stale evidence each fail without time or network |
| Redirect record gains a read/write operation; `.` destination changes from `events`; `events/[slug]` destination changes from `events/[slug]/analytics`; redirect rationale is placed in a tool or gap record | Every case fails through the public command seam |
| Empty, whitespace, `—`, `...`, `\u200b`, and `﹣` (compatibility punctuation), with identical raw reviewed bindings | All normalize first to empty and fail; exact binding cannot bless an empty rationale |
| Full-pipeline fixtures `n/a`, `n/a - add later`, `not currently exposed: waiting`, and `ᴺ/ₐ` | Exact outputs are respectively `n a`, `n a add later`, `not currently exposed waiting`, and `n a`; a separate assertion proves each output is an exact member of the closed normalized deny set |
| Unicode closure fixtures U+00DF, U+0130, and U+01F0 | Exact outputs after the full pipeline are respectively `ss`, U+0069 plus U+0307, and U+01F0; the fixture also proves `normalize("NFKC").toLowerCase()` on U+00DF yields a nonconforming result |
| Rationales beginning `None of this page's controls...`, `Future-dated events...`, `Pending invoices...`, `Later sessions...`, and `Not yet finalized sessions...` | All pass placeholder screening because only exact full-string deny entries fail |
| Unrelated rationale `Navigation is handled by the event index` | Passes placeholder screening; there is no prefix or substring denial |
| Padded exemption or redirect rationale/destination substitution | Exact reviewed exemption failure |
| Walker returns zero | Empty traversal failure; no manifest can make it green |
| Adapter reports `{ status: "incomplete", entries, error }`, including after accumulating some directory entries or encountering an underlying listing error | Typed path-specific traversal failure; no accumulated entries or manifest can make it green |
| Adapter returns an apparently complete listing that does not mention a directory | The listing alone cannot prove the directory existed; this is an adapter-contract violation, not a detectable walker omission, and no test may claim otherwise |

The acceptance table is self-contained review evidence. Framework behavior is
anchored to the repository-pinned version and the Next documentation paths at
lines above; ACL behavior is anchored to `src/lib/mcp-acl.ts`, and descriptor
behavior is anchored to the future side-effect-free authority shared with the
runtime registry. The later implementation must put these cases
in focused tests and make them pass through the public command seam.

## One later implementation PR

Implementation remains blocked until this design contract receives an
independent review PASS. That design review approves only the specified config
proof, normalization rules, record schemas, failure behavior, and red-first
matrix against pinned Next.js 16.5.0. It does not approve files that this
design-only PR forbids creating, and it does not claim that route coverage or
issue evidence already exists.

After that design checkpoint, one small single-vendor implementation PR may add
the literal extension module and its `next.config.ts` binding, the
side-effect-free descriptor authority and runtime attachment proof, the manifest,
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

Non-goals are adding or changing MCP tools, handlers, ACL tiers, roles, or
scopes; runtime route behavior; schema or migrations; workflows, dependencies,
secrets or configuration variables, hosted issue lookups, deployment/repository
settings, UI changes,
whole-source semantic inference, and automatic approval of coverage claims.
The later PR must still say `Refs #190`: a green structural guard proves only
that the reviewed contract is internally complete, not that every organizer
capability is truly agent-operable or that #190 is finished.
