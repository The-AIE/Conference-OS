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
| Framework/compiler compatibility | Raw bytes of root `package.json`, `package-lock.json`, and future checked-in `docs/design/fixtures/mcp-coverage/next-16.5.1.json`; the Next inputs identify the same supported exact package/root-lock/resolved tuple and artifact integrity, and the package/lock/compiler checks below identify the exact TypeScript parser | dependency owners |
| Unicode normalization evidence | Four named Unicode 16.0.0 files, `docs/design/mcp-coverage-unicode-integrity.json`, detached signature `docs/design/mcp-coverage-unicode-integrity.sig`, and checked-in reviewer public key `docs/design/mcp-coverage-unicode-reviewer.pub` | normalization reviewers |
| Extension/config authority | Raw bytes of future `src/lib/page-extensions.ts` and root `next.config.ts` | routing/configuration owners |
| Route tree | Complete repository-root traversal of `src/app/` through the closed filesystem adapter below | App Router route owners |
| Coverage manifest | Raw bytes of future `docs/mcp-coverage.json` | route owners |
| Reviewed bindings | Raw bytes of future `docs/mcp-coverage-bindings.json` | MCP/route reviewers |
| Issue evidence | Raw bytes of future `docs/mcp-coverage-issue-evidence.json` | issue-evidence reviewers |
| Descriptor/ACL authority | Raw bytes of future `src/lib/mcp-tools/coverage-descriptors.ts` and current `src/lib/mcp-acl.ts` | MCP registry/ACL owners |
| MCP consumer authority | Raw bytes of current `src/lib/mcp-server.ts`, `src/lib/mcp-tools/registry.ts`, and `src/lib/mcp-tools/_shared.ts`, plus only the named definition-fragment export declarations statically resolved from the allowlisted handler-bearing modules below | MCP registry/server owners |
| MCP advertising consumers | Raw bytes of `src/app/(admin)/organizer/docs/page.tsx` and `src/app/api/docs/route.ts` | MCP docs/API owners |

The guard reads bytes and filesystem metadata only. It must not import or call
`next/dist/server/config`, `loadConfig`, `next.config.ts`, either config wrapper,
any route module, `src/lib/page-extensions.ts`, `src/lib/mcp-acl.ts`, either
MCP consumer module, any other MCP module, or a future evidence file. It may
AST-parse the seven exact MCP authority/consumer files above as raw bytes and
may follow only a registry named import to the allowlisted handler module's
corresponding named definition-fragment export declaration, but
must not import or execute them. It must not run Git, consult environment
variables (including `__NEXT_PRIVATE_STANDALONE_CONFIG`), load plugins, call the
network, or evaluate JavaScript or TypeScript. It parses TypeScript only with
the installed public TypeScript compiler API after the exact compiler-authority
check below succeeds.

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
- `unreadable MCP shared consumer authority: src/lib/mcp-tools/_shared.ts: <reason>`;
- `unreadable MCP advertising consumer authority: <exact-path>: <reason>`;
- `unreadable coverage manifest: docs/mcp-coverage.json: <reason>`;
- `unreadable reviewed bindings: docs/mcp-coverage-bindings.json: <reason>`;
- `unreadable issue evidence: docs/mcp-coverage-issue-evidence.json: <reason>`;
- `unreadable framework evidence: docs/design/fixtures/mcp-coverage/next-16.5.1.json: <reason>`;
- `unreadable Unicode integrity authority: docs/design/mcp-coverage-unicode-integrity.json: <reason>`;
- `unreadable Unicode integrity authority: docs/design/mcp-coverage-unicode-integrity.sig: <reason>`;
- `unreadable Unicode integrity authority: docs/design/mcp-coverage-unicode-reviewer.pub: <reason>`;
- `unreadable Unicode evidence: docs/design/fixtures/mcp-coverage/unicode-16.0.0: <reason>`.

The parser authority is TypeScript `5.9.3`. The root declaration must be the
exact literal `^5` at `package.json.devDependencies.typescript`; the lock-root
declaration must be the exact literal `^5` at
`package-lock.json.packages[""].devDependencies.typescript`. A declaration at
another root, dependency class, workspace, or package entry is not a substitute.
The resolved lock entry must be exactly
`package-lock.json.packages["node_modules/typescript"]`, with version `5.9.3`,
resolved URL
`https://registry.npmjs.org/typescript/-/typescript-5.9.3.tgz`, and integrity
`sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw==`,
and the loaded public compiler API's `version` must equal `5.9.3` before any
TypeScript input is parsed. A missing/different declaration, declaration path,
resolved URL, resolved version, integrity, or loaded version emits
`unsupported TypeScript compiler authority: {"loadedVersion":<json-string>,"lockDeclaration":<json-string>,"resolvedIntegrity":<json-string>,"resolvedUrl":<json-string>,"resolvedVersion":<json-string>,"rootDeclaration":<json-string>}`
and exits before AST interpretation. There is no semver-range acceptance,
parser fallback, bundled parser, or normalization across compiler versions. A
lock refresh to another TypeScript version therefore fails closed until this
contract and its parser fixtures receive review; this design PR changes no
dependency.

A descriptor syntax failure never reports `unreadable extension authority`,
and a Next config failure never reports a descriptor diagnostic. Defaults are
never substituted.

The pure result is `{ inventory, diagnostics }`. `inventory` is a code-unit-sorted list of normalized route records with source and slot provenance; every marker-valid source whose resolved target lies under `/organizer` must contribute its own resolved-target
`interceptor` record, independently of any other source with the same exact key, and one marker source may also contribute a distinct direct-page record;
`diagnostics` is a code-unit-sorted list of stable, path-specific errors. A
thin command exits zero only when diagnostics are empty. It writes nothing,
rewrites no manifest, calls no network, and grants no MCP access.

Every diagnostic is one UTF-8 line comprising its stable prefix, one ASCII
space, and a canonical JSON object. Object keys are the exact named fields
specified by the failing rule, sorted by UTF-16 code unit; strings use JSON
escaping, numbers are decimal, and arrays retain the rule's specified order.
There are no positional `/`-joined tuples. Thus the compatibility diagnostic
uses fields `evidenceVersion`, `lockDependencyVersion`,
`resolvedPackageVersion`, and `rootDependencyVersion`, while the integrity
diagnostic uses `evidenceIntegrity`, `resolvedPackageIntegrity`, and
`resolvedPackageUrl`. Route and
collision diagnostics likewise name `shape`, `exactKey`, `sourcePath`, and
`slot` as applicable. Values containing `/`, `=`, `[`, `]`, or `:` remain
unambiguous JSON strings, and two different field tuples must produce different
bytes. The literal `<reason>` above is this canonical JSON suffix, not an
unescaped free-form concatenation. For readability, later prose may show
templates such as `<key>`, `<route>/<key>`, or `U+<uppercase-hex>`; those are
never emitted positional text. The implementation emits the fixed diagnostic
prefix plus one canonical object with named `key`, `route`, `codePoint`, or
other rule-defined fields.

The following catalog is exhaustive for the route, manifest, binding,
traversal, redirect, gap, collision, and tool-compatibility diagnostics claimed
byte-identical by this contract. The prefix is literal. Each listed field is mandatory, no other field
is emitted, and the displayed field order is also the UTF-16 code-unit order
used by canonical JSON. `sources` is sorted by the tuple `exactKey`,
`sourcePath`, `kind`, `slot`; each source object serializes exactly as
`{"exactKey":<string>,"kind":<canonical|interceptor|slot>,"slot":<string-or-null>,"sourcePath":<string>}`,
using JSON `null` when there is no named slot. `path` arrays retain traversal
order; every other string array is deduplicated and code-unit sorted.

| Failure | Literal prefix | Exact canonical JSON fields |
|---|---|---|
| Unmodeled route or interception | `invalid organizer route:` | `{"kind":<closed-kind>,"sourcePath":<string>}` where `kind` is `ambiguous-interception`, `invalid-dynamic-segment`, `invalid-interception`, `missing-interception-target`, `over-climb`, `repeated-interception-marker`, or `unsupported-no-slot-grouped-interceptor`; interception conditions map byte-identically as specified in the ordered route algorithm below |
| Direct page-key omission | `organizer route direct-key omission:` | `{"exactKey":<string>,"sourcePath":<string>}` |
| Resolved interception-key omission | `organizer route resolved-key omission:` | `{"exactKey":<string>,"sourcePath":<string>}` |
| Exact-key multiplicity | `organizer route exact-key collision:` | `{"exactKey":<string>,"sources":[<source>...]}` |
| URL-shape or optional-zero collision | `organizer route URL-shape collision:` | `{"shape":<string>,"sources":[<source>...]}` |
| Next-invalid dynamic siblings | `invalid organizer dynamic siblings:` | `{"kind":<required-optional-catch-all\|slug-name-conflict>,"parent":<string>,"sources":[<source>...]}` |
| Traversal read, type, cycle, or containment | `organizer route traversal failure:` | `{"kind":<broken-link\|cycle\|incomplete-read\|io\|outside-root\|special-file>,"logicalPath":<string>,"target":<string-or-null>}` |
| Traversal resource bound | `organizer route traversal bound:` | `{"actual":<integer>,"kind":<directory-entries\|logical-path-bytes\|states\|symlink-hops>,"limit":<integer>,"logicalPath":<string>}` |
| Empty traversal | `organizer route inventory empty:` | `{"root":"src/app"}` |
| Manifest/inventory join | `coverage manifest mismatch:` | `{"kind":<duplicate\|extra\|missing\|noncanonical\|stale>,"route":<string>,"sourcePaths":[<string>...]}` |
| Binding join | `coverage binding mismatch:` | `{"kind":<duplicate\|extra\|missing\|noncanonical>,"route":<string>}` |
| Redirect policy/graph | `invalid coverage redirect:` | `{"destination":<string-or-null>,"kind":<changed-pinned-destination\|cycle\|missing-target\|nonterminal\|operations\|self-link>,"path":[<string>...],"route":<string>}` |
| Gap evidence | `invalid coverage gap evidence:` | `{"issue":<positive-integer-or-null>,"kind":<closed\|coverage-mismatch\|missing\|revision-mismatch\|substituted\|unused>,"operation":<string-or-null>,"route":<string-or-null>}` |
| Route/operation tool assignment | `incompatible coverage tool:` | `{"kind":<denied\|event-target\|minimum-role\|mode\|principal\|permission\|required-scope\|tier\|unattached\|unknown>,"operation":<string>,"route":<string>,"tool":<string>}` |

Closed kinds are selected by the first applicable check in this document's
stated validation order. Multiple independent failures are all emitted, then
the complete lines are code-unit sorted. These field sets, nulls, enum
spellings, and array orders are mandatory, so an implementation may not add a
free-form message or choose a different route, manifest, traversal, redirect,
gap, collision, or tool-compatibility diagnostic.

### Closed-input resource bounds

The guard applies these nonconfigurable limits to every closed byte input. It
checks the raw-byte limit before decoding or parsing. A bounded lexer/parser
then aborts before policy interpretation when the entry/node count or nesting
depth would exceed its limit; it never constructs an over-limit tree. For
line-oriented Unicode inputs, an entry is one physical line and depth is zero.
For TypeScript an entry is an AST node and depth is AST depth. For JSON an
entry is a property or array element and depth is container depth.

| Input | Raw bytes | Entries/nodes | Depth |
|---|---:|---:|---:|
| `package.json` | 2 MiB | 100,000 | 64 |
| `package-lock.json` | 32 MiB | 500,000 | 128 |
| `src/lib/page-extensions.ts` | 64 KiB | 10,000 | 128 |
| `next.config.ts` | 2 MiB | 250,000 | 512 |
| `coverage-descriptors.ts` | 2 MiB | 250,000 | 512 |
| `src/lib/mcp-acl.ts` | 2 MiB | 250,000 | 512 |
| `src/lib/mcp-server.ts` | 2 MiB | 250,000 | 512 |
| `src/lib/mcp-tools/registry.ts` | 4 MiB | 500,000 | 512 |
| `src/lib/mcp-tools/_shared.ts` | 2 MiB | 250,000 | 512 |
| Each MCP advertising consumer | 2 MiB | 250,000 | 512 |
| Each statically resolved handler definition-fragment module | 2 MiB | 250,000 | 512 |
| `docs/mcp-coverage.json` | 2 MiB | 50,000 | 16 |
| `docs/mcp-coverage-bindings.json` | 2 MiB | 100,000 | 24 |
| `docs/mcp-coverage-issue-evidence.json` | 2 MiB | 100,000 | 24 |
| Next framework fixture | 256 KiB total and 64 KiB per excerpt | 10,000 | 16 |
| Each Unicode evidence file | 8 MiB each, 24 MiB total | 500,000 each | 0 |
| Each Unicode integrity authority/signature/key file | 64 KiB | 128 | 8 |

Exactly-at-limit inputs continue to schema and semantic validation. One byte,
entry, node, or level over emits only the input's authority-specific prefix
with canonical fields `actual`, `kind`, `limit`, and `path`, where `kind` is
`bytes`, `entries`, `nodes`, or `depth`. The sole additional bound field is
`excerptId` for decoded framework-excerpt byte overflow, as specified below;
it does not replace the fixture filesystem `path`. For `kind: "truncated"`, `actual` is bytes successfully read before EOF, `limit` is complete byte size reported by pre-read metadata, and `path` is the exact repository-relative input path.
Reported size is checked against the configured cap first: over-cap is `kind: "bytes"`, with `actual` the reported size and `limit` the configured cap. Otherwise early EOF or incomplete read is `truncated`; a decoder/parser request beyond a complete buffer is malformed syntax, not truncation. No partial value is accepted. Filesystem traversal has its separate bounds below.

| `package-lock.json` read fixture | Bytes read | Expected size | Configured cap | Required result |
|---|---:|---:|---:|---|
| exact boundary | 33,554,432 | 33,554,432 | 33,554,432 | continue |
| early EOF | 99 | 100 | 33,554,432 | `unreadable root lock authority: package-lock.json: {"actual":99,"kind":"truncated","limit":100,"path":"package-lock.json"}` |
| metadata over cap | 0 | 33,554,433 | 33,554,432 | `unreadable root lock authority: package-lock.json: {"actual":33554433,"kind":"bytes","limit":33554432,"path":"package-lock.json"}` |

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
at runtime. Its four literals and their order are exactly `tsx`, `ts`, `jsx`,
`js`, matching Next 16.5.1's effective unset default; the former reversed
`js`, `jsx`, `ts`, `tsx` order is unsupported. The exact mutable copy is made
only at the Next config boundary, so
it is type-correct under the repository's `strict: true` configuration and
Next 16.5.1's mutable `NextConfig.pageExtensions?: string[]`:

