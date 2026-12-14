# Organizer MCP coverage guard contract — 190-D1

**Status: design for independent review; implementation HOLD.** Refs
[#190](https://github.com/The-AIE/Conference-OS/issues/190). This document does
not implement or prove MCP coverage, and it does not close #190.

This design-only replacement was authorized after
[#735](https://github.com/The-AIE/Conference-OS/pull/735) was closed. That PR is
historical context, not evidence needed to implement or review this contract.
The self-contained rules and acceptance matrix below are authoritative.

## Boundary and exact inputs

The future guard is a deterministic, offline repository check. It receives
these inputs and no others:

| Input | Exact repository authority | Owner |
|---|---|---|
| Framework compatibility | Raw bytes of root `package.json`, `package-lock.json`, and future checked-in `docs/design/fixtures/mcp-coverage/next-16.5.0.json`; all identify the same supported exact Next version | dependency owners |
| Unicode normalization evidence | Raw bytes of future checked-in Unicode 16.0.0 files under `docs/design/fixtures/mcp-coverage/unicode-16.0.0/`: `DerivedNormalizationProps.txt`, `UnicodeData.txt`, `CompositionExclusions.txt`, and `PropList.txt` | normalization reviewers |
| Extension/config authority | Raw bytes of future `src/lib/page-extensions.ts` and root `next.config.ts` | routing/configuration owners |
| Route tree | Complete repository-root traversal of `src/app/` through the closed filesystem adapter below | App Router route owners |
| Coverage manifest | Raw bytes of future `docs/mcp-coverage.json` | route owners |
| Reviewed bindings | Raw bytes of future `docs/mcp-coverage-bindings.json` | MCP/route reviewers |
| Issue evidence | Raw bytes of future `docs/mcp-coverage-issue-evidence.json` | issue-evidence reviewers |
| Descriptor/ACL authority | Raw bytes of future `src/lib/mcp-tools/coverage-descriptors.ts` and current `src/lib/mcp-acl.ts` | MCP registry/ACL owners |
| MCP consumer authority | Raw bytes of current `src/lib/mcp-server.ts` and `src/lib/mcp-tools/registry.ts` | MCP registry/server owners |

The guard reads bytes and filesystem metadata only. It must not import or call
`next/dist/server/config`, `loadConfig`, `next.config.ts`, either config wrapper,
any route module, `src/lib/page-extensions.ts`, `src/lib/mcp-acl.ts`, either
MCP consumer module, any other MCP module, or a future evidence file. It may
AST-parse the four exact MCP authority/consumer files above as raw bytes, but
must not import or execute them. It must not run Git, consult environment
variables (including `__NEXT_PRIVATE_STANDALONE_CONFIG`), load plugins, call the
network, or evaluate JavaScript or TypeScript. It parses TypeScript with the
public compiler API already used by the repository.

Read, parse, closed-schema, and static-binding failures use only their own
stable authority-specific prefix and exit nonzero:

- `unreadable extension authority: src/lib/page-extensions.ts: <reason>`;
- `unreadable Next config authority: next.config.ts: <reason>`;
- `unreadable root package authority: package.json: <reason>`;
- `unreadable root lock authority: package-lock.json: <reason>`;
- `unreadable descriptor authority: src/lib/mcp-tools/coverage-descriptors.ts: <reason>`;
- `unreadable ACL authority: src/lib/mcp-acl.ts: <reason>`;
- `unreadable MCP server consumer authority: src/lib/mcp-server.ts: <reason>`;
- `unreadable MCP registry consumer authority: src/lib/mcp-tools/registry.ts: <reason>`;
- `unreadable coverage manifest: docs/mcp-coverage.json: <reason>`;
- `unreadable reviewed bindings: docs/mcp-coverage-bindings.json: <reason>`;
- `unreadable issue evidence: docs/mcp-coverage-issue-evidence.json: <reason>`;
- `unreadable framework evidence: docs/design/fixtures/mcp-coverage/next-16.5.0.json: <reason>`;
- `unreadable Unicode evidence: docs/design/fixtures/mcp-coverage/unicode-16.0.0: <reason>`.

A descriptor syntax failure never reports `unreadable extension authority`,
and a Next config failure never reports a descriptor diagnostic. Defaults are
never substituted.

The pure result is `{ inventory, diagnostics }`. `inventory` is a
code-unit-sorted list of normalized route keys with source provenance;
`diagnostics` is a code-unit-sorted list of stable, path-specific errors. A
thin command exits zero only when diagnostics are empty. It writes nothing,
rewrites no manifest, calls no network, and grants no MCP access.

## Extension authority and wrapper-safe config composition

`src/lib/page-extensions.ts` is the single literal source for effective
`pageExtensions`. Its only executable declaration is an exported `const` named
`PAGE_EXTENSIONS`, initialized by exactly `Object.freeze([<string literals>])`
with no type assertion or annotation. `Object` and `freeze` must be the
unshadowed globals and the call must have exactly that one direct array-literal
argument. The array and values are nonempty, values are unique, and no value
has a leading dot. Parentheses around the call or array, spreads, identifiers,
other calls or properties, conditionals, environment reads, `||`, `??`, and
other defaulting expressions fail. Any reassignment, indexed write, mutating
method call, alias used to mutate the array, or other executable statement in
the authority fails. The guard never imports the module.

The required authority is immutable both in its inferred TypeScript type and
at runtime. The exact mutable copy is made only at the Next config boundary, so
it is type-correct under the repository's `strict: true` configuration and
Next 16.5.0's mutable `NextConfig.pageExtensions?: string[]`:

```ts
export const PAGE_EXTENSIONS = Object.freeze(["js", "jsx", "ts", "tsx"]);
```

`next.config.ts` must contain exactly this one named import for the symbol:

```ts
import { PAGE_EXTENSIONS } from "./src/lib/page-extensions";
```

Exactly one `pageExtensions` assignment is permitted. The base `NextConfig`
object literal must have the direct property
`pageExtensions: [...PAGE_EXTENSIONS]`, using the bound import and an otherwise
empty array literal. That spread is the one exact mutable boundary copy. There
may be no alias,
shorthand, second property, mutation, computed property, spread-supplied value,
post-wrapper override, or separately written equal array. The guard rejects a
same-named import from any other module and any local shadow of the import.

Wrapper composition is closed to the repository's exact export chain. The file
must import unaliased `withSentryConfig` from `@sentry/nextjs/config` and
unaliased `withBotId` from `botid/next/config`. Exactly one local `const`
identifier is initialized by the base `NextConfig` object literal containing
`pageExtensions: [...PAGE_EXTENSIONS]`. A second local `const` is initialized by
the repository's Sentry-first conditional: the true branch is
`withSentryConfig(baseIdentifier, optionsObject)` and the false branch is that
same base identifier. A third local `const` is initialized by
`withBotId(sentryIdentifier)`, and the default export is exactly that third
identifier.

Authority tracing covers syntax capable of supplying, overriding, or mutating
`pageExtensions` and every use of the two protected bindings: the base config
identifier and `PAGE_EXTENSIONS`. In the base object, the one direct authority
property may be followed by ordinary named properties, including the
repository's `env`, `images`, `redirects`, and `headers`. Nested calls,
conditionals, and spreads remain accepted when they reference neither protected
binding. A direct
`pageExtensions` method/getter/setter, computed property whose name is not
statically disjoint, or base-object spread whose source is not a directly
inspectable object literal proven to contain no `pageExtensions` authority is
capable of supplying or overriding the authority and fails. A direct base-level
spread with `pageExtensions`, any later assignment or mutating alias write to
that property, `Object.assign` into the base or a wrapper result, clone or
reconstruction of a traced chain value, and a spread of a wrapper result fail.

After binding resolution, any call argument, method-call receiver, or alias
initializer/reference that is or contains the base config identifier or
`PAGE_EXTENSIONS` fails `unreadable Next config authority`, except the one exact
`withSentryConfig(baseIdentifier, optionsObject)` call and the one exact
`withBotId(sentryIdentifier)` call required above. The required direct
`pageExtensions: [...PAGE_EXTENSIONS]` property and the false conditional
branch's direct base identifier are not aliases or calls and remain the only
other accepted protected-binding references. Therefore both top-level
`poison(nextConfig)` and the same call nested inside `headers()` fail before the
export chain can be accepted. Calls such as `buildSecurityHeaders()` and
`applyPrismaClientAlias(config, isServer)` pass because their arguments and
receivers do not resolve to either protected binding.

Only the three values on the export dataflow are traced as composition. On that
dataflow, any other callee, reversed or repeated wrapper, skipped prior
identifier, Promise input, `await`, alternate export, or unresolved flow fails
`unreadable Next config authority`. Unrelated declarations and calls remain
outside that flow only when they do not reference either protected binding. In
particular, a local helper such as `drop(baseIdentifier)` is both forbidden
protected-binding use and not wrapper authority. The guard proves only the
exact AST chain and bound import identities without calling either wrapper; it
makes no general claim that arbitrary calls or either wrapper preserve object,
function, or Promise inputs. Comments, plugin output, and environment-sensitive
settings are not extension authorities and are never executed.

The focused static-config fixtures pin these distinctions. Both negative
fixtures retain the otherwise valid exact Sentry-then-BotID chain. This
top-level protected-binding call fails:

```ts
poison(nextConfig);
const sentryWrappedConfig = sentryDsn
  ? withSentryConfig(nextConfig, options)
  : nextConfig;
const exportedConfig = withBotId(sentryWrappedConfig);
export default exportedConfig;
```

This nested protected-binding call also fails:

```ts
const nextConfig: NextConfig = {
  pageExtensions: [...PAGE_EXTENSIONS],
  async headers() {
    poison(nextConfig);
    return [];
  },
};
const sentryWrappedConfig = sentryDsn
  ? withSentryConfig(nextConfig, options)
  : nextConfig;
const exportedConfig = withBotId(sentryWrappedConfig);
export default exportedConfig;
```

The positive real-shaped fixture includes the repository's safe nested call
forms, conditional and array spreads, and all four later named properties; none
passes either protected binding to a call:

```ts
const nextConfig: NextConfig = {
  pageExtensions: [...PAGE_EXTENSIONS],
  webpack: (config, { isServer }) => {
    applyPrismaClientAlias(config, isServer);
    return config;
  },
  env: { ...(sentryDsn ? { NEXT_PUBLIC_SENTRY_DSN: sentryDsn } : {}) },
  images: { remotePatterns: [...defaults, ...(assetHost ? [assetHost] : [])] },
  async redirects() {
    return [...legacyRedirects];
  },
  async headers() {
    const security = buildSecurityHeaders();
    return [{ source: "/:path*", headers: [...security, ...stagingRobots] }];
  },
};
const sentryWrappedConfig = sentryDsn
  ? withSentryConfig(nextConfig, options)
  : nextConfig;
const exportedConfig = withBotId(sentryWrappedConfig);
export default exportedConfig;
```

The first implementation supports exactly Next `16.5.0`. The root-package
dependency version in `package.json`, `package-lock.json`'s
`packages[""].dependencies.next`, the
`packages["node_modules/next"].version`, and framework evidence `nextVersion`
must all equal `16.5.0`. Missing, ranged, different, or later values fail:

`unsupported Next pageExtensions contract: <root-package-dependency-version>/<root-lock-dependency-version>/<resolved-lock-package-version>/<evidence-version>`

Framework evidence `packageIntegrity` must equal the exact nonempty string at
`package-lock.json`'s `packages["node_modules/next"].integrity`, the resolved
Next package entry, independent of version equality. A missing or different
value fails
`unsupported Next package integrity: <resolved-lock-package-integrity>/<evidence-package-integrity>`.

## Checked-in Next framework evidence

Framework behavior is reproducible without `node_modules`. The later
implementation must add
`docs/design/fixtures/mcp-coverage/next-16.5.0.json` with this closed schema:

```json
{
  "schemaVersion": 1,
  "nextVersion": "16.5.0",
  "packageIntegrity": "<exact package-lock integrity>",
  "excerpts": [
    {
      "id": "<closed ID listed below>",
      "sourcePath": "<path inside the Next package>",
      "excerpt": "<exact pinned text>"
    }
  ],
  "cases": {
    "uppercaseUnderscoreEscape": "%5F -> _; %5f remains literal",
    "privateDirectoryOrder": "prune a raw leading-underscore directory before decoding",
    "interceptionMarkerOrder": ["(..)(..)", "(.)", "(..)", "(...)"] ,
    "interceptionSplit": "select and validate the first marker on the raw app path by segment/order, split the complete raw path on that marker substring with limit 2, resolve the target, then app-path-normalize groups and slots across the entire resolved target"
  }
}
```

No unknown or missing field is allowed. `excerpts` is code-unit sorted by `id`
and contains exactly these IDs and package paths:

| ID | Package path | Exact behavior excerpt must include |
|---|---|---|
| `dynamic-routes` | `dist/docs/app/api-reference/file-conventions/dynamic-routes.md` | bracket, catch-all, and optional-catch-all spelling |
| `interception-doc` | `dist/docs/app/api-reference/file-conventions/intercepting-routes.md` | meanings of `(.)`, `(..)`, `(..)(..)`, and `(...)` |
| `interception-parser` | `dist/shared/lib/router/utils/interception-routes.js` | marker order, segment `startsWith` selection, and `path.split(marker, 2)` |
| `page-extensions` | `dist/docs/app/api-reference/config/next-config-js/pageExtensions.md` | configured page extension behavior |
| `parallel-routes` | `dist/docs/app/api-reference/file-conventions/parallel-routes.md` | named slot and implicit `children` behavior |
| `route-discovery` | `dist/build/route-discovery.js` | raw private-directory pruning behavior |
| `route-groups` | `dist/docs/app/api-reference/file-conventions/route-groups.md` | route groups omitted from URL paths |
| `underscore-normalizer` | `dist/server/normalizers/underscore-normalizer.js` | exact uppercase `%5F` decoding |

Each excerpt is at most 64 KiB of UTF-8 and the complete framework fixture is
at most 256 KiB; size is checked before JSON parsing or text comparison. These
constants are not configurable.

The fixture is review evidence and a test oracle, not executable code. The
implementation test suite must pin its literal `cases` values and exercise each
excerpt-backed behavior through the public command. The guard validates the
closed schema, exact version/integrity binding, IDs, package paths, literal
excerpts, literal cases, and the existing per-excerpt and total fixture byte
caps; it does not read package files at runtime. No hash derived from the
adjacent editable excerpt is stored: such a self-hash would add no independent
authority and could be recomputed after changing the text.

Package integrity is the independent upstream binding. The mandatory
dependency-review checkpoint obtains the package artifact whose exact integrity
is recorded in `package-lock.json` and `packageIntegrity`, extracts each
`sourcePath`, and byte-compares the checked-in excerpt with the reviewed source
range before approving the fixture. The offline guard proves that the reviewed
package/version/integrity tuple has not drifted; it does not claim to reproduce
that artifact comparison without package bytes.

To support a Next upgrade, dependency owners must obtain the exact reviewed
package artifact identified by the new lock integrity, copy only the required
bounded excerpts into a new version-named fixture, independently byte-compare
every excerpt with that exact artifact, preserve upstream license
notices and add/update `NOTICE` as required,
then update this contract and red-first cases in the same reviewed change.
Reviewers compare the new checked-in excerpts to that exact artifact and
approve any discovery, underscore, slot/group, dynamic-route, or interception
semantic change before the guard accepts the version. Merely running `npm ci`
or linking to online documentation is not upgrade evidence.

## Descriptor and repository ACL authority

`src/lib/mcp-tools/coverage-descriptors.ts` is the sole, closed descriptor
authority for tool name, declared denied status, tier, write mode, minimum
role, required permission and scopes, and event-targeting/principal
restrictions. Its one executable declaration is the exported readonly
`MCP_COVERAGE_DESCRIPTORS`, initialized by exact unshadowed
`Object.freeze({ ... })` around an object keyed by exact tool name. Each direct
value is itself an exact `Object.freeze({ ... })` closed descriptor object;
each array field is an exact frozen direct literal, and no other nested value
is permitted. The module may export types but has no imports, other calls,
spreads, computed values, environment reads, or second data declaration. This
deep bounded shape is immutable at runtime as well as readonly in TypeScript,
so an imported handler cannot mutate authority before attachment. The guard
AST-parses these raw bytes and derives the complete descriptor-name set and
every covered field from this object alone.

The registry may continue importing handlers from existing modules, but its
descriptor input is closed: it must have exactly one bound descriptor import,
`MCP_COVERAGE_DESCRIPTORS` from that authority, and attach each of its entries
exactly once to one handler. Any descriptor-valued import, spread, local
descriptor literal, descriptor factory result, or registry entry not bound to
that authority is an unlisted contributor and fails `unreadable MCP registry
consumer authority`. Conversely every authority descriptor must be attached
once. The server's list and call lookups must consume the registry attachments
and may not add another descriptor source.

Import and export closure is part of that proof. In `src/lib/mcp-server.ts`,
static named imports are allowed only from `./mcp-acl`,
`./mcp-tools/_shared`, `./mcp-tools/registry`, `./mcp-tools/receipt`, and
`./mcp-tools/errors`. In `src/lib/mcp-tools/registry.ts`, static named imports
are allowed only from `../mcp-acl`, the sole descriptor authority
`./coverage-descriptors`, `./_shared`, and these current handler-bearing module
specifiers: `../mcp-crm`, `../mcp-expenses`, `../mcp-policies`, `../mcp-karma`,
`../mcp-design`, `../mcp-install-updates`, `./site-footer`, `./venues`,
`./site-announcement`, `./handlers`, `./upload-event-image`,
`./session-speaker-tools`, `./read-registry`, and `./projects`. Adding a module
specifier requires changing this reviewed contract. A side-effect, default,
namespace, dynamic `import()`, or `require()` import in either consumer fails
that file's consumer-authority diagnostic. Every non-type registry import is
bound and used only in the statically inspected attachment construction,
descriptor-independent definition construction, or a handler position; an
imported binding cannot be spread or used as a descriptor or attachment.

No mutable descriptor, attachment collection, registry array, object, or map
may be exported. The `BY_NAME.get(toolName)` spelling used by the server may be
preserved only through a frozen exported lookup facade with no `set`, `delete`,
`clear`, mutable iterator, or exposed backing collection. Its private backing
lookup is initialized exactly once from the verified attachments, never
referenced after initialization by mutation syntax, and each returned
attachment is frozen before insertion. In particular, `export const BY_NAME =
new Map(...)` is unsupported. These restrictions mean an allowlisted handler
module can supply a handler function but cannot register, replace, or mutate a
descriptor through an import cycle. Thus added tools, removed descriptors, and
changes to tier, scopes, `noEventTarget`, principal restriction, or other
covered fields are visible from the bounded closed inputs without loading a
handler.
No runtime MCP tool must be rewritten in this design-only PR; these are
requirements for the later implementation.

Callability is also bound to repository authority in `src/lib/mcp-acl.ts`. The
guard reads its raw bytes and accepts only these current AST shapes:

- `MCP_TOOL_DENYLIST`: direct `as const` array of unique string literals;
- `DEFAULT_SCOPES_FOR_ROLE`: direct object literal whose `event_admin` member
  is a direct array of unique string literals;
- `CAP_RANK`: closed `read`/`speaker`/`event`/`system` numeric-literal object;
- `ROLE_RANK`: closed `speaker_admin`/`event_admin`/`cos_admin` object whose
  values directly reference `CAP_RANK` properties;
- `roleRank`, `roleCanReach`, `minRoleForTier`, `isDeniedMcpTool`,
  `authorizeToolCall`, `principalHasScopes`, and `canUseSiteContentTool`: exact
  current function-body AST matches, including the named calls and element
  accesses below and the fail-closed controls described after it:

```ts
function roleRank(role: McpRole | null): number {
  return role ? ROLE_RANK[role] : CAP_RANK.read;
}

export function roleCanReach(role: McpRole | null, tier: McpToolTier): boolean {
  return roleRank(role) >= CAP_RANK[tier];
}

function minRoleForTier(tier: McpToolTier): McpMinRole {
  if (tier === "system") return "cos_admin";
  if (tier === "event") return "event_admin";
  if (tier === "speaker") return "speaker_admin";
  return "read_only";
}
```

The parser matches only those named data declarations and seven function
bodies, then interprets their literals, `CAP_RANK`/`ROLE_RANK` references,
`ROLE_RANK[role]` and `CAP_RANK[tier]` element accesses, and the named
`roleRank(role)` call without executing the module. Alias, call, spread, or
computed-property bans apply to deviations in those selected declarations and
bodies; the two specified element accesses and one specified call are required,
not deviations. Duplicate keys, missing/extra members, an equivalent rewritten
`if`, changed reachability control flow, or any other unsupported selected
syntax fails `unreadable ACL authority`. For the four enforcement functions it
also requires: denylist membership is returned by `isDeniedMcpTool`;
`authorizeToolCall` calls `roleCanReach`, rejects event-scoped principals for
`noEventTarget`, rejects cross-event targets, and requires a target for an
ordinary system-wide speaker/event principal; `principalHasScopes` treats a
missing principal scope list as empty and requires every declared scope; and
`canUseSiteContentTool` requires a nonempty declared scope, a system-wide
principal, event-tier reachability, and `principalHasScopes`. Replacing any of
those decisions with an unconditional success or dropping a target comparison
is unsupported selected syntax, even if call sites remain unchanged. Imports and unrelated declarations,
including the unrelated `SITE_ADMIN_ROLE` import, are ignored rather than
evaluated.

The unmodified authority therefore derives that `event_admin` reaches the
`event` threshold (above `read` and `speaker`) but not `system`, and that its
default scope set includes `checkin:write`.

Effective denial is descriptor `denied: true` OR exact name membership in raw
`MCP_TOOL_DENYLIST`. Descriptor `denied: false` cannot override the denylist.
The static consumer proof AST-parses only the raw bytes of
`src/lib/mcp-server.ts` and `src/lib/mcp-tools/registry.ts` named in the closed
input table. It requires `toolsForPrincipal` to use this exact bound predicate,
including grouping and short-circuit operators:

```ts
!isDeniedMcpTool(t.def.name) &&
  (roleCanReach(ctx.role, t.tier) ||
    canUseSiteContentTool(ctx, t.siteContentScope))
```

The call proof requires the repository's exact site-content exception and
authorization arguments:

```ts
const asSiteContent =
  tool.tier === "system" && canUseSiteContentTool(ctx, tool.siteContentScope);
const authz = authorizeToolCall(
  asSiteContent ? "event" : tool.tier,
  ctx,
  targetEventId,
  { noEventTarget: asSiteContent || tool.noEventTarget === true }
);
```

The proof also requires `tools/call` to reject the bound
`isDeniedMcpTool` result, reject a failed `authorizeToolCall` result before
dispatch, pass the exact requested event target, and pass exact required scopes
to `principalHasScopes` and reject false. An unconditional tier of `"event"`,
`"read"`, or `tool.tier`; unconditional `noEventTarget: true`; or
`noEventTarget: tool.noEventTarget` without the site-content exception fails
`unreadable MCP server consumer authority`. Replacing the list predicate's
legal `roleCanReach(...) || canUseSiteContentTool(...)` combination with `&&`,
`|| true`, a reordered widening, or another expression fails `unreadable MCP
registry consumer authority`. Denylist, scope, event-target, content-only, and
site-content checks remain independently mandatory. Both
paths consume registry entries attached to the exact shared descriptors by
bound import identity. A copied descriptor literal, locally shadowed helper,
missing list or call check, discarded result, changed argument, or
registry-only attachment fails with the affected consumer's authority-specific diagnostic.
The proof does not inspect any handler file or unrelated MCP module and does
not import the server, registry, handler, ACL, database, or environment-reading
module. Its closed-world conclusion depends on the import/export restrictions
above, not on an assertion about uninspected module behavior.

The intended principal is one event-scoped API key with role `event_admin`, an
`eventId`, principal type `API_KEY`, and scopes exactly equal to parsed
`DEFAULT_SCOPES_FOR_ROLE.event_admin`. A reviewed operation has truthful tool
coverage only when every assigned descriptor:

- is registered and attached at both list and call gates;
- is not effectively denied;
- has a tier reachable by parsed `roleCanReach("event_admin", tier)`;
- has the parsed minimum role for its tier and no higher role requirement;
- requires permission `mcp` and only scopes in the parsed principal set;
- accepts an event-scoped API-key principal and the principal's event target;
- is writable when the operation mode is `write`.

A system/cos-admin tool, an event tool needing a removed or extra scope such as
`expenses:write`, a `noEventTarget` system-wide tool, or a content-only Clerk
tool cannot cover an ordinary organizer route. Any operation without a
callable compatible tool remains a reviewed gap.

## Manifest, reviewed bindings, and issue evidence

All JSON parsers preserve source keys long enough to reject duplicates before
ordinary object semantics can discard them. Unknown fields or wrapper keys,
wrong container types, null, mixed discriminators, empty tool sets, duplicate
tools, padded rationales, and nonpositive/noninteger issues fail.

`docs/mcp-coverage.json` is only the route inventory manifest and has the exact
closed shape `{ "schemaVersion": 1, "routes": [<canonical-key>...] }`. Its
`routes` array is nonempty, unique, and code-unit sorted; it contains no
coverage discriminator or value. Inventory canonical keys and manifest route
keys must be equal after route normalization. A missing, stale, duplicate,
noncanonical, or colliding key fails with all available source provenance.

`docs/mcp-coverage-bindings.json` is the sole authoritative representation of
coverage policy and has the exact closed shape
`{ "schemaVersion": 1, "bindings": { <canonical-key>: <record> } }`.
Binding keys are nonempty and code-unit sorted. Each route has exactly one
closed record:

- `tools`: a discriminator, nonempty operations with stable operation ID,
  `read`/`write` mode, and exact tool assignments;
- `gap`: a discriminator, nonempty operations with stable operation ID and
  mode, plus exact positive `issue` and positive `evidenceRevision`;
- `exempt`: a discriminator, zero operations, and an exact rationale object
  `{ "route": <same canonical binding key>, "text": <reviewed text> }`;
- `redirect`: a discriminator, zero operations, an exact non-placeholder
  rationale object of that same shape, and a different canonical inventory
  `destination`.

Redirect fields in another discriminator, or operation/tool/issue/revision
fields in a redirect, are unknown and fail. The deterministic join is by exact
canonical key only: reject duplicate manifest routes or binding keys before
joining, then require exactly one binding for every manifest key and no extra
binding key. Case, Unicode, decoded, or redirect-destination aliases never join.
This catches missing, extra, duplicate, and normalization-collision state
without manually copying a discriminator or value into the manifest.

`docs/mcp-coverage-issue-evidence.json` is independent of both files and has
exactly this closed shape:

```json
{
  "schemaVersion": 1,
  "issues": {
    "190": {
      "number": 190,
      "state": "OPEN",
      "revision": 1,
      "coverage": {
        "events": ["event.list"]
      }
    }
  }
}
```

Issue keys are canonical positive base-10 integers without leading zeroes,
code-unit sorted, and equal their record's `number`. Records contain only
`number`, literal `OPEN` state, positive integer `revision`, and nonempty
`coverage`. Coverage keys are canonical route keys in code-unit order; each
value is a nonempty, unique, code-unit-sorted array of stable operation IDs.
Every gap route/operation appears in exactly one matching issue record, every
evidence coverage entry is used, and binding `evidenceRevision` exactly equals
that record's revision.

The canonical issue URL is not stored or fetched. It is derived only as
`https://github.com/The-AIE/Conference-OS/issues/<number>` from the contract's
fixed owner/repository and validated positive number. `title` and `url` are not
schema fields; adding either is an unknown-field failure. Title accuracy and
live open state remain review checkpoints, not offline guard claims.

The guard checks only positive revision and exact binding equality. It does not
claim monotonicity from one snapshot and may not run Git. At each evidence
change, the independent checkpoint compares repository history, rejects a
lowered or reused revision, opens the canonical URL, verifies current title and
OPEN state, and confirms route/operation scope. Updating both binding and
evidence to the same reused revision can pass the offline equality check but
must fail that checkpoint.

Thus exemptions cannot replace reviewed tools/gaps, gaps cannot move between
routes, and tool sets cannot change without changing reviewed policy.

Redirect bindings form a directed graph over exact binding keys. Starting from
every redirect, follow `destination` for at most the number of binding records.
Every path must reach a non-redirect terminal record whose discriminator is
`tools`, reviewed `exempt`, or open `gap`. A self-link, missing target, repeated
key (including A -> B -> A and any longer cycle), or exhaustion without a
terminal fails with the full traversed path. Redirect rationale and zero-
operation requirements apply at every hop; terminal policy is validated
normally, so a chain cannot erase an uncallable tool or invalid gap.

Two redirect-only pages have pinned canonical destinations: `.` redirects to
`events`, and `events/[slug]` redirects to `events/[slug]/analytics`. Each uses
a distinct redirect record with no operations and its graph path must terminate
under the rule above. Changing either destination, combining a redirect with
operation coverage, substituting its rationale into another discriminator,
using an ordinary exemption at the redirecting route, or creating a
nonterminal chain fails. Human review
still verifies that route source performs the pinned redirect.

## Rationale normalization and placeholder rejection

The binding file is the one policy source for rationale text; there is no
second rationale fixture, hash, or implied comparison with reviewer memory.
"Raw rationale" means the JSON-decoded code-unit sequence in the exact
`rationale.text` value, before the Unicode pipeline below. It is accepted only
when it contains no unpaired surrogate, CR, LF, or tab; equals its ECMAScript
`trim()` result; is nonempty; and its embedded `rationale.route` is a canonical
key byte-for-byte equal to the containing binding key. Normalization is used
only for the empty/placeholder tests below and never replaces stored text or
creates a second serialized form.

Failures are deterministic:

- non-object, missing/extra field, or non-string member: `unreadable reviewed bindings: docs/mcp-coverage-bindings.json: malformed rationale <key>`;
- empty raw or normalized text: `invalid exemption rationale <key>: empty`;
- CR, LF, tab, or unpaired surrogate: `invalid exemption rationale <key>: control or unpaired surrogate`;
- surrounding padding: `invalid exemption rationale <key>: padded`;
- deny-set or bounded-family match: `invalid exemption rationale <key>: placeholder`;
- unequal embedded key: `invalid exemption rationale <key>: route mismatch: <route>/<key>`.

The redirect discriminator substitutes `redirect` for `exemption` in every
semantic diagnostic above. These structural rules make a rationale copied to
a different route fail without inventing an independent policy authority.

Raw stored-text validation always precedes normalization. After the structural
shape check, perform these checks in order: require the embedded route to equal
the containing canonical key; reject an unpaired surrogate, CR, LF, or tab with
the stable control diagnostic; require `text === text.trim()`; and require raw
text to be nonempty. A normalizer is never called before all those checks pass.
Only then may normalization decide empty output and placeholder membership.

The implementation reads
only the four checked-in Unicode 16.0.0 evidence files named in the input table.
It vendors `NFKC_CF` mappings from `DerivedNormalizationProps.txt`, plus
`UnicodeData.txt`, `CompositionExclusions.txt`, and `PropList.txt` data needed
for trailing NFC, category, and property decisions.
Missing, malformed, mixed-version, or incomplete tables fail closed. Node's
current Unicode tables are not an authority.

Apply the vendored `NFKC_CF` mapping per code point (identity where absent),
then the mapping's required trailing NFC using vendored data and algorithmic
Hangul rules. Remove each Unicode 16.0.0 general-category `Cf` code point.
Replace each maximal run of code points whose category is punctuation
(`Pc`, `Pd`, `Pe`, `Pf`, `Pi`, `Po`, `Ps`) or symbol (`Sc`, `Sk`, `Sm`, `So`),
or whose Unicode 16.0.0 `White_Space` property is true, with one ASCII space.
Finally trim leading/trailing ASCII spaces. Apply the complete pipeline to
rationales and deny entries.

After raw validation, reject first when the normalized result is empty. Raw
empty text has already failed `empty`, and raw surrounding whitespace has
already failed `padded`; this normalized class includes punctuation-only `—`
and `...`, lone `\u200b`, compatibility
punctuation `﹣`, symbol-only `~`, `+`, `|`, `^`, `=`, `$`, `☃`, and mixed
punctuation/symbol `-->`; every listed value normalizes exactly to `""` and
belongs to the empty-output rejection class. Raw non-placeholder text cannot
bless an empty normalized result. Unicode 16.0.0 `NFKC_CF` instead maps
compatibility symbols
U+2122 TRADE MARK SIGN `™` to `tm` and U+2120 SERVICE MARK `℠` to `sm` before
the symbol-removal step; those letter images survive the complete pipeline.

Then reject an exact full-string member of this closed normalized deny set:
`n a`, `na`, `todo`, `tbd`, `later`, `future`, `pending`, `none`, `coming soon`,
`not yet`, `not currently exposed`, `n a add later`,
`not currently exposed waiting`, `tm`, and `sm`. Also reject these two bounded
normalized placeholder families:

- a result of at most five tokens whose first token is `todo` or `tbd` and
  whose remaining tokens, if any, are all in the closed filler set `add`,
  `fix`, `future`, `here`, `implement`, `later`, `pending`, `soon`, `this`,
  `up`, `wire`;
- `n a` or `na` followed by exactly one of `add later`, `for now`, `later`,
  `not yet`, or `pending`.

No other prefix or substring rejection is permitted. Thus `TBD - later`,
`TODO: wire up`, and `n/a for now` normalize to `tbd later`, `todo wire up`,
and `n a for now` and fail, while a substantive explanation containing a token
outside the closed filler grammar does not match merely because it begins with
`todo` or `tbd`. The exact `tm` and `sm` entries reject trademark-only and
service-mark-only rationales after their nonempty compatibility mappings.

Full-pipeline outputs are pinned: `n/a` -> `n a`; `n/a - add later` ->
`n a add later`; `not currently exposed: waiting` ->
`not currently exposed waiting`; and `ᴺ/ₐ` -> `n a`. Each output is asserted
to be an exact deny-set member. Unicode closure outputs are U+00DF -> `ss`,
U+0130 -> U+0069 U+0307, and U+01F0 -> U+01F0. In particular,
`normalize("NFKC").toLowerCase()` leaves U+00DF as `ß` and is nonconforming.

Longer explanations such as `None of this page's controls mutate state; renders
static help panel`, `Future-dated events only display read-only countdown`,
`Pending invoices are displayed read-only`, `Later sessions remain visible in
draft schedule`, `Not yet finalized sessions visibly labelled draft`, and
`Navigation is handled by event index` pass placeholder screening. So does
`TODO label is shown because provider status is unavailable`: after
normalization it contains tokens outside the bounded filler set and is a
substantive rationale, not a placeholder-family match. Every structural
exemption rule still applies.

## Next.js 16 route normalization

The walker traverses all of `src/app/`, not only physical
`(admin)/organizer`. It inventories every exact `page.<extension>` and
`route.<extension>` for configured extensions. Extension `mdx`, for example,
admits both `page.mdx` and `route.mdx`. It derives the complete App Router URL,
then keeps URLs whose first segment is exactly `organizer`. The leading segment
is stripped for manifest keys; `/organizer` becomes `.`.

Every fixture path in this contract and acceptance matrix is explicitly
relative to `src/app/`. Organizer keys shown are after removing the leading
`organizer` URL segment.

Normalization follows the checked-in Next evidence:

1. Prune a raw filesystem directory whose name starts `_` and its subtree
   before decoding. For retained segments, replace only exact uppercase `%5F`
   with `_`; lowercase `%5f` remains literal. A manifest key containing exact
   uppercase `%5F` is noncanonical; a literal underscore or lowercase `%5f`
   may be canonical.
2. Before removing any route group or parallel slot, scan the raw retained
`src/app` path segments in order and select the first marker by Next's order
`(..)(..)`, `(.)`, `(..)`, `(...)` when a segment starts with it. Validate and
split the complete raw path at the first occurrence of that exact marker
substring, as Next's `path.split(marker, 2)` does. The selected marker substring
must occur exactly once in the complete path. A repeat, including one embedded
in overlapping later marker text, fails closed. Later marker-looking text may
remain literal only when it does not contain the selected marker substring and
the result is otherwise modeled.
3. A raw segment fails `invalid-interception` as a bare marker only when its
entire text is exactly `(.)`, `(..)`, `(..)(..)`, or `(...)`; it is never
silently stripped as a route group. A longer segment beginning with the
selected marker, including `(...)(admin)`, is the interception segment, not a
route-group candidate: split on the marker as required by step 2 and
app-path-normalize the entire resolved target. Any other raw route-group
candidate starts with `(` and ends with `)` and is removable. For an
interception path, preserve raw split boundaries, remove route groups and named
parallel slots from the intercepting base before counting climbs, resolve the
target, and then normalize the entire resolved target as Next's app-path
normalization does. That final normalization removes route-group and named-slot
segments on the intercepted side too; neither side's groups or slots consume an
interception climb. For a marker-free path, apply the same app-path
normalization to the ordinary URL path. If marker splitting leaves a target
whose segment/group boundaries cannot be modeled uniquely, fail
`invalid-interception` rather than dropping it. Preserve full source provenance,
including group and slot lineage on both sides, before the organizer filter.
4. `(.)` starts from the intercepting route, `(..)` climbs one URL segment,
   `(..)(..)` climbs two, and `(...)` starts at the `src/app` URL root. Groups
   and slots consume no climb. Resolve and app-path-normalize the full target
   before filtering for `/organizer`. Thus
   `@modal/(...)(admin)/organizer/x/page.tsx` inventories `/organizer/x`, key
   `x`, because `(admin)` is a group on the resolved target. The discriminating
   `(admin)/organizer/@modal/(...)(admin)/organizer/x/page.tsx` also inventories
   key `x`, never `organizer/x`; normalizing only the physical path would produce
   the forbidden latter key. Conversely,
   `(admin)/organizer/feed/(.)/photo/page.tsx` contains an entire bare-marker
   segment and fails rather than silently becoming `feed/photo`. Over-climb, absent
   target, repeated/overlapping marker, ambiguous boundary, or another unmodeled
   construct produces an invalid-interception diagnostic.
5. Preserve the exact normalized key and provenance for every source, then run
   two separate checks. First group by exact key. One canonical source may
   coexist with sources from distinct named slots, and distinct named slots may
   coexist, but at most one source may occupy any slot. A canonical source may
   instead coexist with one valid intercepting companion for that exact key.
   Duplicate sources in one slot, two canonical pages, more than one
   intercepting companion, a page/handler pair, implicit `children` plus
   `@children`, or another unmodeled source combination fails. Second run the
   URL-shape check below over the surviving exact-key groups. The permissions
   of the exact-key check never suppress a shape collision.

URL-shape comparison uses a second, derived key without changing the
exact inventory key. For each segment, `[name]` canonicalizes to `[]`,
`[...name]` to `[...]`, and `[[...name]]` to `[[...]]`; parameter names must be
nonempty and otherwise satisfy the pinned Next grammar. Static segments remain
literal. The three dynamic kinds remain distinct, but names within the same
kind do not: `events/[slug]` and `events/[id]`, equivalent catch-all names, and
equivalent optional-catch-all names have the same URL shape. Slot and
interception provenance are ignored for this comparison. If one shape group
contains more than one distinct exact key, it fails even when those keys came
from different named slots or interception paths. If all sources in the shape
group have one exact key, only the exact-key source rules in step 5 decide
whether they may coexist. Every collision diagnostic reports the shape, the
exact key for every source (including equal spellings), and every source path;
different parameter names therefore report both distinct exact keys.

This ordering ensures `_private` and escaped-underscore cases exercise actual
traversal instead of being discarded by the organizer filter. It also ensures
group, slot, and interception fixtures are discovered from repository root.

### Filesystem containment

Resolve `src/app` once. Inspect each entry with `lstat` and each symlink hop
with `readlink`. Follow a file or directory link only when every hop stays
beneath the resolved root. An outside hop fails even if a later hop returns
inside. A final outside target, broken link, permission error, unsupported
special file, or unreadable directory fails. Nothing outside is traversed.

Every adapter read returns either `{ status: "complete", entries }` after the
underlying listing finishes without error, or
`{ status: "incomplete", entries, error }`. Interrupted, partial, or failed
reads are never exposed as complete. The walker fails on incomplete results,
even with accumulated entries. An apparently complete listing cannot prove an
unreported directory existed; tests must not claim detection of an adapter
that violates this contract.

Retain each logical source path while resolving targets. Each queued traversal
state carries its own ancestry set of target identities (`device,inode`, with
resolved canonical path as the deterministic fake-filesystem equivalent). A
target identity already in that state's ancestry is an actual cycle and fails;
an identity reached under a different non-ancestor logical path is an alias and
is traversed under that logical path. A bounded global set of `(logical path,
target identity)` states prevents duplicate work without collapsing aliases.
Consequently an in-root link such as `organizer/legacy -> organizer/events`
inventories the target pages under both `events/...` and `legacy/...`, subject
to ordinary URL collision rules, while a self-link or multi-node ancestral loop
fails.

The fixed bounds are 40 symlink hops per resolved entry, 10,000 unique
`(logical path, target identity)` states, 10,000 directory entries read after
alias expansion, and a maximum logical path length of 1,024 bytes. Enqueueing a
state or reading an expanded entry that would exceed a bound fails immediately
with the logical path and bound; it is never skipped. A cycle, exhausted bound,
empty inventory, or I/O error is a diagnostic.

## Fail-closed summary

| Condition | Required result |
|---|---|
| Package/lock/evidence versions or resolved-package integrity are absent, ranged, mismatched, or unsupported; config/authority/evidence is unreadable; wrapper flow or literal binding is ambiguous; a call, method call, or alias exposes the base config or `PAGE_EXTENSIONS` outside the exact allowed chain | Fail with the stable authority or compatibility diagnostic, without executing config or using defaults |
| Descriptor, selected ACL, or exact consumer authority is missing, unreadable, unsupported, nonliteral, imported outside the closed allowlist, exposed through a mutable export, or not statically shared/enforced by list and call consumers | Fail with the affected authority-specific diagnostic without importing a consumer, handler, ACL, database, or environment-reading module |
| Manifest, bindings, or issue evidence cannot be read or parsed under its closed schema | Fail with its authority-specific diagnostic, never partial coverage |
| Traversal is empty, incomplete, unreadable, cyclic, over budget, or encounters unsupported entry | Fail; never accept a vacuous or partial inventory |
| Inventory/manifest/binding keys are duplicate, missing, extra, stale, noncanonical, or colliding | Fail the exact-key join with deterministic diagnostics and all provenance |
| Tool is unknown, effectively denied, unattached, above event-admin, wrong minimum role, missing a parsed default scope, wrong principal/target, or read-only for a write | Fail that route and operation |
| Exemption rationale is malformed, padded, empty after normalization, an exact or bounded-family placeholder, or bound to a different route; redirect has those defects, operations, a changed/noncanonical/missing destination, or a cyclic/nonterminal chain | Fail from the sole binding policy source; exemptions and redirects never erase tools/gaps |
| Gap evidence is missing, non-open, substituted, unbound, unused, or revision-mismatched | Fail offline; history/title/live-state confirmation remains a checkpoint |
| Symlink escapes on any hop, breaks, cannot be inspected, or cycles | Fail before visiting target |
| Route construct cannot be normalized exactly | Fail; do not guess, drop, or map to nearby route |

## Future seams and red-first acceptance matrix

The implementation keeps I/O at the edge:

- `readExtensionAuthority(...)` parses package, lock, evidence, config, and
  extension bytes and proves version, literal symbol, and wrapper dataflow;
- `readToolAuthority(...)` parses descriptor, selected ACL, and the two exact
  consumer byte inputs and proves list/call bindings without importing them;
- `walkAppRoutes(fs, appRoot, extensions)` performs complete traversal;
- `normalizeRoute(candidate, appRoot, organizerPrefix)` is pure;
- `parseCoverage(rawManifest, rawBindings, rawEvidence)` is duplicate-aware and
  returns data only after complete closed-schema validation;
- `validateCoverage(...)` is pure and receives parsed policies/principal;
- the command composes seams and sets exit code.

Tests are red before each seam. Mutations change the real consumer or input,
not merely a helper or call-site string. All route paths below are relative to
`src/app`; every stated key is the organizer key after stripping `organizer`.

| Red-first acceptance or mutation | Required proof |
|---|---|
| Public command runs with `DATABASE_URL` unset and production-shaped, a failing Git executable, and throwing wrapper/server modules | Byte-identical inventory/diagnostics; no forbidden code executes |
| Unreadable bytes and syntax errors are introduced separately in root `package.json`, root `package-lock.json`, extension, config, descriptor, ACL, both exact MCP consumers, manifest, bindings, issue evidence, framework evidence, and checked-in Unicode evidence | Each fails with only its authority-specific stable prefix; package/lock failures never fall through to the page-extension compatibility diagnostic, and descriptor failure never says extension |
| Exact repository chain has the frozen literal `PAGE_EXTENSIONS` authority, one base object literal with `pageExtensions: [...PAGE_EXTENSIONS]`, imported Sentry receives base conditionally, imported BotID receives the Sentry result, and the final export is the exact BotID-result identifier | Passes static composition proof without wrapper execution; the effective mutable array is derived only by the exact boundary copy |
| Compile the accepted authority and exact Sentry-then-BotID chain with repository `tsconfig.json` (`strict: true`), Next 16.5.0 `NextConfig`, and the installed `withBotId` input type | The frozen inferred readonly array cannot be assigned directly, while `[...PAGE_EXTENSIONS]` assigns without a cast to `NextConfig.pageExtensions`; the Sentry conditional result is accepted by `withBotId` |
| Extension array is empty, contains a nonliteral, duplicate, empty string, or leading-dot value, or uses `as const`, an assertion, annotation, identifier, computed value, or untrusted spread | Each fails `unreadable extension authority`; only the exact frozen literal shape is accepted authority |
| Extension binding or an alias is reassigned, indexed, or mutated by a method; the value is separately written or assigned after wrapping; final export spreads a wrapper result; local `drop()` replaces either wrapper; callees are reversed; or a Promise is passed to BotID | Each fails its authority-specific diagnostic; only the literal declaration and exact repository chain are supported |
| Exact top-level `poison(nextConfig)` precedes the valid wrapper chain; separately, exact `headers() { poison(nextConfig); return []; }` is nested in the base object | Each fails `unreadable Next config authority`; nesting outside the export dataflow cannot hide a protected-binding call |
| Positive real-shaped base config places `pageExtensions: [...PAGE_EXTENSIONS]` before `webpack` calling `applyPrismaClientAlias(config, isServer)` and later `env`, `images`, `redirects`, and `headers` properties, with `headers` calling `buildSecurityHeaders()` and values containing nested conditional/array spreads | Static config binding passes because no unrelated expression references the base config identifier or `PAGE_EXTENSIONS`; position and safe nesting do not fail |
| Import is aliased/duplicated, imported from the wrong module, locally shadowed, base property is shorthand/computed/duplicated, branch skips prior config, a call argument/method receiver/alias references either protected binding outside the exact allowed chain, or a direct/computed/spread/assignment/`Object.assign` flow can supply, override, or mutate `pageExtensions` | Static config binding fails, while a named property and its nested expressions proven not to reference either protected binding pass |
| An imported consumer attempts `PAGE_EXTENSIONS.push("mdx")` or indexed assignment; a separate consumer only reads with iteration/`includes`; then config uses the exact boundary copy | The mutation fixture fails TypeScript and a forced runtime mutation throws because the source is frozen; the read-only consumer compiles, and the effective copied inventory remains exactly `js`, `jsx`, `ts`, `tsx` |
| Root-package dependency, root-lock dependency, resolved-lock package, and framework-evidence versions all match `16.5.0`; each changes independently | Exact tuple passes; every mutation fails the version diagnostic naming those four sources unambiguously |
| Resolved `packages["node_modules/next"].integrity` and evidence `packageIntegrity` match; then only evidence integrity changes to a different artifact with the same `16.5.0` version | First passes; second fails `unsupported Next package integrity` independently of version equality |
| Root dependency version, resolved package version, lock integrity, or fixture version/integrity changes; a fixture adds `excerptSha256`/`sourceSha256`, exceeds an excerpt/source cap, or claims an upgrade with only locally edited text or installed/network docs | Version/integrity drift fails offline and unknown hash fields or cap violations fail closed; locally recomputing a hash cannot bless altered text because no adjacent self-hash is policy, and the artifact byte-comparison checkpoint remains mandatory |
| Configured `jsx`, `tsx`, and `mdx` with `organizer/a/page.*` and `organizer/b/route.*` | Exact keys enter inventory for each extension; omission fails |
| `(admin)/organizer/_private/page.tsx` and child | Raw directory subtree is traversed to the organizer branch then pruned; no keys |
| `(admin)/organizer/%5Fprivate/page.tsx` and `%5fprivate/page.tsx`, alone and together | Exact keys `_private` and `%5fprivate`; coexist without collision |
| `(admin)/organizer/events/%5Fagenda/page.tsx` with manifest `events/_agenda`, then `events/%5Fagenda` | First passes exact key; uppercase escape spelling is noncanonical and fails |
| `(admin)/organizer/events/%5fagenda/page.tsx` | Exact key `events/%5fagenda` passes |
| `(ops)/organizer/payouts/page.tsx` outside physical admin subtree | Root traversal yields exact key `payouts`; omission fails |
| `@modal/(...)organizer/x/page.tsx` outside physical organizer subtree | Root interception yields exact key `x` with slot/interceptor provenance |
| `@modal/(...)(admin)/organizer/x/page.tsx` | Entire resolved target is app-path-normalized; `(admin)` is removed and exact organizer key `x` is inventoried, while an ambiguous target boundary fails closed |
| `(admin)/organizer/@modal/(...)(admin)/organizer/x/page.tsx` | Discriminating target-side normalization inventories exact key `x`, never the physical-path artifact `organizer/x` |
| `(ops)/organizer/events/[id]/page.tsx`, `[...slug]`, and `[[...slug]]` variants | Group disappears; exact dynamic spelling is preserved in organizer keys |
| `organizer/events/[slug]/edit/page.tsx`, `organizer/events/[id]/view/page.tsx`, and same-position `[id]`, `[...id]`, `[[...id]]` routes | Different static tails and incompatible dynamic kinds have distinct URL-shape keys and pass when otherwise unique |
| `organizer/events/@modal/[slug]/page.tsx` beside `organizer/events/@drawer/[id]/page.tsx`; repeat with `[...slug]`/`[...id]` and `[[...slug]]`/`[[...id]]` | Each pair has two exact keys but one parameter-name-erased shape and fails shape comparison with both exact keys and paths; slot provenance cannot make it pass |
| `organizer/events/@modal/[slug]/page.tsx` beside `organizer/events/@drawer/[slug]/page.tsx`; then place the same two sources in one slot | Distinct named slots share one exact key and pass both checks; duplicate sources in one slot fail exact-key source validation with both equal exact-key spellings and paths |
| Canonical `organizer/events/[slug]/page.tsx` plus its one valid intercepting companion; then two canonical pages, a page/handler pair, and implicit `children` plus `@children` | The canonical/intercepting pair shares one exact key and passes; every latter pair fails exact-key source validation with all exact keys and paths |
| `@modal/(...)organizer/(..)secret/page.tsx` | Exact key `(..)secret`; later text is literal because it lacks selected `(...)` substring |
| `(admin)/organizer/events/@modal/(...)organizer/events/(.)settings/page.tsx` | Exact key `events/(.)settings`; classifying only `events/settings` fails |
| `(admin)/organizer/events/[slug]/(.)photo/(..)detail/page.tsx` beside `(admin)/organizer/events/[slug]/detail/page.tsx` | Positive first-marker case yields distinct exact key `events/[slug]/photo/(..)detail` |
| `(admin)/organizer/feed/(.)/photo/page.tsx` | Bare marker overlaps route-group form and fails `invalid-interception`; it never inventories as `feed/photo` |
| `(admin)/organizer/a/(.)b/(.)c/page.tsx` | Repeated selected substring fails invalid interception; never yields `a/b/c` |
| `(admin)/organizer/x/(..)y/(..)(..)z/page.tsx` | Overlapping later text contains selected `(..)` substring and fails invalid interception; no truncated or invented key |
| `(admin)/organizer/a/b/(..)(..)c/page.tsx` with a valid target | Single two-level marker is positive and resolves exact key `c` |
| In-root `organizer/legacy -> organizer/events` containing a page | Both `events/...` and alias key `legacy/...` are inventoried without a false cycle |
| A self-cycle, a two-directory `a -> b -> a` cycle, an outside-root link, an outside-bounce-back link, and a broken link | Each fails at the offending logical path before omission or escape; ancestry, not global target identity, identifies cycles |
| A fake filesystem expands in-root aliases until the 10,001st state/entry or beyond 40 hops/1,024 path bytes | Fails the exact deterministic bound before further traversal; alias expansion cannot evade budgets |
| Host cannot create native symlinks | Always-run fake-filesystem cases prove behavior; native limitation cannot turn unexecuted assertion into pass |
| Adapter returns incomplete with entries/error, then apparently complete omission | First fails path-specifically; second is identified only as adapter-contract violation |
| Descriptor is event-tier read, `denied:false`, no extra scopes, matching min role, event target | Valid event-tier read passes every parsed ACL/descriptor/list/call check |
| Same descriptor name is `exec_command`, still `denied:false` | Fails because raw `MCP_TOOL_DENYLIST` wins |
| Remove `checkin:write` from raw `DEFAULT_SCOPES_FOR_ROLE.event_admin` while assigned tool requires it | Fails required-scope compatibility without a guard constant update |
| Parse unmodified ACL, then rewrite `roleCanReach` as an equivalent `if`, alter reachability, or change `CAP_RANK`, `ROLE_RANK`, or `minRoleForTier`; also assign a system/cos-admin tool | Unmodified authority derives event-admin at/above `event` and below `system` plus `checkin:write`; every body/data drift or tier/min-role mismatch fails closed |
| Change `isDeniedMcpTool` to return false or remove its bound result from list/call; change `principalHasScopes` to return true or remove its call-gate result | Each ACL-body or consumer mutation fails its exact authority diagnostic; denylist and every-scope enforcement cannot be bypassed independently |
| Remove `authorizeToolCall`'s cross-event comparison or omit/pass a different requested `eventId` at the call gate | ACL or server consumer authority fails before coverage validation; an event-scoped principal remains bound to its event |
| Change `canUseSiteContentTool` to return true, drop its system-wide/event-tier/scope condition, or bypass its result in list/call | ACL or affected consumer authority fails; site-content authorization cannot widen system tools |
| Event-tier write with only parsed default scopes; then mark read-only or add `expenses:write` | First passes; each mutation fails mode/scope compatibility |
| Tool requires `noEventTarget` or content-only principal | Fails event-scoped API-key targeting/principal proof |
| Unknown, denied, misspelled, unattached, or wrong assigned tool | Exact route/operation diagnostic |
| Add a tool to the registry without an authority entry; change a valid event descriptor's tier to `system`, add required scope `expenses:write`, or set `noEventTarget: true`; import a new descriptor module or spread it into the registry; remove an authority descriptor while its attachment remains | Each mutation deterministically fails the registry consumer proof or the pinned event-admin coverage policy before route binding; no unlisted descriptor contributor is accepted |
| Add `import "./extra-tools"` to the server; separately export mutable `BY_NAME = new Map(...)` from the registry while importing a handler module | The first fails `unreadable MCP server consumer authority`; the second fails `unreadable MCP registry consumer authority`; uninspected modules cannot gain a side-effect or mutable-export descriptor admission path |
| Run the unmodified `tools/call` body with its exact `asSiteContent`, conditional tier, and conditional `noEventTarget`, and the unmodified `toolsForPrincipal` body with `!denied && (roleCanReach || canUseSiteContentTool)` | Both consumer proofs pass while denylist, event targeting, required scopes, content-only restrictions, and site-content authorization remain enforced |
| Replace the call tier conditional independently with unconditional `"event"`, `"read"`, or `tool.tier`; replace `noEventTarget` independently with `true` or only `tool.noEventTarget`; replace the list combination with `roleCanReach && canUseSiteContentTool` or append `|| true` | Every call mutation fails `unreadable MCP server consumer authority`; every list mutation fails `unreadable MCP registry consumer authority` |
| Remove or shadow any required ACL helper at list or call, attach a copied/restated descriptor instead of the shared object, remove either consumer attachment, or leave an authority descriptor unattached | Exact raw consumer mutation fails the affected consumer authority; no unrelated MCP input is read |
| Manifest route is missing/extra/duplicated, binding key is missing/extra/duplicated, or two inventory sources normalize to a forbidden collision | Deterministic exact-key join fails before policy validation; manifest contains no duplicated discriminator/value state |
| Gap issue key/number/state/revision/coverage changes independently | Missing, closed, substituted, unused, and revision mismatch each fail offline |
| Add `title` or `url` to issue evidence; derive canonical URL for issue 190 | Unknown fields fail; derivation is exactly `https://github.com/The-AIE/Conference-OS/issues/190` |
| Lower/reuse revision while changing binding to same value | Offline positive/equality check is transparent; mandatory independent history checkpoint rejects it |
| Redirect gains operation, has a missing target or self-link, forms A -> B -> A or A -> B -> C -> A, or the walk otherwise exhausts without a non-redirect terminal | Each fails through the public command with the traversed path |
| Redirect A -> B -> C where C is a valid tools, reviewed exemption, or open-gap terminal; then `.` destination changes from `events` or `events/[slug]` changes from `events/[slug]/analytics` | The finite chain passes normal terminal validation; either pinned-destination mutation fails |
| For exemption key `reports`, mutate rationale to a scalar/missing field, `""`, `" reviewed "`, `"TBD - later"`, or `{ "route": "events", "text": "Reviewed read-only report" }` | Exact diagnostics are respectively `unreadable reviewed bindings: docs/mcp-coverage-bindings.json: malformed rationale reports`, `invalid exemption rationale reports: empty`, `invalid exemption rationale reports: padded`, `invalid exemption rationale reports: placeholder`, and `invalid exemption rationale reports: route mismatch: events/reports` |
| For exemption key `reports`, use `"Reviewed\treport"`, `"Reviewed\nreport"`, `"Reviewed\rreport"`, or a string containing an unpaired surrogate; repeat all four as redirect rationales | Each exemption fails `invalid exemption rationale reports: control or unpaired surrogate`; each redirect fails `invalid redirect rationale reports: control or unpaired surrogate` before normalization |
| Keep `{ "route": "reports", "text": "Reviewed read-only report" }` only in its `reports` binding and change no second rationale source; separately run a normalization-first implementation against the padded/control cases | The substantive rationale passes structural and placeholder rules; the normalization-first implementation fails this matrix because it would erase padding or controls before their pinned diagnostics |
| Checked-in Unicode 16 evidence normalizes `™`, `℠`, and `☃` | Exact full-pipeline outputs are `tm`, `sm`, and `""`; `tm` and `sm` are exact deny members, while `☃` is rejected by the empty-output rule |
| `—`, `...`, `\u200b`, `﹣`, `~`, `+`, `|`, `^`, `=`, `$`, `☃`, and `-->` | Every exact normalized output is `""` and is rejected by the empty-output rule |
| `n/a`, `n/a - add later`, `not currently exposed: waiting`, and `ᴺ/ₐ` | Exact outputs are `n a`, `n a add later`, `not currently exposed waiting`, `n a`; each is an exact deny member |
| U+00DF, U+0130, U+01F0 | Exact full-pipeline outputs are `ss`, U+0069 U+0307, U+01F0; NFKC+lowercase counterexample is pinned |
| `TBD - later`, `TODO: wire up`, and `n/a for now`; then longer `None...`, `Future-dated...`, `Pending invoices...`, `Later sessions...`, `Not yet finalized...`, navigation, and substantive `TODO label...` rationales | The three bounded placeholder variants fail; substantive cases pass because they match neither the exact set nor closed bounded grammar |
| Walker returns zero | Empty traversal fails; no manifest can make it green |

## One later implementation PR

Implementation remains blocked until this exact-head design receives an
independent PASS. That review approves only this config proof, framework
evidence, normalization, schemas, failure behavior, and red-first matrix. It
does not approve or create a guard, authority, fixture, manifest, binding,
issue-evidence record, or runtime change.

After that checkpoint, one focused implementation PR may add the literal
extension module and wrapper-safe config binding, descriptor authority and
consumer proof, checked-in Next/Unicode evidence and required notices, manifest,
reviewed bindings, issue evidence, guard plus thin command, focused tests,
package gate, and short contributor rule. Sequence it as red tests, pure seams,
composition, then checked-in reviewed inventory. Keep one canonical
normalization/comparison implementation; do not add a generator or second
policy parser. The red composition unit includes both exact `poison(nextConfig)`
locations and the positive real-shaped config before implementing the
protected-binding scan. The route-normalization unit includes the retained root
fixture, the discriminating in-organizer `(...)(admin)` fixture, and the bare
`(.)` negative before implementing the exact-bare-marker rule.

The implementation review compares actual artifacts with current route source,
registered/exposed tools, repository ACL authority, and live issues. It rejects
redirects represented as another discriminator, gaps lacking route/operation
evidence, stale/reused evidence revisions, closed/misnamed live issues, or any
coverage assertion not callable by the pinned event-scoped principal.

Non-goals are adding/changing MCP tools, handlers, ACL tiers, roles, scopes,
runtime route behavior, schema/migrations, workflows, dependencies, secrets,
environment variables, hosted issue lookups, deployment/repository settings,
review gates, UI, inspection of handler modules, whole-source semantic
inference, or automatic approval. The bounded import/export proof above is in
scope and is what closes uninspected handler contribution paths. The
later PR still says `Refs #190`: a green structural guard proves internal
completeness, not that every organizer capability is agent-operable or that
#190 is finished.
