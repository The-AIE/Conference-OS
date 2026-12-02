# Install content pack

An install's prospectus copy, homepage section file, site chrome, and brand
assets live in a directory outside this repository. The product code loads
that directory at build time and at server boot. It does not fetch a private
git URL and it does not contain a deploy token.

The parser in `src/lib/content-pack.ts` is the schema. This page describes
what that parser accepts. A second schema file would drift.

`config/examples/content-pack/` is a fictional pack used by the tests. It is
not loaded unless `CONTENT_PACK_DIR` points at it.

## Environment

| Variable | When it is unset or blank | When it is set |
|---|---|---|
| `CONTENT_PACK_DIR` | Neutral pack. No pack prospectus, no pack homepage, no pack site chrome. The build passes. | Filesystem directory. A missing, unreadable, or invalid directory fails the build and fails Node boot. It does not fall back to the neutral pack. |
| `CONTENT_PACK_GIT_URL` | Ignored when it is unset or whitespace. | Any non-whitespace value fails the load. This process does not clone or fetch. |
| `SITE_CHROME_CONFIG` | Neutral chrome, unless the pack has a `siteChrome` file. | Direct chrome file from #392. If the pack also has `siteChrome`, the load fails with `conflict`. Use one source. |

A relative `CONTENT_PACK_DIR` is resolved from the process working directory.
A `NUL` byte, or a value that looks like a URL (`scheme:`), is rejected as
`invalid` before the filesystem is consulted.

`scripts/check-content-pack.ts` (the `prebuild` step) loads env files with
the same precedence as `next build` before it reads `CONTENT_PACK_DIR`.
A value already set in the process environment wins. `NODE_ENV=test` skips
`.env.local`, matching Next.js.

## Directory

```
pack.json
README.md          optional, not parsed
.gitignore         optional, not parsed
config/*.json      only the site chrome and homepage files named by pack.json
content/*.json     only the prospectus files named by pack.json
assets/            only when pack.json names it; every file must be a served type
docs/              not parsed and not served
```

`pack.json` is required. Any other top-level file fails the load, including a
file whose name is exactly `docs`. `.git/` is ignored. Any other dotfile outside
`docs/` fails, and a name that is `.env` or starts with `.env.` fails as a
forbidden file. A dotfile under `docs/` is an install note and is not served.

These basenames fail anywhere in the tree, including under `docs/`, in any
case: `security-headers.json`, `security-headers.js`, `security-headers.mjs`,
`security-headers.ts`, `headers.json`, `auth.json`, `auth.js`, `auth.ts`,
`auth.config.ts`, `clerk.json`, `middleware.ts`, `middleware.js`,
`vercel.json`, `next.config.js`, `next.config.ts`, `next.config.mjs`.

## pack.json

Object. `schemaVersion` must be the number `1`. `id` matches
`^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`.

Optional fields:

- `siteChrome`: a `config/*.json` path.
- `homepage`: a `config/*.json` path.
- `assets`: one directory name, not `config`, `content`, or `docs`.
- `prospectus`: an object of at most 50 entries. Each key is an event slug
  (`^[a-z0-9]+(?:-[a-z0-9]+)*$`). Each value is a `content/*.json` path.
  The document's `eventSlug` must equal the key.

Unknown fields fail. The size cap is 256 KiB, checked before the file is read
as text.

These keys fail anywhere in interpreted JSON, in any case: `securityHeaders`,
`headers`, `contentSecurityPolicy`, `content-security-policy`, `auth`,
`clerk`, `middleware`, `authConfig`, `protectedRoutes`, `env`, `csp`.
`__proto__`, `constructor`, and `prototype` fail as well. The keys are not
stripped. A document under `docs/` is not interpreted, so a playbook file
that contains a `headers` table belongs there and does not change product
headers.

Interpreted JSON is capped at 4,000 nodes. The walk that enforces the node
cap reports "too many fields" before an unknown-field error.

## Prospectus document

`GET /events/<slug>/sponsors/prospectus` and
`GET /events/<slug>/sponsors/prospectus/pdf` serve database pricing,
inventory, and the PDF only when this pack publishes that event's commercial
prospectus.