```ts
export const PAGE_EXTENSIONS = Object.freeze(["tsx", "ts", "jsx", "js"]);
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
property may have ordinary named properties before and after it; ordering is
irrelevant. These include the repository's `webpack`, `env`, `images`,
`redirects`, and `headers`. Nested calls,
conditionals, and spreads remain accepted when they reference neither protected
binding. A direct
`pageExtensions` method/getter/setter, computed property whose name is not
statically disjoint, or base-object spread whose source is not a directly
inspectable object literal proven to contain no `pageExtensions` authority is
capable of supplying or overriding the authority and fails. A direct base-level
spread with `pageExtensions`, any later assignment or mutating alias write to
that property, `Object.assign` into the base or a wrapper result, clone or
reconstruction of a traced chain value, and a spread of a wrapper result fail.

For this scan, “protected binding” is a bounded, authority-specific transitive
taint term, not general program dataflow. Taint begins only at the base config
and `PAGE_EXTENSIONS`, then propagates through every alias, conditional result,
wrapper result, property access, clone, reconstruction, spread, assignment
result, `await`, Promise construction, and call result whose expression
contains a protected value. The exact Sentry and BotID results are tainted even
though the guard never executes either wrapper. An unresolved binding is
rejected only when it is used to supply, override, mutate, alias, receive, or
derive `pageExtensions`, or when it occurs on this protected export dataflow;
an unresolved value elsewhere is not silently promoted to extension authority.
The scan still covers the complete file and every lexical scope.

The non-authority allowance is closed and pinned by the complete, unmodified repository `next.config.ts`, not a facsimile. Besides the wrapper and `PAGE_EXTENSIONS` imports, it permits only exact imports: named `execFileSync` from `node:child_process`, named `isIP` from `node:net`, default `path` from `node:path`, type-only `NextConfig` from `next`, and named
`buildSecurityHeaders`, `PUBLIC_EVENT_HTML_CACHE`, and `PUBLIC_MARKETING_ASSET_CACHE` from `./src/lib/security-headers`; none gains general authority. The two `path.resolve(process.cwd(), <literal shim path>)` declarations, exact `applyPrismaClientAlias` body/arguments, and current literal tracing/transpile/turbopack trees are the only accepted Prisma edges.
`images.remotePatterns` is exactly the three literal HTTPS patterns for `api.dicebear.com`, `utfs.io`, and `*.ufs.sh` followed by the shown `IMAGE_REMOTE_HOSTS` nullish-default, split, trim/lowercase, hostname-regexp, `!isIP(h)`, and object-map spread chain; it is that chain's only sink. The validated `execFileSync` result feeds only `env.CONFERENCEOS_BUILD_REVISION`.
The exact `NEXT_PUBLIC_APP_ENV === "staging"` ternary initializes only `stagingRobots`, used only after `security` in the global header; the exact `buildSecurityHeaders()` result initializes only `security` there. `PUBLIC_MARKETING_ASSET_CACHE` appears only in current mapped marketing-asset `Cache-Control` values and `PUBLIC_EVENT_HTML_CACHE` only in current literal public-event `Cache-Control` values. Current redirects/headers feed only their named properties.
Any other import, host, environment member, constant reference, call, alias, or dataflow edge fails `unreadable Next config authority`; none is ignored, evaluated, or granted general authority.

The export chain has one additional closed exception. `sentryDsn` must be the
exact `SENTRY_DSN`/`NEXT_PUBLIC_SENTRY_DSN` trim/`|| ""` expression and may be
used only in the current public-DSN `env` conditional and as the condition of
the Sentry-first wrapper expression. The second Sentry argument must be the
direct current object: `org`, `project`, and `authToken` read and trim only
`SENTRY_ORG`, `SENTRY_PROJECT`, and `SENTRY_AUTH_TOKEN` with `|| undefined`;
`silent` is exactly `!process.env.CI`; and the two optimization fields retain
their current literals. These environment reads are non-authority options, not
extension or wrapper authority. A different environment member, callee,
computed key, spread, alias, call result, option field, conditional, wrapper
argument, or default-export flow fails `unreadable Next config authority`.
Moving any allowed ordinary value into `pageExtensions`, a possibly matching
computed property, an unproven base spread, `.pageExtensions`, or any wrapper
position other than the exact exceptions above fails before export acceptance.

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

The exact default export of the BotID-result identifier is the only accepted
use of that tainted result. Every other call argument, receiver, mutation, or
alias that contains any transitively tainted value fails. In particular,
`drop(exportedConfig)` and `drop(sentryWrappedConfig)` fail just as
`drop(nextConfig)` does; a helper cannot receive a wrapper result and mutate
its `pageExtensions` out of view.

Only the three values on the export dataflow are accepted as composition; the
complete-file taint scan above still traces every derived value. On the export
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

Focused negatives start from the complete real-file positive and add exactly
one `poison(nextConfig)` either at top level before wrapping or inside the real
`headers()` body before its return. Each retains the exact direct Sentry options
and BotID chain and fails `unreadable Next config authority`; no shorthand
`options` alias is a fixture or accepted authority.

The positive real-file fixture is the complete repository file with only the
required future `PAGE_EXTENSIONS` import/property added, and includes
the cwd-derived Prisma shims/helper, `outputFileTracingIncludes`,
`transpilePackages`, `turbopack`, `webpack`, `env`, `images`, `redirects`, and
`headers`, plus the literal Sentry options and exact BotID export. The excerpt
below identifies its authority edges; it is not a substitute fixture:

```ts
function conferenceOsBuildRevision(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: process.cwd(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return "";
  }
}
const conferenceOsBuildRevisionValue = conferenceOsBuildRevision();
const nextConfig: NextConfig = {
  outputFileTracingIncludes: { "/favicon.ico": [<two current literal paths>] },
  transpilePackages: ["@prisma/client"],
  turbopack: { resolveAlias: { "@prisma/client": { browser: <literal>, default: <literal> } } },
  pageExtensions: [...PAGE_EXTENSIONS],
  webpack: (config, { isServer }) => {
    applyPrismaClientAlias(config, isServer);
    return config;
  },
  env: {
    ...(sentryDsn ? { NEXT_PUBLIC_SENTRY_DSN: sentryDsn } : {}),
    CONFERENCEOS_BUILD_REVISION: conferenceOsBuildRevisionValue,
  },
  images: {
    remotePatterns: [
      <three exact literal HTTPS patterns: api.dicebear.com, utfs.io, *.ufs.sh>,
      ...(process.env.IMAGE_REMOTE_HOSTS ?? "")
        .split(",")
        .map((h) => h.trim().toLowerCase())
        .filter((h) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h))
        .filter((h) => !isIP(h))
        .map((hostname) => ({ protocol: "https" as const, hostname, pathname: "/**" })),
    ],
  },
  async redirects() {
    return [...legacyRedirects];
  },
  async headers() {
    const security = buildSecurityHeaders();
    const stagingRobots = process.env.NEXT_PUBLIC_APP_ENV === "staging"
      ? [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] : [];
    return [
      { source: "/:path*", headers: [...security, ...stagingRobots] },
      ...[<current marketing sources>].map((source) => ({ source, headers:
        [{ key: "Cache-Control", value: PUBLIC_MARKETING_ASSET_CACHE }] })),
      <current public-event records with value PUBLIC_EVENT_HTML_CACHE>,
    ];
  },
};
const sentryWrappedConfig = sentryDsn
  ? withSentryConfig(nextConfig, {
      org: process.env.SENTRY_ORG?.trim() || undefined,
      project: process.env.SENTRY_PROJECT?.trim() || undefined,
      authToken: process.env.SENTRY_AUTH_TOKEN?.trim() || undefined,
      silent: !process.env.CI,
      widenClientFileUpload: false,
      bundleSizeOptimizations: { excludeDebugStatements: true },
    })
  : nextConfig;
const exportedConfig = withBotId(sentryWrappedConfig);
export default exportedConfig;
```

It also uses the complete current helper, `execFileSync` validation, exact
remote-host regular expression, `isIP` filter, fixed host patterns, staging
environment branch, cache-constant references, redirects, and complete headers.
Mutants independently change one cwd path/helper call, one fixed hostname, the
`isIP` binding or call, `NEXT_PUBLIC_APP_ENV`, either cache-constant binding or
reference, a base property, a Sentry variable/option/condition, or move one
allowed value to a `pageExtensions`-capable use; each fails only `unreadable
Next config authority` before traversal.

The first implementation supports exactly Next `16.5.1`. The root-package
dependency version in `package.json`, `package-lock.json`'s
`packages[""].dependencies.next`, the
`packages["node_modules/next"].version`, and framework evidence `nextVersion`
must all equal `16.5.1`. The resolved package URL must be exactly
`https://registry.npmjs.org/next/-/next-16.5.1.tgz`. Missing, ranged,
different, earlier, or later values fail before any framework excerpt is
decoded or parsed:

`unsupported Next pageExtensions contract: {"evidenceVersion":<json-string>,"lockDependencyVersion":<json-string>,"resolvedPackageVersion":<json-string>,"rootDependencyVersion":<json-string>}`

Framework evidence `packageIntegrity` and the resolved package entry must both
equal
`sha512-xGxfPz9+YECp/Cc9ayKaIYvAJ9QvsHIcI3EI2dffX0f4XRN6JJTOGuys7zZVvQPfYCC5turaww9qfpUjrhGCHw==`.
This exact integrity and the exact resolved URL are checked independently of
version equality. A missing or different value fails
`unsupported Next package integrity: {"evidenceIntegrity":<json-string>,"resolvedPackageIntegrity":<json-string>,"resolvedPackageUrl":<json-string>}`
before any excerpt is decoded or parsed. Relabelling bytes from another
artifact as 16.5.1 therefore cannot reach route interpretation.

## Checked-in Next framework evidence

Framework behavior is reproducible without `node_modules`. The later
implementation must add
`docs/design/fixtures/mcp-coverage/next-16.5.1.json` with this closed schema:

```json
{
  "schemaVersion": 1,
  "nextVersion": "16.5.1",
  "packageIntegrity": "<exact package-lock integrity>",
  "excerpts": [
    {
      "id": "<closed ID listed below>",
      "sourcePath": "<path inside the Next package>",
      "excerpt": "<exact pinned text>"
    }
  ],
  "cases": {
    "pageExtensionDefaultOrder": ["tsx", "ts", "jsx", "js"],
    "pageExtensionPrecedence": "within one directory and page or route basename, select the first existing candidate in configured order before exact-key grouping; lower-priority candidates are inactive",
    "uppercaseUnderscoreEscape": "%5F -> _; %5f remains literal",
    "privateDirectoryOrder": "prune a raw leading-underscore directory before decoding",
    "directPageNormalization": "normalize the complete app page key independently of interception resolution: ignore empty, route-group, and named-slot segments and a trailing page or route leaf, but retain a marker-prefixed segment that does not end in )",
    "interceptionDirectInventory": "after resolving a valid interception, independently normalize the direct page key; retain each pathname under organizer with record-specific provenance, require every retained resolved target from its marker source, invent no organizer direct key when only the resolved pathname lies under organizer, and when keys coincide retain separate interceptor and direct tuples while still requiring a marker-free canonical companion",
    "optionalCatchAllZeroSegments": "a canonical route and an optional catch-all child at that route have the same specificity and fail",
    "requiredOptionalCatchAllSiblings": "a required and optional catch-all at one parent fail in either insertion order",
    "interceptionMarkerOrder": ["(..)(..)", "(.)", "(..)", "(...)"] ,
    "interceptionSplit": "select the first startsWith marker by path order and marker order before app-path group removal, count that marker in the complete raw path and reject a repeat before target extraction or climb resolution, reject an exact bare marker, split only after uniqueness is proven, resolve the complete target, and app-path-normalize groups and slots",
    "interceptedDynamicRemainder": "after selecting one leading marker, getSegmentParam strips it before testing optional catch-all, required catch-all, then dynamic; the guard additionally requires the remainder to be exactly one closed bracket form with a nonempty name",
    "interceptedRegexIsolation": "route-regex retains the interception prefix so (.)[username] does not match [username]"
  }
}
```

No unknown or missing field is allowed. `excerpts` is code-unit sorted by `id`
and contains exactly these IDs and package paths:

| ID | Package path | Exact behavior excerpt must include |
|---|---|---|
| `app-path-normalizer` | `dist/shared/lib/router/utils/app-paths.js` | `normalizeAppPath` ignores empty, route-group, named-slot, and trailing `page`/`route` segments but retains every other segment, including a marker-prefixed segment that does not end in `)` |
| `dynamic-routes` | `dist/docs/app/api-reference/file-conventions/dynamic-routes.md` | bracket, catch-all, and optional-catch-all spelling |
| `interception-doc` | `dist/docs/app/api-reference/file-conventions/intercepting-routes.md` | meanings of `(.)`, `(..)`, `(..)(..)`, and `(...)` |
| `interception-parser` | `dist/shared/lib/router/utils/interception-routes.js` | marker order, segment `startsWith` selection, and `path.split(marker, 2)` |
| `intercepted-segment-param` | `dist/shared/lib/router/utils/get-segment-param.js` | leading-marker stripping and optional-catch-all, catch-all, then dynamic parameter parsing |
| `intercepted-route-regex` | `dist/shared/lib/router/utils/route-regex.js` | interception prefix retained in the regex, including the source comment that `(.)[username]` must not match `[username]` |
| `page-extension-default` | `dist/server/config-shared.js` | the effective default order `tsx`, `ts`, `jsx`, `js` |
| `page-extension-precedence` | `dist/build/sort-by-page-exts.js` | same-basename sorting uses the configured extension order and reverses comparison so the preferred entry is last and overrides prior entries |
| `page-extensions` | `dist/docs/app/api-reference/config/next-config-js/pageExtensions.md` | configured page extension behavior |
| `parallel-routes` | `dist/docs/app/api-reference/file-conventions/parallel-routes.md` | named slot and implicit `children` behavior |
| `route-discovery` | `dist/build/route-discovery.js` | raw private-directory pruning behavior |
| `route-groups` | `dist/docs/app/api-reference/file-conventions/route-groups.md` | route groups omitted from URL paths |
| `route-sorter` | `dist/shared/lib/router/utils/sorted-routes.js` | optional catch-all zero-segment same-specificity rejection and required/optional catch-all sibling rejection in either insertion order |
| `segment-classifier` | `dist/shared/lib/segment.js` | `isGroupSegment` shape used by later app-path normalization; it does not precede interception marker selection |
| `underscore-normalizer` | `dist/server/normalizers/underscore-normalizer.js` | exact uppercase `%5F` decoding |

These are the exact paths verified in the Next 16.5.1 package artifact; the
five documentation entries above exist with unnumbered `dist/docs/app/...`
directories and `.md` extensions. Artifact review starts from the exact
`next-16.5.1.tgz` resolved URL and pinned integrity, extracts each literal
`package/<sourcePath>` member with exact case, and accepts no glob, basename
search, numbered-directory fallback, `.mdx` substitution, `pages/` alternative,
installed-tree fallback, or online documentation. A missing literal member is a
failed dependency-review checkpoint and cannot be silently sourced elsewhere.

The complete raw framework-fixture document is at most 256 KiB; that raw-byte
cap is checked before decoding or JSON parsing. The duplicate-aware bounded
JSON decoder then processes the already bounded buffer in source order. While
decoding each `excerpt` JSON string, it decodes escapes and surrogate pairs,
counts the UTF-8 bytes of the resulting Unicode scalar sequence, and aborts
before materializing byte 65,537. Thus the per-excerpt cap is 64 KiB of decoded
UTF-8, checked during string decoding and before schema or text comparison; it
is not a cap on the JSON source slice. Exactly 65,536 decoded UTF-8 bytes
continues to schema validation. The total raw-document and decoded-excerpt
caps are independent, nonconfigurable checks in that order.

A raw fixture over 256 KiB emits only
`unreadable framework evidence: docs/design/fixtures/mcp-coverage/next-16.5.1.json: {"actual":<raw-bytes>,"kind":"bytes","limit":262144,"path":"docs/design/fixtures/mcp-coverage/next-16.5.1.json"}`.
Within a raw document at or below that limit, an excerpt whose decoded UTF-8 is
65,537 bytes emits only
`unreadable framework evidence: docs/design/fixtures/mcp-coverage/next-16.5.1.json: {"actual":65537,"excerptId":<excerpt-id>,"kind":"bytes","limit":65536,"path":"docs/design/fixtures/mcp-coverage/next-16.5.1.json"}`.
This decoded-value case uses the closed `bytes` kind, retains the filesystem
input in `path`, and adds the mandatory `excerptId`; its exact canonical field
order is `actual`, `excerptId`, `kind`, `limit`, `path`.
The mandatory escaped fixture contains exactly 10,922 JSON escapes spelling
`\u0061` followed by four literal `a` characters: its source string payload is
65,536 bytes but its decoded value is 10,926 UTF-8 bytes and therefore does not
hit the per-excerpt cap (the complete document must still meet 256 KiB). A
second fixture encodes 65,537 ASCII `a` scalars using any deterministic mixture
of literal `a` and `\u0061`; it always produces the same
decoded-excerpt `bytes` diagnostic above. An implementation that counts raw
escape spelling instead of decoded UTF-8 fails these fixtures.

The fixture is review evidence and a test oracle, not executable code. The
implementation test suite must pin its literal `cases` values and exercise each
excerpt-backed behavior through the public command. The guard validates the
closed schema, exact version/integrity binding, IDs, package paths, literal
excerpts, literal cases, and the existing per-excerpt and total fixture byte
caps; it does not read package files at runtime. No hash derived from the
adjacent editable excerpt is stored: such a self-hash would add no independent
authority and could be recomputed after changing the text.

Package integrity is the independent upstream binding. The mandatory
dependency-review checkpoint obtains the exact package artifact whose version,
resolved URL, and integrity are recorded above, extracts each literal
`package/<sourcePath>`, and byte-compares the checked-in excerpt with the
reviewed source range before approving the fixture. The offline guard proves
that the reviewed package/version/URL/integrity tuple has not drifted; it does
not claim to reproduce that artifact comparison without package bytes.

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

The reviewed current registry is the migration input, not an AST shape that the
future guard may falsely claim already conforms. At this head it has exactly
11 top-level `REGISTRY` spread elements over 12 imported `MCP_*_TOOLS` arrays,
including the separately imported and preserved `MCP_TRACK_WRITE_TOOLS`, and 28
`makeDef(...)` call expressions total: 21 are direct `REGISTRY` element calls
and seven are nested in `.map` callbacks within spread elements,
`export const BY_NAME = new Map(REGISTRY.map(...))`, and
`export const MCP_TOOLS: readonly McpToolDefinition[] = REGISTRY.map(...)`.
The later implementation is expressly authorized to refactor that construction
into the closed attachment form below, remove the mutable exports, retain the
server's compatible `toProtocolTools` default, add the direct handler-export plumbing
needed to replace the 12 array imports, and rewrite the bounded server
list/call, audit, capability, grouping, and manifest paths to read the canonical
descriptor and dispatch shape specified below. Public signatures and return
values remain byte-for-byte equivalent except descriptor-denied entries are newly excluded;
the exact retained exports below remain available. It may not change a handler body, tool
name, tool order, description, input schema, behavior summary, tier, write
mode, ACL field, or runtime dispatch result. This bounded structural migration
is the only exception to the later non-goal against changing MCP runtime files.

Before that refactor, a mandatory real-current-shape fixture imports the current
registry in an isolated test and captures, in order, every protocol definition,
every attachment's handler identity, and all ACL/descriptor fields. It must
observe and assert all 11 top-level spreads, all 12 imported `MCP_*_TOOLS`
arrays including `MCP_TRACK_WRITE_TOOLS`, all 28 `makeDef` call expressions,
the 21 direct-element and seven nested-map-call subtotals, the `new Map`
export, and the mapped `MCP_TOOLS` export. The post-refactor positive runs the
same observations and requires byte-identical definitions, the same order and
handler identities, and identical list/call results for the pinned principals.
This is a migration-equivalence fixture; the pre-refactor source is not a
positive for the final consumer-authority AST. Two independent current-shape
mutants are mandatory: removing one top-level spread fails both the exact
census and the byte-identical definition snapshot, while omitting one entry
from one spread's observed array retains the exact 11-spread/12-array census
but fails the byte-identical definition snapshot. Duplicating one current
entry, retaining one imported definition spread or `makeDef` result,
reintroducing either mutable export, or changing one definition/handler/ACL
field is also a mandatory negative. The removed-spread and omit-one-entry
mutants are separate fixtures, so neither census failure can mask the
equivalence assertion required of the other.