An install publishes those commercial terms by pointing `pack.json`
`prospectus` at a document for the event slug and setting that document's
`pdf` to `database`. The public page is then the database tier grid (prices,
add-ons, and booth availability) and the PDF route renders the database PDF.
The document is the publish mark. Its sections are not that page.

Every other state keeps commercial terms private, for every event:

- `CONTENT_PACK_DIR` is unset or blank. The loader uses the neutral pack.
- The pack has no `prospectus` entry for the slug.
- The document sets `pdf` to `withheld`.

The private page is the direct-contact notice when the event row exists, and
not-found when it does not. The notice says "Sponsorship opportunities" and
"Our team shares package details directly." The PDF route returns HTTP 410
HTML and does not query the database. A `withheld` document is the exception
on the page: the event must exist, and the page renders that document through
`src/components/pack-prospectus.tsx` instead of the direct-contact notice.
The component prints pack strings only. A package has no price field. That
file stays outside `src/components/prospectus/`, which is on the public-history
strip list.

There is no per-event database column for this switch.
`Event.showProspectusAvailability` only shows remaining-count labels on a
prospectus that is already published. It does not publish one. This pull
request does not add a column.

Fields: `eventSlug`, `title`, `eyebrow`, `lede`, `dates`, `contact`
(`label`, `href`, `note`), `nav` (section `id` and `label` only; no URL),
`sections` (1 to 16), `pdf`.

Optional `hero` is `{ src, alt }`. `src` is either `/content-pack/<path>`
whose extension is a served asset type, or an `https` URL with no
credentials. A `/content-pack/` hero must exist under the assets directory.

`contact.href` is `https`, `mailto`, or a same-site path. `javascript:`,
`http:`, a protocol-relative path, and credentials fail.

Strings are plain text. `<`, `>`, and C0 controls other than tab and newline
fail, so a pack cannot place raw HTML in the page. `&` and quotes are
allowed. The withheld PDF response escapes them.

Section `kind` is `prose`, `stats`, `packages`, `tracks`, `days`, or `list`.
Unknown fields fail. A package has no price field. `passes` and
`scholarships` are whole numbers.

`pdf` is `database` or `withheld`.

- `database` publishes the database price grid and the database PDF.
- `withheld` requires `withheldPdf` (`title`, `message`, `prospectusLabel`,
  `contactLabel`) and returns HTTP 410 HTML from that copy. The route does
  not query the database for a withheld document. The public page is the
  pack document, not the database grid.

There is no editorial PDF generator in this repository.

## Homepage file

`version` must be the number `1`. `sections` has 1 to 40 entries. Each entry
has `key`, `type`, `isVisible`, and `config`. `type` must be a homepage
section type. A duplicate key fails.

When that type has a parser, the stored config is the parser output. An
empty `TICKETS` config fails, including when `isVisible` is false. A
`SESSION_LIBRARY` config without `eventSlug` and `limit` fails the same way.
Remove an unused parsed section instead of supplying an empty configuration.
`MANIFESTO` fills product defaults and does not fail on an empty object.
`HERO` drops a slide it cannot use. Those two parsers are lossy; do not treat
a successful load as a byte-for-byte copy of the file.

A known type with no parser is kept as opaque JSON. The public homepage does
not read this file. See Known limits. Homepage section files are validated
even when a section is hidden.

## Site chrome

The pack's site chrome file uses the #392 chrome schema
(`parseSiteChromeJson`). Unknown chrome fields fail. Image paths inside
chrome are not existence-checked, the same as a direct `SITE_CHROME_CONFIG`
file.

## Assets

Files under the assets directory are served at `/content-pack/<relative-path>`
by `src/app/content-pack/[...path]/route.ts`. The response headers are fixed:

- `Content-Type` from the extension
- `Content-Security-Policy: default-src 'none'; script-src 'none'; style-src 'none'`
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Cache-Control: public, max-age=3600`

The file body cannot change those headers. A text mention of another policy
inside an SVG is still served with the product policy.

Served extensions: `svg`, `png`, `jpg`, `jpeg`, `webp`, `gif`, `ico`,
`woff2`, `txt`, `pdf`, `mp4`, `webm`. `js`, `html`, `css`, `json`, and `sh`
are not served. A file of an unserved type under the assets directory fails
the pack. The cap is 32 MiB; anything larger is rejected.

A symlink to a served file inside the pack is allowed. A symlink whose
canonical path is under `docs/` fails the pack and is not served. The same
rule applies to `pack.json` and to every declared JSON file: a canonical
path under `docs/` fails the pack before that file is parsed. A symlink
that leaves the pack fails. A symlink to a directory fails. The relative
path and the real path must be the same served content type, including
`.jpg` and `.jpeg`. A mismatch fails the pack. An asset name or reference
that contains `#`, `?`, or `%` fails the pack, because the browser would
not request that literal path.

Every pack file, including `pack.json` and prospectus JSON, is read from
one descriptor opened with `O_RDONLY` and `O_NOFOLLOW`. The descriptor must
be a regular file whose device and inode match the stat recorded when the
path was validated. A symlink, a different file, or a non-regular file
fails that read and its bytes are not returned. Where `O_NOFOLLOW` is
unavailable, the read fails closed.

No pack, a missing file, or a `..` segment is a 404. A pack that cannot be
loaded throws. It does not look like an empty asset tree.

`docs/` is not served. Asset reads reuse the validated inventory. A read
loads again when `CONTENT_PACK_DIR`, the working directory, or the text
reader changes, or when a pack directory or pack file mtime, ctime, or size
changes. Directories that are empty are part of that check. Each directory
is stamped before it is listed, so a file added later, including one created
while the pack is read, is visible on the next read. A failed reload throws
and does not serve the previous file.

## What a pack cannot change

Security headers come from `buildSecurityHeaders()`. Auth routes come from
`PROTECTED_ROUTE_PATTERNS`. Permissions come from `PERMISSION_MATRIX`. Clerk
keys stay in the environment. The loader does not assign `process.env` from
pack JSON. Edge middleware does not read the pack.

A pack that cannot be parsed fails `scripts/check-content-pack.ts` (the
`prebuild` step) with exit code 1 and the message `content pack failed:`.
The script does not print a success line after that failure. Node boot calls
`assertContentPackLoads()` from `instrumentation.ts` when
`NEXT_RUNTIME` is `nodejs`, before Sentry setup. An unset directory is
success.

## Deployment

Keep content in a separate directory. Treat that directory as a versioned
deployment input and check out the content at a pinned revision. The host
must make `CONTENT_PACK_DIR` point to that directory and keep it
readable by the Node.js process during the build and at runtime. This is the
same filesystem-readability requirement as `SITE_CHROME_CONFIG`.

Do not set `CONTENT_PACK_GIT_URL`. If the pack declares `siteChrome`, leave
`SITE_CHROME_CONFIG` unset. Store access credentials in the deployment
platform, never in the pack or this repository. Rehearse and promote the
application commit and content revision together so a rollback restores the
same pair.

On a traced host, including the directory in the deployed server bundle is
one way to make it readable. A host-mounted directory or volume is also valid
when it is available during both build and runtime.

Asset references change when a file moves into the pack:
`assets/brand/logo.svg` is served as `/content-pack/brand/logo.svg`. Verify
those URLs before removing an install's previous asset location.

## Known limits

- The homepage file is validated and stored on the pack object, but
  `src/app/(public)/page.tsx` still reads database homepage rows. Pack
  homepage content is not rendered there.
- `docs/` is neither parsed nor served. Keep install notes there only when
  the deployment process needs them.
- There is no editorial PDF generator. `pdf: "withheld"`, or no prospectus
  entry, keeps database prices out of the public prospectus routes.
  `pdf: "database"` publishes the database price grid and PDF.
- The generic prospectus is semantic HTML; install-specific component code
  and styles are not loaded from a pack.
- Assets larger than 32 MiB fail validation.
- Edge middleware does not read the pack.
- Site-chrome image paths are not existence-checked.
- `MANIFESTO` fills defaults and `HERO` may drop an unusable slide, so a
  successful load is not necessarily byte-for-byte equivalent to the source
  JSON.
- A known homepage type without a parser remains opaque JSON and is not
  applied to the public homepage.
- This repository does not fetch a Git URL. The deployment process supplies
  the versioned directory described above.
- `next.config.ts` traces only the product favicon. Other content is subject
  to the hosting setup described in Deployment.
- Pack tests check the route table and permission matrix in-process. They do
  not re-import those modules after changing `CONTENT_PACK_DIR`.
- Routes and permissions are defined in application code and cannot be
  changed by pack files.