In the final form the registry may import handler functions from existing
modules, but its descriptor input is closed: it has exactly one bound descriptor
import, `MCP_COVERAGE_DESCRIPTORS` from that authority, and one private
recursively frozen direct-literal attachment array. Each attachment selects one
literal descriptor key in an exact `descriptor` property, retains that
canonical descriptor and its canonical frozen nested fields by identity,
provides one directly imported handler
function, and builds any non-descriptor definition data only with the closed
inline recursive-freeze grammar below. Each descriptor entry is attached
exactly once. Any descriptor-valued import, imported array/definition spread,
local descriptor literal, descriptor factory result, second registry, or entry
not bound to that authority is an unlisted contributor and fails `unreadable
MCP registry consumer authority`. Conversely every authority descriptor must
be attached once. The server's list and call lookups must consume these exact
attachments and may not add another descriptor source.

For each attachment, let `K` be the literal object key selected from
`MCP_COVERAGE_DESCRIPTORS`. Static binding resolution must prove all four
identities: the attachment's exact `descriptor` property is the canonical `K`
property,
the recursively frozen `def.name` is the exact string `K`, the key inserted in
the private lookup is that same `def.name`, and list/call dispatch read that
same attachment through `BY_NAME.get(requestedName)`. Equality is mandatory,
not inferred from attachment order or current string values. A handler-bearing
import may contribute only its handler function and recursively frozen
definition fragment used in the attachment's `def.name`, `def.description`, or
`def.inputSchema` position. An imported `def.name` must be the fragment's direct
frozen literal string and still equal `K`; the descriptor key remains the sole
name authority because a mismatch is rejected before insertion. If such a
fragment has `name: "update_event"` while the
attached authority property is `MCP_COVERAGE_DESCRIPTORS.list_events`, the
registry fails `unreadable MCP registry consumer authority` before insertion.
The reverse mismatch and any computed, aliased, copied, asserted, or mutated
name also fail. This proof applies to every attachment, so the descriptor key
credited by coverage is exactly the name used by `BY_NAME`, `tools/list`, and
`tools/call`.

The canonical `descriptor` property is the only attachment authority for every
authorization and capability field. The attachment grammar rejects root or nested substitute
properties outside that canonical descriptor, plus getters, aliases, imports,
copies, literals, or computed values for
`tier`, `write`, `access`, `minRole`, `noEventTarget`, `siteContentScope`,
`requiredScopes`, or `denied`, even
when their current values equal the descriptor. The only retained definition
fields that mirror descriptor data are required by the byte-identical public
protocol definition: every `def.acl.access`, `def.acl.minRole`, and `def.acl.requiredPermission` initializer must be the direct property access to the corresponding canonical descriptor field.
`def.acl.requiredScopes` instead reproduces current `aclForTool`: omit the own key when descriptor scopes are absent or empty; for a nonempty canonical descriptor array, retain a distinct recursively frozen array copy with identical ordered strings. No list, call, coverage, audit, capability, grouping, or manifest consumer may read `def.acl` as authority; each authority decision and displayed
ACL value must read the canonical descriptor directly. The accepted list and call
bodies below must read each such value directly from
`t.descriptor.<field>` or `tool.descriptor.<field>` on the retained canonical
descriptor; an intermediate alias is not a direct read. Any new descriptor
field used to authorize listing or calling is subject to the same rule.

The capability/audit consumers preserve public supplied-definition behavior.
With no argument, `listMcpCapabilities` iterates registry definitions and
bounded implementation resolves `BY_NAME.get(tool.name)` and accepts descriptor
data from the canonical descriptor only when the attachment's frozen `def` is
that exact object. With an explicit array, a descriptor-denied matching name is
always excluded; a missing or nonidentical definition preserves the current
projection from the supplied object and `acl`, subject to the raw denylist.
This compatibility branch cannot feed default manifest/docs or coverage.
Copied non-denied definitions retain current output; the sole tightening
prevents a copy re-advertising a descriptor-denied registered name. Capability
`access`, `minRole`, permission, required scopes, ACL summary, and grouping are
derived from that attachment's `descriptor`, never from `tool.acl`. The
`tools/call` read-audit branch tests `!tool.descriptor.write`, and the manifest
is built only from descriptor-derived capabilities. Every advertising path —
capability list, grouping default and supplied input, manifest/API, organizer
docs, role/principal lists, and protocol mapper — excludes both resolved
`descriptor.denied` and raw denylist membership. A descriptor-only denied
fixture is absent everywhere and a call returns the exact unknown-tool result.
The organizer docs source must obtain rows only from
`listMcpCapabilities()` then `groupMcpCapabilitiesByAccess(capabilities)`; the
API route must return only `getMcpCapabilityManifest()`. Alternate registry,
literal, append, or denied source fails advertising-consumer authority.
An authoritative default `tool.acl` read, attachment-owned `write`,
literal/alias substitution, or missing denial check fails the owning proof.

The guard validates this registry attachment shape before server-consumer parsing
and before the coverage join. Therefore an attachment-owned authorization
substitute emits only `unreadable MCP registry consumer authority` and cannot
also produce a server-consumer or coverage diagnostic.

Import and export closure is part of that proof. In `src/lib/mcp-server.ts`,
static named imports are allowed only from `./mcp-acl`,
`./mcp-tools/_shared`, `./mcp-tools/registry`, `./mcp-tools/receipt`, and
`./mcp-tools/errors`, plus the exact named `SessionSpeakerServiceError` import
from `./session-speaker-service`. That binding may be used only in the current
error-dispatch `instanceof` test; removing it, changing its module or binding,
or changing the dispatch fails server consumer authority. In
`src/lib/mcp-tools/registry.ts`, static named imports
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
descriptor-independent definition construction, a handler position, or the
following exact ACL predicate positions. The bindings imported from
`../mcp-acl` may be called only as
`isDeniedMcpTool(t.def.name)` and
`roleCanReach(role, t.descriptor.tier)` in
`toolsForRole`, and as `isDeniedMcpTool(t.def.name)`,
`roleCanReach(ctx.role, t.descriptor.tier)`, and
`canUseSiteContentTool(ctx, t.descriptor.siteContentScope)` in
`toolsForPrincipal`, with
the exact bound functions and bodies specified below. No local wrapper, local
shadow, alias, alternate argument, or other call is accepted. An imported
binding cannot be spread or used as a descriptor, attachment, or definition.

Export-from declarations are a separate closed edge class, not imports that
escape the scan. `registry.ts` permits no `export ... from` declaration.
`mcp-server.ts` permits exactly the current named type re-exports from
`./mcp-tools/_shared`, the named `MCP_TOOLS` re-export from
`./mcp-tools/registry`, and the named `toolsForPrincipal`/`toolsForRole`
re-export from that same registry module. Each exported binding must resolve to
the already inspected authority. Star, namespace, default, aliased, duplicate,
different-module, or any other value re-export fails `unreadable MCP server
consumer authority`. The post-migration surface also preserves exactly the
current local value export `export { MCP_READ_ONLY_ACL };`; that binding must
be the named import from `./mcp-acl`. The complete allowed local-value export
set is exactly `handleMcpRequest`, `validateJsonRpc`, `listMcpCapabilities`,
`toProtocolTools`, `groupMcpCapabilitiesByAccess`,
`getMcpCapabilityManifest`, and the local `MCP_READ_ONLY_ACL` export just
specified. Existing type/interface exports are not value exports. The only
allowed value re-exports remain `MCP_TOOLS`, `toolsForPrincipal`, and
`toolsForRole` from the inspected registry module as specified above. Any other
local value export or value re-export, especially an attachment, descriptor,
authority view, or lookup, fails `unreadable MCP server consumer authority`.

No mutable descriptor, attachment collection, registry array, object, map,
iterator, or view may be exported. This applies recursively to every exported
lookup/list structure, including `MCP_TOOLS`, `BY_NAME`, and values reachable
from either. `MCP_TOOLS` is an exact unshadowed `Object.freeze` array populated
once from the verified attachments; each element is the canonical recursively
frozen `def`, and no mutable source array, iterator, or backing collection is
exported or retained by an exported closure. The `BY_NAME.get(toolName)` spelling used by the server may be
preserved only through a frozen exported lookup facade with no `set`, `delete`,
`clear`, mutable iterator, or exposed backing collection. Its private backing
lookup is initialized exactly once from the verified attachments and never
referenced after initialization by mutation syntax. Before insertion, every
lookup-reachable value must already be immutable: the attachment is frozen;
the attachment retains the canonical frozen descriptor reference; every
descriptor-derived authorization object or array field, including attachment
`requiredScopes` but excluding the presentation-only `def.acl.requiredScopes` copy below, is the corresponding canonical frozen value rather than a copy; and `def`, its input
schema, and every other nested array or object are recursively frozen.

Recursive immutability has a closed static proof grammar. A data leaf is a
primitive literal or a function. A non-leaf object or array is proven when an
inline, unshadowed `Object.freeze` wraps a direct object/array literal and
every property value or array element is already proven by this same grammar,
or when the expression is exact identifier/property identity with the
corresponding field of the already proven-frozen canonical descriptor. Any
otherwise proven expression, including a primitive literal `name` or
description or a non-leaf input schema, may also be a named definition-fragment
import from one allowlisted handler-bearing
module when static binding resolution reaches exactly one exported `const`
whose initializer is accepted by this same recursive `Object.freeze` literal
grammar. This bounded resolver reads only that declaration and its direct
local frozen-fragment dependencies in the same file; every dependency must be
an earlier single-assignment `const` accepted by the same grammar. It follows
no calls, re-exports, imports from that module, or unrelated module statements.
The export/import binding may not be aliased, reassigned, mutated, spread,
asserted, copied, or used outside the importing attachment's `name`,
`description`, or `inputSchema` position. A mutable literal, `as const`, later assignment,
spread, computed value, unresolved identifier, or otherwise unproven imported
fragment fails `unreadable MCP registry consumer authority`.

Two primitive exceptions cover the exact current registry descriptions. The
resolver may read only named `CFP_STATUSES`, `EVENT_STATUSES`, and
`SESSION_TYPES` exports from the closed raw-byte authority
`src/lib/mcp-tools/_shared.ts`; each must be a direct nonempty unique
string-literal `as const` array without alias, spread, mutation, dependency, or
call. It may evaluate only `<bound-array>.join(", ")`, either as the whole
description or the sole substitution in an untagged literal template (including
the current `Optional: ${...}`). The result is a primitive leaf; the array is
never retained. A different import, separator, method, argument, substitution,
property, callback, `Object.values`, or arbitrary call is rejected. Positives
pin every current occurrence; import/substitution/local-call mutants fail.

The second exception is only the exact named `MAX_SEGMENT_SAMPLE` export from that same closed `_shared.ts` authority: a direct positive safe-integer literal `const`, with no alias, assertion, dependency, call, or mutation.
Only the allowlisted `./read-registry` fragment may import that unaliased name, and only the `evaluate_saved_segment` sample description may use it, exactly twice, in
``Bounded sample of matching registration id/email (0–${MAX_SEGMENT_SAMPLE}; default ${MAX_SEGMENT_SAMPLE})``.
Both substitutions resolve from the parsed literal; no numeric value is hard-coded in the guard or fragment snapshot. Any other shared export, import, use, substitution, or imported dependency remains rejected.

Apart from the named-fragment and two exact `_shared` rules, the proof
follows no imported or local call and grants no special meaning to a callee's
name. In particular, `makeDef(...)`,
`aclForTool(...)`,
`deepFreeze(...)`, `Object.freeze(makeDef(...))`, and an outer-frozen
attachment containing any such result are unproven and fail `unreadable MCP
registry consumer authority`. A type annotation, readonly type, assertion,
shallow freeze, copied object/array, or runtime helper cannot substitute for
the recursive construction proof. Functions are the only supported non-data
leaves. A
shallow-frozen attachment, shallow copy, copied mutable scope array, copied
descriptor object, or nested mutable `def` is unsupported consumer authority,
even when its current scalar values equal the descriptor. In particular,
an attachment-owned authorization scalar or array is unsupported even inside an otherwise recursively frozen attachment. The sole presentation exception is the exact `def.acl.requiredScopes` omission/copy rule above: a present empty key, a missing key for nonempty scopes, unequal/reordered contents, a mutable copy, an alias, or any list/call/coverage consumer read of `def.acl.requiredScopes`
fails only `unreadable MCP registry consumer authority`. The copy is protocol data, not authorization authority; exact array identity is neither required nor claimed. Only direct reads through the
canonical `descriptor` property can authorize a list or call. Separately,
`export const BY_NAME = new Map(...)`,
`export const MCP_TOOLS = REGISTRY.map(...)`, an outer-frozen array containing a
mutable definition, and a facade exposing `entries()` are unsupported. These restrictions mean an allowlisted handler
module can supply a handler function and a proven frozen definition fragment
but cannot register, replace, or mutate a
descriptor through an import cycle. Thus added tools, removed descriptors, and
changes to tier, scopes, `noEventTarget`, principal restriction, or other
covered fields are visible from the bounded closed inputs without loading a
handler. An allowlisted handler that obtains another attachment through the
facade cannot shorten its `descriptor.requiredScopes`, replace or mutate nested `def`
data, or change any later authorization decision; attempted writes throw in
the pinned runtime fixture and the subsequent missing-scope call remains
denied.
No runtime MCP file is changed in this design-only PR. The later implementation
must perform the bounded registry/server structural refactor just specified;
that requirement does not authorize semantic tool or handler changes.

Callability is also bound to repository authority in `src/lib/mcp-acl.ts`. The
guard reads its raw bytes and accepts only these current AST shapes:

- `MCP_TOOL_DENYLIST`: direct `as const` array of unique string literals;
- `DEFAULT_SCOPES_FOR_ROLE`: direct object literal whose `event_admin` member
  is a direct array of unique string literals;
- `CAP_RANK`: closed `read`/`speaker`/`event`/`system` numeric-literal object;
- `ROLE_RANK`: closed `speaker_admin`/`event_admin`/`cos_admin` object whose
  values directly reference `CAP_RANK` properties;
- `roleRank`, `roleCanReach`, `minRoleForTier`, `isDeniedMcpTool`,
  `authorizeToolCall`, `principalHasScopes`, `canUseSiteContentTool`, and
  `isContentOnlyPrincipal`: exact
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

export function isContentOnlyPrincipal(ctx: McpAuthContext): boolean {
  return (ctx.principalType ?? "API_KEY") === "CLERK";
}
```

The remaining four accepted enforcement bodies are reproduced completely
below. They are parsed, never executed:

```ts
export function isDeniedMcpTool(name: string): boolean {
  return (MCP_TOOL_DENYLIST as readonly string[]).includes(name);
}

export function principalHasScopes(
  ctx: McpAuthContext,
  required: readonly string[] | undefined
): boolean {
  if (!required || required.length === 0) return true;
  const have = new Set(ctx.scopes ?? []);
  return required.every((scope) => have.has(scope));
}

export function canUseSiteContentTool(
  ctx: McpAuthContext,
  scope: string | undefined
): boolean {
  if (!scope) return false;
  if (ctx.eventId !== null) return false;
  if (!roleCanReach(ctx.role, "event")) return false;
  return principalHasScopes(ctx, [scope]);
}

export function authorizeToolCall(
  tier: McpToolTier,
  ctx: McpAuthContext,
  targetEventId: string | null,
  options?: AuthorizeToolCallOptions
): AuthorizeResult {
  if (!roleCanReach(ctx.role, tier)) {
    const need = tier === "system"
      ? MCP_ROLE_LABELS.cos_admin
      : tier === "event"
        ? MCP_ROLE_LABELS.event_admin
        : MCP_ROLE_LABELS.speaker_admin;
    return { ok: false, code: -32003, message: `This tool requires the ${need} role or higher.` };
  }
  if (options?.noEventTarget === true) {
    if (ctx.eventId !== null) {
      return { ok: false, code: -32003, message: "This tool is organization-wide and refuses event-scoped principals. Use a system-wide key (eventId null)." };
    }
    return { ok: true, eventId: null };
  }
  if (tier === "read" && ctx.eventId === null) {
    return { ok: true, eventId: targetEventId };
  }
  if (tier === "system") {
    if (ctx.eventId !== null) {
      return { ok: false, code: -32003, message: "System-tier tools require a system-wide key (no eventId)." };
    }
    return { ok: true, eventId: targetEventId };
  }
  if (ctx.eventId) {
    if (targetEventId && targetEventId !== ctx.eventId) {
      return { ok: false, code: -32602, message: "eventId does not match this API key's event scope." };
    }
    return { ok: true, eventId: ctx.eventId };
  }
  if (!targetEventId) {
    return { ok: false, code: -32602, message: "eventId is required for this tool when using a system-wide key." };
  }
  return { ok: true, eventId: targetEventId };
}
```

“Exact body” means exact after one specified projection: discard trivia, and
replace only the value expression of each returned `message` property with one
`MESSAGE` sentinel. A message remains mandatory and its value must be a string
literal or template expression, but its human wording is not authorization
authority and is not compared. No other node, assertion, call, argument,
operator, declaration, branch, return field, or order is projected away. Thus
message-only rewording is accepted, while a changed code, missing denial,
altered target, or additional call fails closed.

The parser matches only those named data declarations and eight function
bodies, then interprets their literals, `CAP_RANK`/`ROLE_RANK` references,
`ROLE_RANK[role]` and `CAP_RANK[tier]` element accesses, and every call shown
in the eight reproduced bodies without executing the module. The complete
accepted call set is `roleRank(role)`,
`(MCP_TOOL_DENYLIST as readonly string[]).includes(name)`,
`new Set(ctx.scopes ?? [])`, `required.every((scope) => have.has(scope))`,
`roleCanReach(ctx.role, tier)`, `roleCanReach(ctx.role, "event")`, and
`principalHasScopes(ctx, [scope])`; occurrences and positions are exactly those
shown. Alias, additional call, spread, or computed-property bans apply to
deviations in those selected declarations and bodies; the listed element
accesses, assertion, constructor, methods, and calls are required, not
deviations. Duplicate keys, missing/extra members, an equivalent rewritten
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
input table, plus the bounded named fragment declarations above. It requires
`toolsForRole` to have this sole accepted declaration and body:

```ts
export function toolsForRole(role: McpAuthContext["role"]): McpToolDefinition[] {
  return REGISTRY.filter(
    (t) =>
      !t.descriptor.denied &&
      !isDeniedMcpTool(t.def.name) &&
      roleCanReach(role, t.descriptor.tier)
  ).map((t) => t.def);
}
```

It requires `toolsForPrincipal` to have this sole accepted
declaration and body, including the exact bound predicate, grouping,
short-circuit operators, source array, mapping, and canonical definition
identity:

```ts
export function toolsForPrincipal(ctx: McpAuthContext): McpToolDefinition[] {
  return REGISTRY.filter(
    (t) =>
      !t.descriptor.denied &&
      !isDeniedMcpTool(t.def.name) &&
      (roleCanReach(ctx.role, t.descriptor.tier) ||
        canUseSiteContentTool(ctx, t.descriptor.siteContentScope))
  ).map((t) => t.def);
}
```

After trivia removal, this single `return` is the function's only statement.
`REGISTRY` resolves to the one verified private frozen attachment array and
each `t.def` is the attachment's canonical recursively frozen definition. No
default, local survivor array, alias, second return, later statement, concat,
spread, union, second registry, `MCP_TOOLS`, or other expression may contribute
one list element. A mandatory positive enumerates the predicate survivors and
requires returned object identities and names to be exactly those survivors in
registry order and no others. A negative keeps the exact predicate but appends
one definition from another registry; it fails only `unreadable MCP registry
consumer authority`.

The call proof preserves current denylist bytes while adding descriptor denial.
It requires this single ordered, declaration-valid program shape through
authorization, scope denial, dispatch, and the retained audited-error edge:

```ts
const toolName = str(params?.name) || "";
const toolParams = (params?.arguments as Record<string, unknown>) || {};
if (isDeniedMcpTool(toolName)) {
  return { jsonrpc: "2.0", id,
    error: { code: -32601, message: `Unknown tool: ${toolName}` } };
}
const tool = BY_NAME.get(toolName);
if (!tool || tool.descriptor.denied) {
  return { jsonrpc: "2.0", id,
    error: { code: -32601, message: `Unknown tool: ${toolName}` } };
}
const asSiteContent =
  tool.descriptor.tier === "system" &&
  canUseSiteContentTool(ctx, tool.descriptor.siteContentScope);
if (
  isContentOnlyPrincipal(ctx) &&
  tool.descriptor.tier === "system" &&
  !asSiteContent
) {
  return contentOnlyDenial;
}
const targetEventId = str(toolParams.eventId) ?? null;
const authz = authorizeToolCall(
  asSiteContent ? "event" : tool.descriptor.tier,
  ctx,
  targetEventId,
  { noEventTarget: asSiteContent || tool.descriptor.noEventTarget === true }
);
if (!authz.ok) {
  // existing denial object using authz.code and authz.message
}
if (!principalHasScopes(ctx, tool.descriptor.requiredScopes)) {
  // existing denial object
}
try {
  const result = await tool.handler(toolParams, ctx, authz.eventId);
  // existing direct-descriptor read-audit and success return
} catch (err) {
  // existing auditedErrors / SessionSpeakerServiceError dispatch
}
```

Both inline unknown-tool objects are the exact current `-32601` object and use
requested `toolName`; no invented denial helper/result is accepted. The first
bound denylist check remains before lookup, preserving byte-identical behavior.
The second branch adds direct descriptor denial after successful lookup and
before any authorization/dispatch. Lookup absence and descriptor-only denial
therefore have identical current unknown-tool bytes. `contentOnlyDenial` above
denotes the repository's exact existing return-object AST. The proof also requires the bound
`isContentOnlyPrincipal(ctx)` call and exact conjunction in this control-flow
position: after `asSiteContent` is computed, before `authorizeToolCall`, and on
every path to authorization and dispatch. Returning `false` from the ACL body,
inverting or deleting the server condition, or moving it after authorization
or dispatch fails the ACL or server consumer authority respectively. The
server proof accepts the repository's legal conditional tier and
`noEventTarget` arguments shown above. Both raw values are direct canonical
descriptor property reads inside the reviewed site-content condition rather
than unconditional authorization arguments that would reject authorized site
content.

The proof requires exactly one declaration each of `toolParams`,
`targetEventId`, and `authz` in that order. It retains both ordered unknown-tool
denials, rejects failed authorization and missing scopes before entering
dispatch, and keeps the dispatch inside the current audited-error `try`/`catch`.
The `targetEventId` binding has no other write and is passed unchanged as the
third authorization argument. `tool.descriptor.requiredScopes` is the
canonical frozen descriptor field and is passed directly as the second scope
argument. `[]`,
`undefined`, or a copied scope array is rejected as a scope substitution;
`ctx.eventId`, `null`, `undefined`, any other constant, a second `str(...)`, or
any other expression is rejected as a target substitution. The successful
branch must contain exactly one dispatch, and it must be the exact awaited call
`await tool.handler(toolParams, ctx, authz.eventId)`. There may be no assignment,
update, destructuring write, property write, alias write, or substitution of
`authz`, and no second direct, aliased, conditional, returned, or unawaited
handler call anywhere in `tools/call`. Replacing only the dispatch third
argument with `targetEventId`, `null`, `ctx.eventId`, or another event-id
literal fails only `unreadable MCP server consumer authority`, even though the
authorization call and denial remain unchanged. An unconditional tier of `"event"`,
`"read"`, or `tool.descriptor.tier`; unconditional `noEventTarget: true`; or
`noEventTarget: tool.descriptor.noEventTarget` without the site-content
exception fails
`unreadable MCP server consumer authority`. Replacing the list predicate's
legal `roleCanReach(...) || canUseSiteContentTool(...)` combination with `&&`,
`|| true`, a reordered widening, or another expression fails `unreadable MCP
registry consumer authority`. Denylist, scope, event-target, content-only, and
site-content checks remain independently mandatory. Both
paths consume registry entries attached to the exact shared descriptors by
bound import identity. A copied descriptor literal, locally shadowed helper,
missing list or call check, discarded result, changed argument, or
registry-only attachment fails with the affected consumer's authority-specific diagnostic.
The proof inspects no handler code beyond the bounded named frozen-fragment
declarations and their accepted direct local dependencies, and no unrelated MCP
module. It does not import the server, registry, handler, ACL, database, or
environment-reading module. Its closed-world conclusion depends on the
import/export restrictions above, not on an assertion about uninspected module
behavior.

The `tools/list` method must consume the exact bounded call
`toProtocolTools(toolsForPrincipal(ctx))`, with all three bindings resolving to
the inspected local declaration, inspected registry import, and current
request's `ctx` parameter respectively. There is no supported inline copy.
An inline filter over `REGISTRY`, `MCP_TOOLS`, or another source fails even if
its predicate text is identical, because only the bound `toolsForPrincipal`
result is list authority. Merely retaining an unused correct
`toolsForPrincipal` function is insufficient. `toProtocolTools(MCP_TOOLS)`,
`toProtocolTools(toolsForRole(ctx.role))`, and any other list source fail
`unreadable MCP server consumer authority` because they can advertise tools
that the call path rejects.

The proof continues through the resolved local `toProtocolTools` declaration
rather than stopping at that call expression. The sole accepted
declaration/body is:

```ts
export function toProtocolTools(
  tools: readonly McpToolDefinition[] = MCP_TOOLS
): Array<{ name: string; description: string; inputSchema: McpInputSchema }> {
  return tools
    .filter((tool) =>
      !isDeniedMcpTool(tool.name) &&
      BY_NAME.get(tool.name)?.descriptor.denied !== true)
    .map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    }));
}
```

The later implementation retains the compatible `= MCP_TOOLS` default so the
no-argument assertions in `tests/unit/mcp-capabilities.test.ts` and
`tests/unit/mcp-saved-segments.test.ts` remain unchanged; none may be deleted,
renamed, or weakened. The default is not list authority: binding identity
separately proves `tools/list` supplies exactly the bound
`toolsForPrincipal(ctx)` result. The body may only apply both denial filters to
the supplied/default parameter and map
each survivor's `name`, `description`, and `inputSchema` as shown, one output
per survivor in input order. Apart from the shown parameter default and exact
denial lookup, it may not close over, append, concatenate, spread, union, or reference `MCP_TOOLS`, `BY_NAME`,
`toolsForRole`, another registry/list source, or a second
`toolsForPrincipal` call. A discarded or shadowed parameter,
fallback, additional call/alias, or unresolved flow fails `unreadable MCP
server consumer authority`. Thus preserving the outer call spelling while
changing the resolved body cannot satisfy list authority. Compatibility never
lets the server omit its principal-filtered argument or advertise a denied tool.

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
This policy join occurs only after source-provenance validation has required each marker-valid source's own resolved/direct inventory tuples.
Manifest key equality cannot replace that earlier source/slot join or let one canonical source mask another source's omitted interceptor record.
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

Issue members are parsed into an ordered entry sequence (or insertion-ordered `Map`) directly from duplicate-aware tokens; they are never materialized in an ordinary object before duplicate and order validation.
Issue keys are canonical positive base-10 integers without leading zeroes, code-unit sorted by that preserved source order, and equal their record's `number`. Records contain only
`number`, state exactly `OPEN` or `CLOSED`, positive integer `revision`, and nonempty
`coverage`. Coverage keys are canonical route keys in code-unit order; each
value is a nonempty, unique, code-unit-sorted array of stable operation IDs.
Every gap route/operation appears in exactly one matching issue record, every
evidence coverage entry is used, and binding `evidenceRevision` exactly equals
that record's revision. After whole-file bounds, duplicate-aware JSON, and the
closed record schema, state is checked before revision, coverage, substituted,
or unused joins. `OPEN` continues to those joins. `CLOSED` emits exactly one
`invalid coverage gap evidence:` line per route/operation pair in that record's
nonempty `coverage`, whether or not a binding references it, with
`{"issue":<number>,"kind":"closed","operation":<operation>,"route":<route>}`,
and that record does not also emit coverage-mismatch, revision-mismatch,
substituted, or unused. For issue 190 covering `events` / `event.list`, changing
only `state` from `OPEN` to `CLOSED` therefore emits exactly
`invalid coverage gap evidence: {"issue":190,"kind":"closed","operation":"event.list","route":"events"}`.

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
`rationale.text` value, before the Unicode pipeline below. Decode it to Unicode
scalar values while rejecting every unpaired surrogate. Before normalization,
reject every scalar whose Unicode 16.0.0 general category is `Cc`, `Co`, or
`Cn`, and every permanently reserved noncharacter U+FDD0–U+FDEF or code point
whose low 16 bits are FFFE or FFFF. This complete raw-character policy rejects
all C0/C1 controls (not just CR, LF, and tab), private-use, unassigned, and
noncharacter inputs. Other assigned scalars, including substantive non-ASCII
letters and marks, proceed; `Cf` remains assigned input and is handled by the
normalization/removal rule below. Raw text must also equal its ECMAScript
`trim()` result, be nonempty, and have an embedded `rationale.route` canonical
key byte-for-byte equal to the containing binding key. Normalization is used
only for the empty/placeholder tests below and never replaces stored text or
creates a second serialized form.

The diagnostic route is exhaustive and does not depend on discriminator for a
structural defect. After whole-file bounds/JSON and the binding record's
discriminator are known, a missing or non-object rationale, missing or extra
`route` or `text`, or non-string member emits only
`unreadable reviewed bindings: docs/mcp-coverage-bindings.json: {"key":<key>,"kind":"malformed-rationale","path":"docs/mcp-coverage-bindings.json"}`.
The canonical kind spelling is always `malformed-rationale`. This route applies
equally to `exempt` and `redirect`, so missing or scalar `text` can never also
emit a semantic rationale diagnostic.

Only a structurally valid rationale enters the semantic checks. Their
deterministic canonical-JSON lines for `exempt` are:

- empty raw or normalized text:
  `invalid exemption rationale: {"key":<key>,"reason":"empty"}`;
- unpaired surrogate:
  `invalid exemption rationale: {"key":<key>,"reason":"unpaired surrogate"}`;
- forbidden scalar:
  `invalid exemption rationale: {"codePoint":"U+<uppercase-hex>","key":<key>,"reason":"forbidden raw code point"}`;
- surrounding padding:
  `invalid exemption rationale: {"key":<key>,"reason":"padded"}`;
- deny-set or bounded-family match:
  `invalid exemption rationale: {"key":<key>,"reason":"placeholder"}`;
- unequal embedded key:
  `invalid exemption rationale: {"key":<key>,"reason":"route mismatch","route":<route>}`.

The `redirect` discriminator substitutes the literal prefix
`invalid redirect rationale:` for `invalid exemption rationale:` in every
semantic diagnostic above; it does not change fields or reasons. Precedence is
whole-input bound/read/JSON failure, closed binding-record shape, rationale
structure (`malformed-rationale`), then the ordered semantic checks below.
Exactly one route applies to each rationale defect. These structural rules make
a rationale copied to a different route fail without inventing an independent
policy authority.

Raw stored-text validation always precedes normalization. After the structural
shape check, perform these checks in order: require the embedded route to equal
the containing canonical key; reject an unpaired surrogate; scan scalar values
left to right and reject the first forbidden scalar with its stable diagnostic;
require `text === text.trim()`; and require raw
text to be nonempty. A normalizer is never called before all those checks pass.
Only then may normalization decide empty output and placeholder membership.

The implementation reads only the four checked-in Unicode 16.0.0 evidence
files, integrity authority, signature, and reviewer public key named in the
input table. The
integrity authority has a closed schema `{ schemaVersion: 1, unicodeVersion: "16.0.0", files: [{ path, bytes, sha256 }] }`. Its sole base directory is `docs/design/fixtures/mcp-coverage/unicode-16.0.0/`.
The four `path` strings are exactly `CompositionExclusions.txt`, `DerivedNormalizationProps.txt`, `PropList.txt`, and `UnicodeData.txt`, sorted by `path`, with exact byte counts and lowercase 64-hex SHA-256 values. Reads join that base with only those literal strings. A `./` prefix, base-prefixed path, alternate slash, case, or spelling is
schema failure; evidence-read diagnostics name the same joined repository path. The canonical authority bytes carry a detached Ed25519 signature, verified with the checked-in reviewer public key before complete evidence-file byte counts/digests and Unicode data are checked. This proves only internal cryptographic consistency among the checked-in key, signature, integrity authority, and tables at that revision.
It detects table or authority drift while the checked-in key/signature pair is fixed; it does not prove approval identity or detect replacement of key, signature, authority, and tables together. Integrity-authority read, syntax, schema, signature, digest, or version failure uses only `unreadable Unicode integrity authority` with its exact path prefix; table read, syntax, digest, byte-count, truncation, or embedded-version failure uses only `unreadable Unicode evidence` with the table-directory prefix.

The guard rejects a missing signature, a signature invalid under the checked-in key, and tables inconsistent with the signed integrity authority. No current two-change ceremony, rotation sequence, or checked-in-key assertion is claimed as independent tamper authority. Authenticating the reviewer key is unresolved in **Open questions** and must be settled before implementation.

The four tables provide `NFKC_CF` mappings from `DerivedNormalizationProps.txt`, plus
`UnicodeData.txt`, `CompositionExclusions.txt`, and `PropList.txt` data needed
for trailing NFC, category, and property decisions.
Missing, malformed, mixed-version, or incomplete tables fail closed. Node's
current Unicode tables are not an authority.

Apply UAX #44 `toNFKC_Casefold` in this exact order: first canonically
decompose the complete scalar sequence to NFD using vendored decomposition and
canonical-combining-class data plus algorithmic Hangul decomposition; then map
each code point in that NFD sequence through Unicode 16.0.0 `NFKC_CF` (identity
where absent); finally canonically compose the complete mapped sequence to NFC
using vendored composition data, `CompositionExclusions.txt`, canonical
reordering, and algorithmic Hangul composition. Mapping raw code points before
NFD, normalizing each code point independently, or omitting final whole-string
NFC is nonconforming. Remove each resulting Unicode 16.0.0 general-category
`Cf` code point.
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
`n a`, `na`, `later`, `future`, `pending`, `none`, `coming soon`,
`not yet`, `not currently exposed`,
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
`not currently exposed waiting`; and `ᴺ/ₐ` -> `n a`. The first, third, and
fourth outputs are exact deny-set members; `n a add later` is rejected only by
the second bounded family. Unicode closure outputs are U+00DF -> `ss`,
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

The walker traverses all `src/app/`, not only physical `(admin)/organizer`, and
discovers configured `page.<extension>`/`route.<extension>` candidates. Before
interception, normalization, grouping, sibling, or shape checks, it selects one
active candidate per physical directory and leaf basename by the pinned
`tsx`, `ts`, `jsx`, `js` order; the first present file wins and lower-priority
same-basename files contribute nothing. Thus `page.tsx` wins over `page.js`,
which becomes active when `page.tsx` is removed. `page` and `route` remain
different basenames subject to the active page/handler collision rule. Missing,
unreadable, nonliteral, reordered, or `mdx` authority fails `unreadable
extension authority` before selection/traversal; files cannot repair it. The
public command never accepts `.mdx`. It derives the complete App Router URL,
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
2. Scan every raw retained segment in path order before group/slot removal and
select the first leading marker by Next's order `(..)(..)`, `(.)`, `(..)`,
`(...)`. Thus `(...)(admin)` selects `(...)`; `isGroupSegment` is used only by
later app-path normalization and cannot hide an interception prefix. An entire
segment equal to a selected marker is validated as bare only after step 3's
complete-path repeated-marker check.
3. Validate the complete raw path before splitting it. Count occurrences of
the exact selected marker substring without first calling `split(marker, 2)`.
If a second occurrence exists, including one embedded in overlapping later
marker text, emit `repeated-interception-marker` and stop processing that
source before target extraction, boundary validation, or climb resolution.
Only after uniqueness is proven, locate the single marker index and slice the
complete prefix and suffix. This reproduces Next's unique-marker split boundary
without computing from a truncated target.
Every retained segment whose text starts with `(.)`, `(..)`,
`(..)(..)`, or `(...)` is an interception construct for interception
resolution. It is also retained by Next's independent page-key normalization
when it does not end in `)`. After the first marker is selected, a later
marker-prefixed segment remains another interception construct: it is
`repeated-interception-marker` when it contains the selected marker substring,
and otherwise `invalid-interception`. These fail-closed cases produce no
resolved-target or direct-page key.
For a marker-free path, only then remove route groups and slots. For an
interception path, preserve the raw split boundaries, remove route groups and
named parallel slots from the intercepting base before counting climbs, resolve
the target, and then normalize the entire resolved target as Next's app-path
normalization does. That final normalization removes route-group and named-slot
segments on the intercepted side too; neither side's groups or slots consume an
interception climb. For a marker-free path, apply the same app-path
normalization to the ordinary URL path. If marker splitting leaves a target
whose segment/group boundaries cannot be modeled uniquely, fail
`ambiguous-interception` rather than dropping it. Preserve full source provenance,
including group and slot lineage on both sides, before the organizer filter.
Independently, for every marker-valid page or route source, derive the direct
page pathname from the complete raw app key, including its terminal `page` or
`route` leaf with extension removed, using the pinned Next 16.5.1
`normalizeAppPath` behavior: ignore empty segments, every segment whose first
character is `(` and final character is `)`, every named-slot segment, and a
terminal `page` or `route`; retain every other segment verbatim. Therefore a
selected prefix such as `(.)settings`, `(..)detail`, or `(..)(..)c` remains in
the direct pathname because the complete segment does not end in `)`. Apply
the same exact uppercase `%5F` decoding after this normalization. This direct
page derivation neither changes nor replaces interception resolution.
4. `(.)` starts from the intercepting route, `(..)` climbs one URL segment,
   `(..)(..)` climbs two, and `(...)` starts at the `src/app` URL root. Groups
   and slots consume no climb. Resolve and app-path-normalize the full target
   before filtering for `/organizer`. Thus
   `@modal/(...)(admin)/organizer/x/page.tsx` selects `(...)`; resolved and
   direct paths coincide at `/organizer/x`, but it contributes two records at
   key `x`: resolved kind `interceptor` and direct kind `slot`, both with
   source-specific `modal` provenance. The nested
   `(admin)/organizer/@modal/(...)(admin)/organizer/x/page.tsx` also selects
   `(...)`: root resolution normalizes `(admin)/organizer/x` to `/organizer/x`
   and key `x` (`interceptor`, slot provenance `modal`), while direct
   normalization yields the distinct direct key `organizer/x` (`slot`,
   `modal`). Neither record may replace the other. Conversely,
   `(admin)/organizer/feed/(.)/photo/page.tsx` contains an entire bare-marker
segment and emits kind `invalid-interception` rather than silently becoming
`feed/photo`. The closed mapping is: a climb above the normalized base emits
`over-climb`; an empty or absent split target emits
`missing-interception-target`; and an unresolvable split boundary emits
`ambiguous-interception`. The deterministic order is repeated selected marker
first, then bare-marker `invalid-interception`, missing target, ambiguous
boundary, another interception construct as `invalid-interception`, and only
then climb resolution and `over-climb`. Every invalid source therefore emits
exactly one kind, and repeated-marker precedence never depends on a truncated
target or on whether the same source would also over-climb.
After interception resolution and direct-page derivation, filter each pathname independently for `/organizer`. A valid marker source may therefore contribute two inventory records: its resolved interception target and directly served page pathname.
If both lie under `/organizer` with different organizer keys, retain both. If only the direct pathname lies under `/organizer`, retain it even when the target climbs outside. If only the resolved pathname lies under `/organizer`, retain its `interceptor` record with slot lineage, invent no direct organizer key for the marker path, and still require a separate marker-free canonical companion at that resolved key.
Thus `@modal/(...)organizer/x/page.tsx` contributes only interceptor key `x` with `modal` provenance; its direct normalized pathname is `/(...)organizer/x`, not under `/organizer`.
If both pathnames normalize to one exact key, do not merge them: retain the
resolved `interceptor` and lineage-derived direct record as separate complete
tuples. The direct tuple does not satisfy the required marker-free canonical companion. One shape is deliberately unsupported: when a group-terminated marker makes the keys coincide but physical lineage has no named slot, the direct record is `canonical` and configuration (B) cannot classify it. After deriving both mandatory tuples but before grouping, emit only
`invalid organizer route: {"kind":"unsupported-no-slot-grouped-interceptor","sourcePath":<source-path>}`. The source remains fail-closed with or without a marker-free companion; it is never relabelled `slot`. Named-slot root and nested forms remain supported.

Before exact-key grouping or the manifest join, derive the mandatory records for each marker-valid source and compare by the complete tuple `exactKey`, `sourcePath`, `kind`, and `slot`.
Every resolved pathname under `/organizer` must contribute that source's own `interceptor` tuple; another canonical or intercepting source with the same exact key cannot satisfy it. Omitting that tuple exits nonzero with exactly `organizer route resolved-key omission: {"exactKey":<resolved-key>,"sourcePath":<source-path>}` for the focused mutation.
Every distinct direct pathname under `/organizer` must likewise contribute its source-specific direct tuple; omitting it exits nonzero with exactly `organizer route direct-key omission: {"exactKey":<direct-key>,"sourcePath":<source-path>}`. No manifest entry, canonical companion, or record from another source can make either omission green.

For the nested `(...)(admin)` fixture, suppressing direct `organizer/x` takes the exact direct-key-omission route. Suppressing only resolved `x` while retaining canonical `organizer/x/page.tsx` and the nested source's direct `organizer/x` slot record emits only the resolved-key-omission diagnostic for key `x` and the nested source path.
Retaining the interceptor but removing its marker-free canonical `x` companion emits `organizer route exact-key collision:` with interceptor source provenance; the distinct direct `organizer/x` slot record cannot make that group valid.

Before inventory insertion, exact-key grouping, sibling checks, or URL-shape
derivation, validate every retained target and direct-page segment's dynamic
grammar. For an ordinary segment the only forms are `[name]`,
`[...name]`, and `[[...name]]`, where `name` is one or more code units and
contains none of `/`, `[`, or `]`. A segment containing either bracket that is
not exactly one of those forms is malformed. Empty-name forms `[]`, `[...]`,
and `[[...]]`, unmatched or extra brackets such as `[slug`, `slug]`,
`[[slug]]`, and `[...slug]]`, and nested bracket text all emit exactly
`invalid organizer route: {"kind":"invalid-dynamic-segment","sourcePath":<source-path>}`.
For a segment with the one selected leading marker, preserve the complete
marker-prefixed segment in the direct exact key, then strip exactly that marker
for dynamic parsing. In the pinned `getSegmentParam` order, recognize exact
`[[...name]]`, `[...name]`, or `[name]`; require the same nonempty-name grammar.
Any other bracket-bearing remainder is invalid. The resolved non-marker key and
direct marker-prefixed key remain separate records. The resolved record is
`interceptor`; the direct record is `slot` exactly when its physical lineage
contains a named slot and is `canonical` otherwise. Neither may replace the
other.
Marker diagnostics have precedence because marker resolution happens first;
for a marker-valid organizer source, invalid dynamic grammar has precedence
over sibling, collision, manifest, binding, and coverage checks. Each focused
malformed fixture therefore emits only this route diagnostic.

5. Preserve the exact normalized key and provenance for every source. First validate every mandatory resolved/direct tuple for each marker-valid source as specified above;
   this source-provenance check is independent of exact-key membership and precedes grouping. Then run two independent checks in this
   order. **Exact-key source multiplicity:** first group by exact key. One
   canonical source may
   coexist with sources from distinct named slots, and distinct named slots may
   coexist, but at most one source may occupy any slot. A canonical source may
   instead coexist with one valid intercepting companion for that exact key.
   Duplicate sources in one slot, two canonical pages, more than one
   intercepting companion, an active page/handler pair, implicit `children` plus
   `@children`, or another unmodeled source combination fails. Second run the
   URL-shape check below over the surviving exact-key groups. The permissions
   of the exact-key check never suppress a shape collision.

   The following closed classification removes any overlap in that rule. The
   resolved-target record from a source containing the selected interception
   marker is `interceptor`, even when its physical lineage also contains a named
   slot; its `slot` is retained only as provenance and is not counted as a slot
   source. The distinct direct-page record from that same source is `slot` when
   its physical lineage contains a named slot and otherwise `canonical`. A
   marker-free source in a named slot is `slot`; a marker-free source outside
   named slots is `canonical`. Thus one physical source may have different
   record-specific kinds, including two records at one coincident exact key.
   For one exact key only
   these configurations pass only after every marker source's mandatory tuple
   has been validated: (A) at most
   one `canonical` plus zero or more `slot` sources, at most one per distinct
   named slot, and no `interceptor`; or (B) exactly one marker-free `canonical`,
   exactly one `interceptor`, plus only the interceptor source's own direct
   `slot` tuple when its direct key coincides. Configuration (B) applies only with named-slot lineage; a coincident no-slot `canonical` has already failed the unsupported-shape diagnostic. The interceptor in (B) must be the exact
   source/slot tuple derived from its marker-valid source; an equal-key
   canonical or interceptor record from another source cannot substitute. Thus
   canonical plus
   `@modal/(.)...` passes, but adding `@drawer/(.)...` fails with all three
   sources. An interceptor without a separate marker-free canonical companion
   at that same exact key also fails. Neither a coincident direct tuple nor a
   distinct direct `slot` record at another key counts as that required
   marker-free canonical companion. This
   mandatory classification controls if the preceding summary could otherwise
   be read to count a named-slot interceptor twice.

**URL-shape collision:** comparison uses a second, derived key without changing the
exact inventory key. For each ordinary segment, `[name]` canonicalizes to `[]`,
`[...name]` to `[...]`, and `[[...name]]` to `[[...]]`; parameter names must be
nonempty and otherwise satisfy the pinned Next grammar. Static segments remain
literal. The three dynamic kinds remain distinct, but names within the same
kind do not: `events/[slug]` and `events/[id]`, equivalent catch-all names, and
equivalent optional-catch-all names have the same URL shape. Slot and
interception provenance are ignored for this comparison. For a direct selected
marker segment, strip the marker to derive kind/name, canonicalize that
remainder, then reattach the literal marker as a shape namespace. Therefore
`(.)[slug]` and `(.)[id]` share shape `(.)[]`, while neither joins ordinary
`[slug]` shape `[]`; exact direct keys always retain the marker. If one shape group
contains more than one distinct exact key, it fails even when those keys came
from different named slots or interception paths. If all sources in the shape
group have one exact key, only the exact-key source rules in step 5 decide
whether they may coexist. Every collision diagnostic reports the shape, the
exact key for every source (including equal spellings), and every source path;
different parameter names therefore report both distinct exact keys.

Optional catch-all comparison also expands ordinary or marker-prefixed
`[[...name]]` to its zero-segment
match. The guard applies the pinned Next `route-sorter` sibling rules only to
sources that share the same physical route-directory parent before route-group
and named-slot erasure. It never feeds slot-erased keys from different physical
parents into the sorter as if they were same-parent siblings. Those sources
continue to the independent exact-key and URL-shape checks. A canonical key `P` and
`P/[[...name]]` have the same specificity and fail as `organizer route
URL-shape collision` with shape `P`; this is true even though their nonempty
segment spellings differ. A direct `P/(.)[[...name]]` likewise zero-matches
`P` through this existing collision rule, while its nonempty shape retains the
marker namespace. At one physical parent, strip the selected marker before the
sibling comparison, so marker-prefixed and ordinary dynamic children use the
same derived kind/name. `[...name]` and `[[...other]]` (with either child
marker-prefixed) are
invalid required/optional catch-all siblings in either insertion order and fail
`invalid organizer dynamic siblings` with kind
`required-optional-catch-all`. Same-kind siblings with different parameter
names under one physical directory parent fail before shape comparison as
`invalid organizer dynamic siblings` with kind `slug-name-conflict`. The same
different names under `@modal` and `@drawer` do not enter that sibling check;
they fail the later parameter-name-erased URL-shape check instead. Matching
names across those slots retain one exact key and may pass under the exact-key
source rules.
The diagnostic `parent` is the normalized physical parent path relative to
`src/app`, not an organizer key: join the retained raw directory segments
through the dynamic segment's immediate parent with `/`, preserve route-group
and named-slot spellings verbatim, normalize filesystem separators to `/`, and
do not decode, erase groups or slots, or strip `organizer`. Thus
`(a)/organizer/events` and `(b)/organizer/events` are distinct parents, while
both dynamic children directly under either one are grouped together.
The contract never treats `[...id]` and `[[...id]]` as a passing distinct-kind
pair merely because their nonempty shapes differ.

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
| Package/lock/evidence versions or resolved-package integrity are absent, ranged, mismatched, or unsupported; config/authority/evidence is unreadable; wrapper flow or literal binding is ambiguous; a call, method call, mutation, or alias exposes any seed or transitively tainted config value outside the exact allowed chain | Fail with the stable authority or compatibility diagnostic, without executing config or using defaults |
| Descriptor, selected ACL, or exact consumer authority is missing, unreadable, unsupported, nonliteral, imported outside the closed allowlist, reachable through mutable lookup data, or not statically shared/enforced by the exact list and call consumers; an attachment owns or aliases any authorization field instead of reading its canonical `descriptor` property | Fail with the affected authority-specific diagnostic without importing a consumer, handler, ACL, database, or environment-reading module; attachment substitutes fail only `unreadable MCP registry consumer authority` before server parsing and the coverage join |
| Any closed input exceeds its byte/entry/depth cap, is truncated, or cannot be read or parsed under its closed schema | Fail with its authority-specific structured diagnostic before partial interpretation; an exact-boundary input continues |
| Unicode table/authority/signature/version is internally inconsistent under the checked-in key | Fail before normalization; signature verification proves only consistency under that checked-in key, not independent reviewer or tamper authority |
| Traversal is empty, incomplete, unreadable, cyclic, over budget, or encounters unsupported entry | Fail; never accept a vacuous or partial inventory |
| A valid static or dynamic/catch-all marker source has a resolved or direct organizer pathname | Require that source's own resolved interceptor tuple whenever its resolved pathname is under `/organizer`, independently of equal-key records from other files; retain its distinct direct tuple when the direct pathname is also under `/organizer`, even when the keys coincide. Emit the exact resolved- or direct-key omission diagnostic before exact-key grouping when either mandatory tuple is missing. When only the resolved pathname is under `/organizer`, retain the interceptor without inventing a direct organizer key. Every interceptor requires a separate marker-free canonical companion; a coincident direct tuple is not that companion. |
| Inventory/manifest/binding keys are duplicate, missing, extra, stale, noncanonical, or colliding | Fail the exact-key join with deterministic diagnostics and all provenance |
| Tool is unknown, effectively denied, unattached, above event-admin, wrong minimum role, missing a parsed default scope, wrong principal/target, or read-only for a write | Fail that route and operation |
| Exemption rationale is malformed, padded, contains an unpaired surrogate or forbidden raw scalar, is empty after normalization, is an exact/bounded-family placeholder, or is bound to a different route; redirect has those defects, operations, a changed/noncanonical/missing destination, or a cyclic/nonterminal chain | Fail from the sole binding policy source before unsafe normalization; exemptions and redirects never erase tools/gaps |
| Gap evidence is missing, non-open, substituted, unbound, unused, or revision-mismatched | Fail offline; history/title/live-state confirmation remains a checkpoint |
| Symlink escapes on any hop, breaks, cannot be inspected, or cycles | Fail before visiting target |
| Route construct cannot be normalized exactly | Fail once per source; repeated-marker detection precedes target extraction and over-climb, and every direct record uses physical named-slot lineage to choose exactly `slot` or `canonical`. A coincident group-terminated no-slot source emits only `unsupported-no-slot-grouped-interceptor`; do not guess, drop, relabel, or map to a nearby route. |

## Future seams and red-first acceptance matrix

The implementation keeps I/O at the edge:

- `readExtensionAuthority(...)` parses package, lock, evidence, config, and
  extension bytes and proves version, literal symbol, and wrapper dataflow;
- `readToolAuthority(...)` parses descriptor, selected ACL, all five exact MCP
consumer/advertising byte inputs, and only named frozen definition-fragment declarations
  resolved from registry imports, and proves list/call bindings without importing
  or executing a module;
- `walkAppRoutes(fs, appRoot, extensions)` performs complete traversal;
- `normalizeRoute(candidate, appRoot, organizerPrefix)` is pure and returns
  every source-specific retained resolved-target and direct-page record or the
  pinned resolved-key/direct-key omission diagnostic; it never reduces records
  to exact keys before checking source and slot provenance;
- `parseCoverage(rawManifest, rawBindings, rawEvidence)` is duplicate-aware and
  returns data only after complete closed-schema validation;
- `validateCoverage(...)` is pure and receives parsed policies/principal;
- the command composes seams and sets exit code.

Tests are red before each seam. Mutations change the real consumer or input,
not merely a helper or call-site string. All route paths below are relative to
`src/app`; every stated key is the organizer key after stripping `organizer`.

| Red-first acceptance or mutation | Required proof |
|---|---|
| Parse every table row with the repository's GFM documentation parser, including fixture cells containing rendered `\|`, `\|\|`, and `(roleCanReach \|\| canUseSiteContentTool)` | Every acceptance row has exactly the header's two cells, every catalog row has exactly three, and the rendered fixture cells retain the intended literal pipe text. Any unescaped code-span pipe, shifted cell, or truncated required-proof cell fails the docs-table structure check. |
| Public command runs with `DATABASE_URL` unset and production-shaped, a failing Git executable, and throwing wrapper/server modules | Byte-identical inventory/diagnostics; no forbidden code executes |
| Introduce unreadable bytes/syntax separately in every closed input, all five MCP consumer/advertising files including `_shared.ts`, each Unicode authority/signature/key, and one Unicode table | Each fails only its exact authority/path prefix; `_shared.ts` uses `unreadable MCP shared consumer authority`, and MCP advertising, Unicode key, table, package/config, and descriptor failures never masquerade as one another or fall through. |
| Give two diagnostics field values containing `/`, `=`, `[`, `]`, and `:`, then change only one named field while preserving all others | Each output is canonical JSON with named escaped fields; distinct tuples have distinct bytes and cannot be confused by delimiters |
| Set each closed input exactly at its byte/entry/depth cap with a valid bounded fixture, then exceed each dimension by one; separately truncate every input and run the three-row `package-lock.json` table above | Boundary fixtures proceed to semantics; over-cap uses reported size/configured cap, while truncation uses bytes read/expected size and the exact authority path. Every input fails before partial parsing with byte-identical `actual`/`kind`/`limit`/`path` fields. |
| Exact repository chain has the frozen literal `PAGE_EXTENSIONS` authority, one base object literal with `pageExtensions: [...PAGE_EXTENSIONS]`, imported Sentry receives base conditionally, imported BotID receives the Sentry result, and the final export is the exact BotID-result identifier | Passes static composition proof without wrapper execution; the effective mutable array is derived only by the exact boundary copy |
| Compile the accepted authority and exact Sentry-then-BotID chain with repository `tsconfig.json` (`strict: true`), Next 16.5.1 `NextConfig`, and the installed `withBotId` input type | The frozen inferred readonly array cannot be assigned directly, while `[...PAGE_EXTENSIONS]` assigns without a cast to `NextConfig.pageExtensions`; the Sentry conditional result is accepted by `withBotId` |
| Put same-basename `page.tsx` and `page.js` in one fake route directory, then remove `page.tsx`; separately make the pinned extension authority unreadable or reverse it to `js`, `jsx`, `ts`, `tsx` | Winner selection occurs before exact-key grouping: `page.tsx` alone contributes while present, and `page.js` becomes active when it is removed. An unreadable or reversed authority fails only `unreadable extension authority` before traversal; it never selects `page.js` under an unsupported order. |
| Extension array is empty, contains a nonliteral, duplicate, empty string, or leading-dot value, or uses `as const`, an assertion, annotation, identifier, computed value, or untrusted spread | Each fails `unreadable extension authority`; only the exact frozen literal shape is accepted authority |
| Extension binding or an alias is reassigned, indexed, or mutated by a method; the value is separately written or assigned after wrapping; final export spreads a wrapper result; local `drop()` replaces either wrapper; callees are reversed; or a Promise is passed to BotID | Each fails its authority-specific diagnostic; only the literal declaration and exact repository chain are supported |
| Exact top-level `poison(nextConfig)` precedes the valid wrapper chain; separately, exact `headers() { poison(nextConfig); return []; }` is nested in the base object | Each fails `unreadable Next config authority`; nesting outside the export dataflow cannot hide a protected-binding call |
| Call `drop(exportedConfig)` after the exact BotID wrapper; separately call `drop(sentryWrappedConfig)` before BotID, including each call inside `headers()` | Every case fails `unreadable Next config authority` through transitive taint; wrapper results cannot escape to a mutating helper |
| Run the complete real `next.config.ts` fixture with the sole future authority import/property added: cwd-derived Prisma paths/helper, tracing includes, transpile packages, turbopack, webpack, the three fixed image hosts plus exact `IMAGE_REMOTE_HOSTS`/`isIP` chain, env/redirects, exact `NEXT_PUBLIC_APP_ENV` staging robots branch, imported public-cache constants in their exact header values, exact `sentryDsn`, `SENTRY_ORG`/`PROJECT`/`AUTH_TOKEN`/`CI` options, Sentry conditional, and BotID export | The exact file passes the closed use-site proof; every real import, call, environment member, host, constant reference, and dataflow edge is modeled, and no shortened `options` identifier or omitted base property is a positive. |
| Independently change fixed hostname `utfs.io`, replace or remove `isIP`, change staging member `NEXT_PUBLIC_APP_ENV`, or replace one `PUBLIC_EVENT_HTML_CACHE`/`PUBLIC_MARKETING_ASSET_CACHE` reference; separately mutate a cwd path/helper use, ordinary base property, Sentry variable/field/condition, or move an allowed value into extension/computed/spread/assignment/unreviewed wrapper authority | Every mutant fails only `unreadable Next config authority: next.config.ts: <reason>`; no general host, import, path, environment, constant, call, config, or wrapper authority is admitted. |
| Move the same single `pageExtensions: [...PAGE_EXTENSIONS]` property after `webpack` and between other ordinary named properties without changing any expression | Both current ordering and reordered equivalent pass; property order is not authority |
| Import is aliased/duplicated, imported from the wrong module, locally shadowed, base property is shorthand/computed/duplicated, branch skips prior config, a call argument/method receiver/alias references either protected binding outside the exact allowed chain, or a direct/computed/spread/assignment/`Object.assign` flow can supply, override, or mutate `pageExtensions` | Static config binding fails, while a named property and its nested expressions proven not to reference either protected binding pass |
| An imported consumer attempts `PAGE_EXTENSIONS.push("mdx")` or indexed assignment; a separate consumer only reads with iteration/`includes`; then config uses the exact boundary copy | The mutation fixture fails TypeScript and a forced runtime mutation throws because the source is frozen; the read-only consumer compiles, and the effective copied inventory remains exactly `tsx`, `ts`, `jsx`, `js` |
| Root-package dependency, root-lock dependency, resolved-lock package, and framework-evidence versions all match `16.5.1`; each changes independently | The current exact tuple passes. Every one-component mutation fails the version diagnostic before any excerpt is decoded or parsed. |
| Resolved URL is exactly `https://registry.npmjs.org/next/-/next-16.5.1.tgz`, resolved and evidence integrity are exactly `sha512-xGxfPz9+YECp/Cc9ayKaIYvAJ9QvsHIcI3EI2dffX0f4XRN6JJTOGuys7zZVvQPfYCC5turaww9qfpUjrhGCHw==`; then mutate each independently or relabel different bytes as 16.5.1 | The exact current tuple passes. Every URL/integrity/relabel mutation fails `unsupported Next package integrity` with `evidenceIntegrity`, `resolvedPackageIntegrity`, and `resolvedPackageUrl` before any excerpt is decoded or parsed. |
| Use fixture `docs/design/fixtures/mcp-coverage/next-16.5.1.json` with every exact table path, including `dist/docs/app/api-reference/file-conventions/dynamic-routes.md` and `dist/docs/app/api-reference/config/next-config-js/pageExtensions.md`; then remove a member, change case, use `.mdx`, a numbered directory, or a `pages/` alternative | Exact existing `package/<sourcePath>` members from the pinned artifact pass the review checkpoint. Every missing or wrong literal path fails that checkpoint; no glob, fallback, installed tree, network source, or differently named fixture is accepted. |
| Root dependency version, resolved package version, lock integrity, or fixture version/integrity changes; a fixture adds `excerptSha256`/`sourceSha256`, exceeds the 64 KiB per-excerpt or 256 KiB total-fixture cap, or claims an upgrade with only locally edited text or installed/network docs | Version/integrity drift fails offline and unknown hash fields or cap violations fail closed; locally recomputing a hash cannot bless altered text because no adjacent self-hash is policy, and the artifact byte-comparison checkpoint remains mandatory |
| Use the exact ordered authority `tsx`, `ts`, `jsx`, `js` with all four same-basename `organizer/a/page.*` and `organizer/b/route.*`; then reorder it as `jsx`, `tsx`, `ts`, `js`, remove `ts`, or append `mdx` and provide matching files | Only the `tsx` winner for each basename enters inventory; lower-priority candidates do not become duplicate exact-key sources. Every reordered, missing, or added-extension mutant fails only `unreadable extension authority` before traversal; matching files cannot make another order or extension authoritative. |
| `(admin)/organizer/_private/page.tsx` and child | Raw directory subtree is traversed to the organizer branch then pruned; no keys |
| `(admin)/organizer/%5Fprivate/page.tsx` and `%5fprivate/page.tsx`, alone and together | Exact keys `_private` and `%5fprivate`; coexist without collision |
| `(admin)/organizer/events/%5Fagenda/page.tsx` with manifest `events/_agenda`, then `events/%5Fagenda` | First passes exact key; uppercase escape spelling is noncanonical and fails |
| `(admin)/organizer/events/%5fagenda/page.tsx` | Exact key `events/%5fagenda` passes |
| `(ops)/organizer/payouts/page.tsx` outside physical admin subtree | Root traversal yields exact key `payouts`; omission fails |
| `@modal/(...)organizer/x/page.tsx` outside the physical organizer subtree beside canonical `organizer/x/page.tsx`; then remove only the interceptor record or only the canonical companion | Only the resolved pathname lies under `/organizer`, so the marker-bearing source contributes `{"exactKey":"x","kind":"interceptor","slot":"modal","sourcePath":"@modal/(...)organizer/x/page.tsx"}`. Its direct normalized marker path contributes no organizer key, and no bogus direct record is invented. The canonical companion makes the exact-key group valid. Removing only the interceptor emits exactly `organizer route resolved-key omission: {"exactKey":"x","sourcePath":"@modal/(...)organizer/x/page.tsx"}`; removing only `organizer/x/page.tsx` emits the existing exact-key collision diagnostic for the uncompanioned interceptor. |
| Canonical `organizer/x/page.tsx` plus `@modal/(...)(admin)/organizer/x/page.tsx`; separately canonical `organizer/x/page.tsx` plus `(admin)/organizer/@modal/(...)(admin)/organizer/x/page.tsx`; named mutations `remove-only-root-resolved-interceptor` and `remove-only-nested-resolved-interceptor` | Marker-first parsing selects `(...)`. The root source contributes separate `x` tuples: `interceptor` and direct `slot`, each with its source path and `modal`; canonical plus both passes. The nested source contributes resolved `x` `interceptor` and direct `organizer/x` `slot`; canonical plus both passes. Each named mutation retains the canonical and direct tuple but removes only its source's interceptor, and must emit exactly `organizer route resolved-key omission:` for `x` and that source. Removing the resolved-target derivation branch must fail both mutations. Removing either direct tuple emits its source's exact direct-key omission; removing the canonical companion leaves the interceptor group invalid. |
| `(...)(admin)/organizer/x/page.tsx` alone, then with `organizer/x/page.tsx`; mutate its direct tuple by omitting it or relabelling it `slot` | The source-derived tuples are exactly `{"exactKey":"x","kind":"canonical","slot":null,"sourcePath":"(...)(admin)/organizer/x/page.tsx"}` and `{"exactKey":"x","kind":"interceptor","slot":null,"sourcePath":"(...)(admin)/organizer/x/page.tsx"}`; the second fixture additionally contains the marker-free companion. Both results emit only `invalid organizer route: {"kind":"unsupported-no-slot-grouped-interceptor","sourcePath":"(...)(admin)/organizer/x/page.tsx"}` and exit nonzero before grouping. Exact-result comparison kills omission and `slot` relabelling; the named-slot root/nested fixtures above remain green with direct kind `slot`. |
| Pin installed `interception-routes`, `get-segment-param`, and `route-regex` excerpts, then remove one or make `(.)[username]` match `[username]` | Evidence/schema fails or behavior fixture fails; interception prefixes remain regex-distinct from canonical dynamic segments. |
| `(ops)/organizer/events/[id]/page.tsx`, `[...slug]`, and `[[...slug]]` variants | Group disappears; exact dynamic spelling is preserved in organizer keys |
| `organizer/events/[slug]/edit/page.tsx` and `organizer/events/[slug]/view/page.tsx`; separately put `[id]/edit` and `[...rest]/view`, then `[id]/edit` and `[[...rest]]/view`, under different static parents | The same dynamic sibling plus different static tails is buildable and passes. Each ordinary-dynamic/catch-all pair is also physically separated before the dynamic segment and passes when otherwise unique. This row does not create differing same-kind dynamic siblings or combine required and optional catch-all siblings. |
| `organizer/events/@modal/[slug]/page.tsx` beside `organizer/events/@drawer/[id]/page.tsx`; repeat with `[...slug]`/`[...id]` and `[[...slug]]`/`[[...id]]` | The ordinary pair emits exactly `organizer route URL-shape collision: {"shape":"events/[]","sources":[{"exactKey":"events/[id]","kind":"slot","slot":"drawer","sourcePath":"organizer/events/@drawer/[id]/page.tsx"},{"exactKey":"events/[slug]","kind":"slot","slot":"modal","sourcePath":"organizer/events/@modal/[slug]/page.tsx"}]}`; catch-all pairs use their canonical shapes and the same field/source order. None emits `slug-name-conflict`. |
| Same-directory `organizer/events/[slug]/page.tsx` beside `organizer/events/[id]/page.tsx` | Emits exactly `invalid organizer dynamic siblings: {"kind":"slug-name-conflict","parent":"organizer/events","sources":[{"exactKey":"events/[id]","kind":"canonical","slot":null,"sourcePath":"organizer/events/[id]/page.tsx"},{"exactKey":"events/[slug]","kind":"canonical","slot":null,"sourcePath":"organizer/events/[slug]/page.tsx"}]}` before URL-shape comparison. |
| Put `[id]` and `[slug]` under each of `(a)/organizer/events` and `(b)/organizer/events`; separately put `[id]`, `[slug]`, `[eventId]`, and `[eventSlug]` together under `(a)/organizer/events` | The first run emits two deterministically sorted `slug-name-conflict` diagnostics whose `parent` values are exactly `(a)/organizer/events` and `(b)/organizer/events`; route-group erasure cannot collapse them. The one-parent run emits one diagnostic grouping all four conflicting sources under exactly `(a)/organizer/events`. |
| `organizer/events/@modal/[slug]/page.tsx` beside `organizer/events/@drawer/[slug]/page.tsx`; then place the same two sources in one slot | Distinct named slots share one exact key and pass both checks; duplicate sources in one slot fail exact-key source validation with both equal exact-key spellings and paths |
| Canonical `organizer/events/[slug]/page.tsx` plus its one valid intercepting companion; then two canonical pages, a page/handler pair, and implicit `children` plus `@children` | The canonical/intercepting pair shares one exact key and passes; every latter pair fails exact-key source validation with all exact keys and paths |
| `organizer/(..)secret/page.tsx` beside marker-free canonical `organizer/secret/page.tsx` | The marker source's interception target climbs outside `/organizer`, but pinned direct-page normalization retains exact key `(..)secret` as `canonical`; the companion contributes `secret`. A green inventory contains both exact keys. A run containing only `secret` must emit exactly `organizer route direct-key omission: {"exactKey":"(..)secret","sourcePath":"organizer/(..)secret/page.tsx"}` and exit nonzero. |
| `organizer/events/(.)[slug]/page.tsx` beside marker-free `organizer/events/[slug]/page.tsx`; the `(.)[...rest]`, `(.)[[...rest]]`, and `route.ts` variants are deferred to [the companion/sibling Open question](#open-question-intercepted-catch-all-companions) | The specified slug fixture inventories direct `events/(.)[slug]` as `canonical` and resolved `events/[slug]` as `interceptor`; omitting only the direct record emits exactly `organizer route direct-key omission: {"exactKey":"events/(.)[slug]","sourcePath":"organizer/events/(.)[slug]/page.tsx"}`. No green inventory or mutation result is required for the deferred variants before that question is settled. |
| Direct siblings `(.)[slug]`/`(.)[id]`, required/optional catch-all variants, ordinary `[slug]`, and parent beside `(.)[[...rest]]` | Marker remainders drive same-parent name/kind checks; direct same-kind names collide at marker-namespaced shapes, never merge with ordinary dynamic shape; required/optional siblings fail and optional marker catch-all zero-collides with parent. |
| `organizer/events/[slug]/photo/(..)detail/page.tsx` beside marker-free canonical `organizer/events/[slug]/detail/page.tsx` | The marker source contributes resolved target `events/[slug]/detail` as `interceptor` and direct-page key `events/[slug]/photo/(..)detail` as `canonical`; the companion makes the target group valid. A green inventory contains both exact keys. A run containing only `events/[slug]/detail` must emit exactly `organizer route direct-key omission: {"exactKey":"events/[slug]/photo/(..)detail","sourcePath":"organizer/events/[slug]/photo/(..)detail/page.tsx"}` and exit nonzero. |
| `@modal/(...)organizer/(..)secret/page.tsx`; separately `(admin)/organizer/events/@modal/(...)organizer/events/(.)settings/page.tsx` and `(admin)/organizer/events/[slug]/(.)photo/(..)detail/page.tsx` | Each contains a different marker-prefixed segment after the selected marker and emits only `invalid organizer route: {"kind":"invalid-interception","sourcePath":<exact-source-path>}`. None is accepted as its own literal canonical key. |
| Use `organizer/events/[]/page.tsx`, `organizer/events/[...]/page.tsx`, `organizer/events/[[...]]/page.tsx`, `[slug`, `slug]`, `[[slug]]`, and `[...slug]]` as separate fixtures | Each emits only `invalid organizer route: {"kind":"invalid-dynamic-segment","sourcePath":<exact-source-path>}` before sibling, collision, manifest, binding, or coverage checks. |
| `(admin)/organizer/feed/(.)/photo/page.tsx` | Bare marker overlaps route-group form and fails `invalid-interception`; it never inventories as `feed/photo` |
| `(admin)/organizer/a/(.)b/(.)c/page.tsx` | Emits exactly `invalid organizer route: {"kind":"repeated-interception-marker","sourcePath":"(admin)/organizer/a/(.)b/(.)c/page.tsx"}`; it never yields `a/b/c` or generic `invalid-interception`. |
| `(admin)/organizer/x/(..)y/(..)(..)z/page.tsx`; then `(admin)/(..)x/(..)organizer/page.tsx` and `(admin)/(..)organizer/(..)x/page.tsx`; separately ordinary `(admin)/(..)organizer/x/page.tsx` | The overlapping and both written-order sources emit exactly one `repeated-interception-marker` diagnostic for their own source path before any split or hypothetical over-climb; no truncated or invented key is computed. The ordinary single-marker source emits only `over-climb`. Separate absent-target and ambiguous-boundary fixtures emit only `missing-interception-target` and `ambiguous-interception`, respectively. |
| `(admin)/organizer/a/b/(..)(..)c/page.tsx` with canonical `organizer/c/page.tsx` | Single two-level marker contributes resolved target `c` as `interceptor` and direct-page key `a/b/(..)(..)c` as `canonical`; the companion makes the target group valid. A green inventory contains both exact keys. A run containing only `c` must emit exactly `organizer route direct-key omission: {"exactKey":"a/b/(..)(..)c","sourcePath":"(admin)/organizer/a/b/(..)(..)c/page.tsx"}` and exit nonzero. |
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
| Keep current-shape `const targetEventId = str(toolParams.eventId) ?? null` and pass that binding unchanged as the third `authorizeToolCall` argument | The server consumer use-site proof passes and the requested target—not principal context or a constant—reaches the pinned ACL body. |
| Compile and shape-check the single accepted `tools/call` program; then move `targetEventId` after authorization or add a second `const authz` | The accepted order declares `toolParams`, `targetEventId`, and `authz` once before use, preserves both authorization denials, dispatch, and the current audited-error catch edge, and compiles. The TDZ and redeclaration mutants fail the compile/AST fixture and cannot satisfy server consumer authority. |
| Independently replace the target initializer or authorization argument with `ctx.eventId`, `null`, `undefined`, another constant, a second `str(...)`, or any other expression; separately remove `authorizeToolCall`'s cross-event comparison | Each target substitution fails only `unreadable MCP server consumer authority`; the ACL-body mutation fails only `unreadable ACL authority`. |
| Keep the exact failed-authorization denial and successful dispatch `await tool.handler(toolParams, ctx, authz.eventId)` with no write to `authz` and no other handler call | The authorization-bound call path passes; exactly one handler receives exactly the event ID proven by `authorizeToolCall`. |
| In that positive body, replace only the dispatch third argument with `targetEventId`, `null`, `ctx.eventId`, or `"evt_other"`; separately assign to `authz` or add a second handler call | Every mutant fails only `unreadable MCP server consumer authority`; this dispatch proof runs after registry shape and before coverage joins, so no coverage diagnostic can mask it. |
| Keep the accepted `principalHasScopes(ctx, tool.descriptor.requiredScopes)` and its false-result denial | The server consumer use-site proof passes with the canonical frozen descriptor scope array. |
| Independently replace `tool.descriptor.requiredScopes` with `[]`, `undefined`, a copied array, an alias, or another property while every other gate remains exact | Each scope substitution fails only `unreadable MCP server consumer authority`. |
| Build definitions for descriptors whose `requiredScopes` is absent, `[]`, and `['expenses:write']`; keep every authorization read on `descriptor.requiredScopes` | The first two definitions have no own `acl.requiredScopes` key. The nonempty case has a distinct recursively frozen copy equal to `['expenses:write']` in order. All three remain byte-identical to current `aclForTool` presence/value behavior without claiming array identity. |
| For absent/empty scopes add a present `acl.requiredScopes` key; for nonempty scopes omit it, reuse descriptor identity, reorder/change it, or leave the copy mutable; separately read it from list, call, or coverage | Each presence/value/immutability or consumer mutation fails only `unreadable MCP registry consumer authority` before server parsing or coverage compatibility. Authorization continues to use only the canonical descriptor array. |
| Change `canUseSiteContentTool` to return true, drop its system-wide/event-tier/scope condition, or bypass its result in list/call | ACL or affected consumer authority fails; site-content authorization cannot widen system tools |
| Event-tier write with only parsed default scopes; then mark read-only or add `expenses:write` | First passes; each mutation fails mode/scope compatibility |
| Tool requires `noEventTarget` or content-only principal | Fails event-scoped API-key targeting/principal proof |
| Call raw-denylisted, unknown, and descriptor-only-denied names | Each returns byte-identical `-32601` `Unknown tool: <requested>`; denylist remains pre-lookup and descriptor denial is post-lookup but before authorization/dispatch. |
| Add a tool to the registry without an authority entry; change a valid event descriptor's tier to `system`, add required scope `expenses:write`, or set `noEventTarget: true`; import a new descriptor module or spread it into the registry; remove an authority descriptor while its attachment remains | Each mutation deterministically fails the registry consumer proof or the pinned event-admin coverage policy before route binding; no unlisted descriptor contributor is accepted |
| Capture the real current registry with exactly 11 top-level `REGISTRY` spreads over all 12 imported `MCP_*_TOOLS` arrays, including `MCP_TRACK_WRITE_TOOLS`, exactly 28 `makeDef(...)` call expressions total—21 direct `REGISTRY` element calls and seven nested in `.map` callbacks within spread elements—exported `new Map(...)` `BY_NAME`, and mapped `MCP_TOOLS`; then perform only the bounded attachment/facade refactor. Independently remove one top-level spread, and omit one entry while preserving every spread and imported array. | The baseline pins all three `makeDef` counts and the byte-identical definition snapshot before refactor; post-refactor definitions, order, handler identities, ACL fields, and list/call results are byte-identical and the closed final AST passes. The removed-spread mutant fails both the exact spread/call-expression census and definition snapshot. The omit-one-entry mutant retains the 11-spread/12-array and 28/21/7 call-expression census and fails the equivalence snapshot. Duplicating one item or retaining one spread, factory result, mutable map, mapped export, or second registry fails `unreadable MCP registry consumer authority`. |
| Keep the real server's exact named `SessionSpeakerServiceError` import from `./session-speaker-service` and current error dispatch; then remove or change that permitted edge, change its binding/use, or add `import "./extra-tools"`; separately export mutable `BY_NAME = new Map(...)` from the registry while importing a handler module | The unmodified import and dispatch pass without authorizing any other server module. Each permitted-edge or dispatch mutation and the extra side-effect import fail `unreadable MCP server consumer authority`; the mutable registry export fails `unreadable MCP registry consumer authority`. Runtime dispatch bytes and uninspected module admission cannot change. |
| Build a shallow-frozen attachment with copied `requiredScopes`, a shallow-copied descriptor, mutable nested `def`/input-schema data, `def: makeDef(...)`, `def: deepFreeze(makeDef(...))`, or an outer `Object.freeze` around an attachment containing one of those unresolved calls | Each fails `unreadable MCP registry consumer authority`; every lookup-reachable data value must be canonical or proven recursively frozen by the closed inline grammar before insertion |
| While retaining the canonical descriptor, add any independent literal, import, alias, copy, getter, or attachment-owned substitute for `tier`, `write`, `access`, `minRole`, `noEventTarget`, `siteContentScope`, `requiredScopes`, or `denied` | Each fixture fails only `unreadable MCP registry consumer authority` before server-consumer parsing and the coverage join, regardless of whether the substitute equals or differs from the descriptor value. The separately allowed direct `def.acl` property initializers remain the only compatibility copies. |
| Read bounded `src/lib/mcp-tools/_shared.ts` and evaluate every current `CFP_STATUSES`/`EVENT_STATUSES`/`SESSION_TYPES` `.join(", ")` and sole template substitution; mutate import, separator, method, expression, or callee | The real closed shared authority and descriptions pass without copied enums; unreadable/oversize/truncated shared bytes use only the shared prefix, and every expression mutation fails registry authority. |
| Reproduce `evaluate_saved_segment` from direct literal `MAX_SEGMENT_SAMPLE = 50`, then change only that shared literal to `51`; separately hard-code either description substitution or reference another imported fragment | The reproduced description changes both occurrences from `50` to `51` and remains green without guard constants. A hard-coded, unequal, aliased, or unapproved imported fragment fails closed; no general import evaluation is opened. |
| <a id="proof-update-event-name-mismatch"></a>Change only that imported fragment's direct literal `name` to `update_event`, or attach an unchanged `update_event` fragment to `MCP_COVERAGE_DESCRIPTORS.list_events` | Each mismatch fails only `unreadable MCP registry consumer authority` before lookup insertion; computed, aliased, copied, asserted, or mutated names fail at the same precedence. |
| Make either imported definition fragment mutable, reassign it, build it with a spread, alias or assert it, route it through a call or re-export, reference an imported dependency, or otherwise leave its recursive freeze unproven | Each fails only `unreadable MCP registry consumer authority`; allowlisting a handler module does not trust its data exports. |
| Build `def` and every nested schema object/array with the accepted inline recursive `Object.freeze` grammar; a synthetic allowlisted handler executes `BY_NAME.get(otherName).def.inputSchema.properties.eventId.type = "object"`, then `tools/list` runs again | The attempted write throws, the later protocol output retains the original schema and the same canonical `inputSchema` identity, and the fully frozen construction passes consumer proof |
| A synthetic allowlisted handler executes `BY_NAME.get(otherName).descriptor.requiredScopes.length = 0`, then a principal lacking the original scope calls `otherName` | The write throws, and the subsequent call remains denied by the unchanged canonical descriptor scope; handler execution cannot mutate later authorization |
| Run the accepted `tools/call` body with direct descriptor reads and exact `toolsForPrincipal` predicate | Descriptor denial, denylist, targeting, scopes, content-only and site-content gates pass; immutability and compatible defaulted mapper remain independently required. |
| Add a descriptor-only denied tool and run role/principal/protocol lists, default and supplied capabilities/grouping, manifest/API, organizer docs, call, and copied-definition cases | Tool is absent from every advertisement and refused on call. Non-denied supplied/copied definitions retain current output; registry-owned definitions use descriptor fields. |
| In separate list, call, audit, and manifest fixtures, replace only one canonical `write`, `access`, or `minRole` read/initializer with an equal literal, copied field, attachment field, local alias, or `def.acl` consumer read | Each one-field substitution fails only the owning consumer authority diagnostic; attachment/definition substitutions fail `unreadable MCP registry consumer authority` before server parsing, while a server-only consumer substitution fails `unreadable MCP server consumer authority`. |
| Use the post-refactor exact `toolsForRole` and `toolsForPrincipal` bodies with direct canonical descriptor reads for `denied`, `tier`, and `siteContentScope`, and with the three bound `../mcp-acl` predicates `isDeniedMcpTool`, `roleCanReach`, and `canUseSiteContentTool` at only their specified call sites | All descriptor reads, imported predicate bindings, and exact calls pass the registry import-use proof; no attachment-owned authorization value is accepted. |
| Spread `MCP_READ_TOOLS` into an attachment/registry; separately replace the imported `isDeniedMcpTool` binding with a local same-named function returning `false` while keeping the predicate text unchanged | Each fails only `unreadable MCP registry consumer authority`; neither an imported definition spread nor a false-returning local shadow can satisfy authority. |
| Replace the call tier conditional independently with unconditional `"event"`, `"read"`, or an attachment field; replace `noEventTarget` independently with `true` or an attachment field; replace the direct descriptor scope or denial read with an alias/copy; replace the list combination with `roleCanReach && canUseSiteContentTool` or append `\|\| true` | Every call mutation fails `unreadable MCP server consumer authority`; every list mutation fails `unreadable MCP registry consumer authority`; the separate attachment-shape precedence fixtures below fail earlier with only the registry diagnostic |
| Keep the legal site-content call path: exact `asSiteContent`, conditional `tool.descriptor.tier`, and `noEventTarget: asSiteContent \|\| tool.descriptor.noEventTarget === true` | Passes because the raw values are canonical descriptor property accesses within the reviewed condition; descriptor denial, denylist, scope, event-target, content-only, and site-content gates remain mandatory |
| Change `isContentOnlyPrincipal` to `return false`, invert it, delete its server condition, or move that condition after `authorizeToolCall`; keep all other gates exact | The ACL-body mutation fails `unreadable ACL authority`; deletion, inversion at the call site, or movement fails `unreadable MCP server consumer authority`; the unmodified position between `asSiteContent` and authorization passes |
| In `tools/list`, use `toProtocolTools(toolsForPrincipal(ctx))`; then replace it with `toProtocolTools()`, `MCP_TOOLS`, role list, or inline filter | Only bound principal call passes; compatible mapper default never weakens server list authority. |
| Enumerate the exact predicate survivors from the verified frozen `REGISTRY` and invoke `toolsForPrincipal(ctx)` | Returned object identities and names equal exactly those canonical survivors in registry order, with no extra entry. |
| Preserve the exact `toolsForPrincipal` predicate but append/spread a definition from another registry, `MCP_TOOLS`, or a later statement | Fails only `unreadable MCP registry consumer authority`; preserving the predicate cannot widen list authority. |
| Leave `toProtocolTools(toolsForPrincipal(ctx))` unchanged but change the resolved `toProtocolTools` body to discard its parameter and return/map `MCP_TOOLS`, or concatenate/spread `MCP_TOOLS`, `toolsForRole(...)`, or another hidden source into the result | Each fails only `unreadable MCP server consumer authority`; preserving the outer call cannot hide a second list source |
| Keep existing no-argument `toProtocolTools()` assertions in both named unit suites and add descriptor-denial cases | Assertions remain, default stays compatible, and both raw/descriptor denials filter; deletion, weakening, or default removal is nonconforming. |
| Remove or shadow any required ACL helper at list or call, attach a copied/restated descriptor instead of the shared object, remove either consumer attachment, or leave an authority descriptor unattached | Exact raw consumer mutation fails the affected consumer authority; no unrelated MCP input is read |
| Manifest route is missing/extra/duplicated, binding key is missing/extra/duplicated, or two inventory sources normalize to a forbidden collision | Deterministic exact-key join fails before policy validation; manifest contains no duplicated discriminator/value state |
| Keep issue 190 structurally valid with `state: "OPEN"`, revision 1, and exact `events` / `event.list` coverage; then change only state to `CLOSED` | `OPEN` passes state validation and continues to the exact joins. `CLOSED` emits only `invalid coverage gap evidence: {"issue":190,"kind":"closed","operation":"event.list","route":"events"}` before revision, coverage, substituted, or unused diagnostics. |
| Parse issue entries written in source order `"190","20"`; then write `"20","190"` and duplicate `"190"` | The UTF-16 code-unit order passes only while duplicate-aware ordered entries/Map retain source order. Numeric object-enumeration order fails the positive; the numeric-order negative and duplicate key fail before ordinary object materialization or joins. |
| Change the OPEN issue key/number/revision/coverage independently | Missing, substituted, unused, coverage mismatch, and revision mismatch each use their single catalog diagnostic after the earlier structural/state precedence. |
| Add `title` or `url` to issue evidence; derive canonical URL for issue 190 | Unknown fields fail; derivation is exactly `https://github.com/The-AIE/Conference-OS/issues/190` |
| Lower/reuse revision while changing binding to same value | Offline positive/equality check is transparent; mandatory independent history checkpoint rejects it |
| Redirect gains operation, has a missing target or self-link, forms A -> B -> A or A -> B -> C -> A, or the walk otherwise exhausts without a non-redirect terminal | Each fails through the public command with the traversed path |
| Redirect A -> B -> C where C is a valid tools, reviewed exemption, or open-gap terminal; then `.` destination changes from `events` or `events/[slug]` changes from `events/[slug]/analytics` | The finite chain passes normal terminal validation; either pinned-destination mutation fails |
| For both exemption and redirect key `reports`, separately omit rationale, make it non-object, omit `route`, omit `text`, add one field, make `route` non-string, and make `text` non-string | Every structural fixture emits only `unreadable reviewed bindings: docs/mcp-coverage-bindings.json: {"key":"reports","kind":"malformed-rationale","path":"docs/mcp-coverage-bindings.json"}`. None emits an exemption, redirect, or catalog redirect-policy diagnostic. |
| For exemption key `reports`, separately use structurally valid `""`, `" reviewed "`, `"TBD - later"`, an unpaired surrogate, a forbidden scalar, normalized-empty punctuation, and `{ "route": "events", "text": "Reviewed read-only report" }`; repeat every case as redirect | Each semantic fixture takes exactly its ordered route: `empty`, `padded`, `placeholder`, `unpaired surrogate`, `forbidden raw code point`, `empty`, or `route mismatch`. Exemption uses `invalid exemption rationale:` and redirect uses `invalid redirect rationale:` with the same exact canonical fields; none uses `malformed-rationale`. |
| <a id="proof-rationale-control-characters"></a>For exemption key `reports`, use separate JSON strings `"a\u0001b"`, `"a\u0009b"`, `"a\u000ab"`, and `"a\u000db"`, then strings containing an unpaired surrogate, private-use U+E000, unassigned U+0378, noncharacter U+FDD0, or U+10FFFF; repeat as redirect rationales | No C0/C1 control is exempt: tab U+0009, LF U+000A, and CR U+000D are rejected exactly like U+0001. The four exemption fixtures emit respectively `invalid exemption rationale: {"codePoint":"U+0001","key":"reports","reason":"forbidden raw code point"}`, then the same bytes with `U+0009`, `U+000A`, and `U+000D`; redirect fixtures substitute the literal prefix `invalid redirect rationale:`. The surrogate uses reason `unpaired surrogate`; every other forbidden scalar uses its uppercase code point before normalization. |
| Use substantive assigned Unicode text `Crème brûlée — 東京` in a route-matched, unpadded rationale | Raw-character validation passes; later normalization and placeholder rules decide it without an ASCII-only restriction |
| Keep `{ "route": "reports", "text": "Reviewed read-only report" }` only in its `reports` binding and change no second rationale source; separately run a normalization-first implementation against the padded/control cases | The substantive rationale passes structural and placeholder rules; the normalization-first implementation fails this matrix because it would erase padding or controls before their pinned diagnostics |
| Checked-in Unicode 16 evidence normalizes `™`, `℠`, and `☃` | Exact full-pipeline outputs are `tm`, `sm`, and `""`; `tm` and `sm` are exact deny members, while `☃` is rejected by the empty-output rule |
| Load the authority with exactly `CompositionExclusions.txt`, `DerivedNormalizationProps.txt`, `PropList.txt`, and `UnicodeData.txt` relative to the pinned base; then add `./`, embed the base, change slash/case/spelling, or resolve from another base | Only the four literal strings joined to `docs/design/fixtures/mcp-coverage/unicode-16.0.0/` pass. Every alternate authority spelling fails schema validation, and table diagnostics use those same joined repository paths. |
| Alter a Unicode table while holding authority fixed; alter the authority without a signature valid under the checked-in key; or substitute an invalid signature; separately replace the key, signature, authority, and tables together | The first three fail the evidence/authority checks. The all-at-once replacement can be internally consistent and is therefore not claimed to fail; it demonstrates why checked-in signature verification alone is not tamper authority and why implementation remains blocked on the Open question. |
| Trace `Å` and `A◌̊`, `a◌́◌̣` and `a◌̣◌́`, and Hangul `각` and Jamo `각` through instrumented normalization | Each pair has the pinned NFD intermediate (including canonical mark order or algorithmic Jamo decomposition), per-code-point `NFKC_CF` mapping only after NFD, and one whole-string NFC result; a raw-first, per-code-point-normalizing, non-reordering, or non-Hangul implementation fails even if an incidental final sample matches |
| `—`, `...`, `\u200b`, `﹣`, `~`, `+`, `\|`, `^`, `=`, `$`, `☃`, and `-->` | Every exact normalized output is `""` and is rejected by the empty-output rule |
| `n/a`, `n/a - add later`, `not currently exposed: waiting`, and `ᴺ/ₐ` | Exact outputs are `n a`, `n a add later`, `not currently exposed waiting`, `n a`; the second is rejected only by bounded family two and the others by the exact set. |
| U+00DF, U+0130, U+01F0 | Exact full-pipeline outputs are `ss`, U+0069 U+0307, U+01F0; NFKC+lowercase counterexample is pinned |
| `todo`, `tbd`, `TBD - later`, `TODO: wire up`, and `n/a for now`; remove the former redundant exact-set entries; then test longer substantive rationales | All five remain rejected only by the two bounded families, including `n a add later`; the substantive cases pass. Removing any bounded-family arm makes its mutation green and is killed even though the exact-set duplicates are gone. |
| Keep `package.json.devDependencies.typescript` and `package-lock.json.packages[""].devDependencies.typescript` exactly `^5`, and the exact `packages["node_modules/typescript"]` version `5.9.3`, resolved URL `https://registry.npmjs.org/typescript/-/typescript-5.9.3.tgz`, pinned integrity, and loaded compiler `5.9.3` | The exact lock-root tuple passes before any TypeScript AST parsing. |
| Relabel TypeScript bytes/version, move the lock declaration to root `dependencies` or another package/workspace, use a wrong resolved URL, or independently change loaded version, resolved version, integrity, root declaration, or lock declaration | Every mutant emits only `unsupported TypeScript compiler authority` with exactly `loadedVersion`, `lockDeclaration`, `resolvedIntegrity`, `resolvedUrl`, `resolvedVersion`, `rootDeclaration` in that order; wrong-root evidence cannot fall through to source parsing. |
| In a fixture whose canonical `MCP_COVERAGE_DESCRIPTORS.list_events` has `tier: "system"`, retain that exact descriptor and `def.name: "list_events"` but add attachment-owned `tier: "event"` | Fails only `unreadable MCP registry consumer authority` before server-consumer parsing or the coverage join; retained descriptor/name identity cannot bless the substituted event tier. |
| In a separate fixture whose canonical `MCP_COVERAGE_DESCRIPTORS.list_events` has `tier: "event"` and `noEventTarget: false`, retain that exact descriptor and `def.name: "list_events"` but add attachment-owned `tier: "system"` and `noEventTarget: true` | Fails only `unreadable MCP registry consumer authority` before server-consumer parsing or the coverage join; neither substituted scalar is a second authorization authority. |
| Retain only `descriptor: MCP_COVERAGE_DESCRIPTORS.list_events` and `def.name: "list_events"`; make every accepted authorization read a direct property access: `t.descriptor.denied`, `t.descriptor.tier`, `t.descriptor.siteContentScope`, `tool.descriptor.denied`, `tool.descriptor.tier`, `tool.descriptor.noEventTarget`, `tool.descriptor.siteContentScope`, and `tool.descriptor.requiredScopes` | The registry and server consumer-authority proofs pass, and the coverage join reads the same canonical descriptor for denial, tier, event-target, site-content, and scope policy. No attachment-owned authorization field exists. |
| Canonical `organizer/events/page.tsx` plus `organizer/events/[[...slug]]/page.tsx`; separately sibling `[...id]` plus `[[...id]]`, in both insertion orders | Canonical/optional pair emits `organizer route URL-shape collision: {"shape":"events","sources":[...]}` because zero segments match. Each required/optional pair emits `invalid organizer dynamic siblings` with kind `required-optional-catch-all`; none passes as distinct shapes. |
| Canonical `organizer/events/[slug]/page.tsx` plus `organizer/@modal/(.)events/[slug]/page.tsx`; then add `organizer/@drawer/(.)events/[slug]/page.tsx`; finally relabel only the modal direct record `canonical` | The modal direct record is byte-stably `{"exactKey":"(.)events/[slug]","kind":"slot","slot":"modal","sourcePath":"organizer/@modal/(.)events/[slug]/page.tsx"}` and canonical-plus-modal passes with its separate resolved interceptor and marker-free canonical companion. The drawer direct record is byte-stably `{"exactKey":"(.)events/[slug]","kind":"slot","slot":"drawer","sourcePath":"organizer/@drawer/(.)events/[slug]/page.tsx"}`; the permitted modal/drawer direct pair passes exact-key grouping, while their resolved target records produce the required three-source collision at `events/[slug]`. Relabeling the modal direct record `canonical` omits its mandatory `slot` tuple and fails with its exact direct-key-omission diagnostic before grouping. Neither direct record substitutes for the marker-free companion. |
| Parse all eight reproduced ACL bodies; then change only one returned `message` string, add a second `.includes` call, or remove the cross-event comparison | Baseline and message-only mutation have identical projected authorization AST and pass. Additional call and removed comparison fail only `unreadable ACL authority`; the complete listed calls are accepted, so unmodified authority never fails the former contradictory one-call rule. |
| Trigger one route, manifest, traversal, redirect, gap, collision, and tool-compatibility failure twice, including `/`, `=`, `[`, `]`, and `:` in field values | Every pair is byte-identical and matches the catalog's literal prefix, exact field set, null policy, canonical field order, source sort, and path order; changing one named field changes bytes. |
| Framework raw document is exactly 262,144 bytes, then 262,145; decoded `dynamic-routes` excerpt is exactly 65,536 UTF-8 bytes, then 65,537; run the 10,922 `\u0061` plus four-literal-`a` fixture | Exact boundaries proceed. Raw overflow emits the four-field `kind:"bytes"` fixture-path diagnostic. Decoded overflow emits exactly `unreadable framework evidence: docs/design/fixtures/mcp-coverage/next-16.5.1.json: {"actual":65537,"excerptId":"dynamic-routes","kind":"bytes","limit":65536,"path":"docs/design/fixtures/mcp-coverage/next-16.5.1.json"}`; escaped fixture decodes to 10,926 bytes and does not spuriously hit the excerpt cap. |
| Export recursively frozen `MCP_TOOLS` and frozen `BY_NAME` facade; retain server local values `handleMcpRequest`, `validateJsonRpc`, `listMcpCapabilities`, `toProtocolTools`, `groupMcpCapabilitiesByAccess`, `getMcpCapabilityManifest`, and `MCP_READ_ONLY_ACL`; retain only the specified registry value re-exports | The positive real-server export census passes, including the ACL binding from `./mcp-acl`, and mutation attempts still throw without changing later list/call behavior. |
| Add `export const AUTHORITY = MCP_COVERAGE_DESCRIPTORS`, another local value, or `export * from "./extra-tools"`; separately add another value re-export | Each extra authority/descriptor/value export fails only the affected consumer authority; server extras fail `unreadable MCP server consumer authority` and registry extras fail `unreadable MCP registry consumer authority` before runtime or coverage checks. |
| Resolve compatible defaulted mapper plus exact principal-supplied server call; then return/append another registry source | Defaulted direct calls and existing tests pass; hidden/widened server sources fail only server authority. |
| Walker returns zero | Empty traversal fails; no manifest can make it green |

The sole acceptance proofs for these deduplicated cases are the [name-mismatch proof](#proof-update-event-name-mismatch) and [control-character proof](#proof-rationale-control-characters) above. <a id="open-question-tools-call-order"></a> The former `tools/call` order question is resolved by the single declaration-valid normative program and compile/mutation fixture above; it is retained here only as an anchored resolution record and does not supersede that rule.

## Open questions

- **Reviewer-key authentication:** before implementation, choose and review authority independent of the mutable key/signature/integrity/table set. The unresolved choices are an independently anchored reviewer-key fingerprint (including its location and owner) or a predecessor-reviewed rotation policy whose predecessor is independently anchored.
  This round chooses neither. Until one is approved, checked-in Ed25519 verification proves only internal consistency under the checked-in key and provides no claimed tamper or reviewer identity authority.

The entries below supersede any implementation-ready or normative wording elsewhere on the same unsettled subject; their affected guard code remains blocked until the stated decision and proof are reviewed.

<a id="open-question-duplicate-reexports"></a>
- **Duplicate re-exports** ([r4923759560](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4923759560)): split type/value re-exports from one module are current valid input, but duplicate semantics are unspecified. Decide deterministic binding identity and allowed multiplicity; prove the real split form passes and duplicate/ambiguous value mutants fail before guard code.
<a id="open-question-supplied-array-acl"></a>
- **Supplied-array capability ACL** ([r4924615005](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4924615005)): compatibility reads attachment `acl` while descriptor-only authority forbids it. Decide whether supplied arrays carry canonical descriptors or use a separate compatibility boundary; prove existing callers pass and substituted ACL data cannot authorize.
<a id="open-question-site-content-scope"></a>
- **Site-content scope authority** ([r4924615011](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4924615011), [r4925692077](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4925692077)): forbidden descriptor imports force copied literals that can drift from ACL constants/grants. Decide one inspectable shared authority without opening handler imports; prove each literal/grant drift mutation fails both listing and call authorization.
<a id="open-question-audited-errors"></a>
- **Audited errors** ([r4924615014](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4924615014)): the closed attachment grammar omits runtime `auditedErrors`, risking public error-dispatch changes. Decide its canonical owner and attachment grammar; prove byte-identical current error dispatch and omission/substitution mutants.
<a id="open-question-acl-summary"></a>
- **ACL summary derivation** ([r4924615036](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4924615036)): `aclSummary` relies on uninspected `describeMcpAcl`, so advertised requirements can drift. Decide whether to inspect that helper or derive the summary from canonical descriptors; prove advertised output and authorization stay identical under drift mutants.
<a id="open-question-by-name-shape"></a>
- **Root `BY_NAME` shape** ([r4925692040](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4925692040)): existing tests use root fields that conflict with descriptor-only attachments. Decide a compatibility facade or coordinated test/API migration; prove current public behavior and deep immutability while rejecting attachment-owned authorization.
<a id="open-question-definition-grammar"></a>
- **Definition grammar** ([r4925692050](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4925692050)): current venue definitions use `Object.values`, joins, and conditional spreads tied to Prisma-derived values, outside the closed grammar. Decide a bounded evaluable grammar or reviewed frozen fragment; prove real definitions pass without hard-coded generated values and dynamic/unbounded forms fail.
<a id="open-question-behavior-summary"></a>
- **Handler-owned behavior summaries** ([r4925692056](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4925692056), [r4926841772](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4926841772)): imported fragments omit current `behaviorSummary` fields. Decide canonical ownership and allowlisted resolution; prove byte-identical protocol definitions plus omission and conflicting-owner mutants.
<a id="open-question-docs-route-response"></a>
- **Docs route response** ([r4925692066](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4925692066)): the manifest-only rule contradicts the real composite response. Decide which composite fields are authority and which are derived; prove the complete current response remains byte-identical and hidden capability sources fail.
<a id="open-question-http-entrypoint"></a>
- **HTTP MCP entry point** ([r4925692071](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4925692071)): closed inputs omit `src/app/api/mcp/route.ts` and principal/context construction. Decide the narrow entry-point authority and dataflow boundary; prove unauthenticated, cross-event, and principal-substitution mutations fail end to end.
<a id="open-question-page-extensions-boundary"></a>
- **`pageExtensions` proof boundary** ([r4925692085](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4925692085), [r4926841810](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4926841810)): proving one property currently pins unrelated config authority. Choose a narrow fail-closed slice that still catches every supply/override path; prove unrelated config edits pass while alias/spread/wrapper override mutants fail.
<a id="open-question-default-page-extensions"></a>
- **Default extension machinery** ([r4925692090](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4925692090)): `PAGE_EXTENSIONS` merely repeats Next defaults. Decide and justify either removing the runtime/config machinery or retaining it as reviewed explicit authority; prove winner selection and drift behavior for the chosen boundary.
<a id="open-question-intercepted-catch-all-companions"></a>
- **Intercepted catch-all companions** ([r4929981724](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4929981724)): `(.)[...rest]`, `(.)[[...rest]]`, and `route.ts` leave the marker-free companion and sibling relationship ambiguous. Before implementation, decide their deterministic inventories and outcomes, then add acceptance and mutation proofs for every companion/sibling ordering; no green result is specified meanwhile.
<a id="open-question-normalization-recomposition"></a>
- **Normalization recomposition** ([r4926841764](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4926841764)): the specified NFD/per-code-point `NFKC_CF` mapping may not yield NFC because mapped sequences are not re-decomposed before composition. Decide a Unicode-conformant whole-string pipeline; prove canonical order and NFC for expansion, combining-mark, and Hangul mutations.
<a id="open-question-descriptor-aliases"></a>
- **Redundant descriptor pairs** ([r4926841798](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4926841798)): `write`/`access` and `tier`/`minRole` can disagree across audit, capability, grouping, and docs. Decide one canonical field per concept or enforced equivalence; prove every consumer agrees and each one-field disagreement mutant fails.
<a id="open-question-unattached-diagnostic"></a>
- **Unreachable `unattached` diagnostic** ([r4926841825](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4926841825)): authority validation may fail before tool compatibility can emit it. Decide whether unattached is a reachable policy state or remove it from the catalog; prove exact precedence with an unattached fixture.
<a id="open-question-binary-resource-bounds"></a>
- **Binary resource bounds** ([r4926841833](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4926841833)): entry/depth semantics cover text/AST/JSON but not Ed25519 `.sig`/`.pub`. Define binary decoding, exact size/entry/depth accounting, and failure precedence; prove at-limit, over-limit, malformed, and trailing-byte fixtures.
<a id="open-question-noncanonical-redirect-diagnostic"></a>
- **Noncanonical redirect destination** ([r4926841842](https://github.com/The-AIE/Conference-OS/pull/770#discussion_r4926841842)): the exhaustive redirect catalog has no diagnostic kind for destinations such as `events/%5Fagenda`. Decide the exact kind and validation precedence; prove canonical/lowercase cases and uppercase-escape mutation bytes.

## One later implementation PR

Implementation is on HOLD until independent review resolves every Open question
above and updates the affected normative text and red-first matrix. This round
creates no guard, fixture, manifest, binding, authority, or runtime change.

The later focused PR must prove real-current-shape equivalence before coverage
and implement only reviewed boundaries with one normalization/policy path. It
must retain both coincident root tuples, both distinct nested tuples, both named
mutations, the exact session-speaker import/dispatch, repeated-first precedence,
direct-record kinds, marker-free companions, and deduplicated proofs.
Non-goals remain semantic tool/ACL changes, schema, workflows, dependencies,
secrets, hosted systems, deployment/repository settings, review gates, UI, and
automatic approval. The later PR says `Refs #190`; a green guard does not
prove every organizer capability agent-operable or finish #190.
