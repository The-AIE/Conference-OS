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
`MANIFESTO` fills product defaults and does not fail on an empty object.
`HERO` drops a slide it cannot use. Those two parsers are lossy; do not treat
a successful load as a byte-for-byte copy of the file.

A known type with no parser is kept as opaque JSON. The public homepage does
not read this file. See Known limits.

The ATA homepage file `config/homepage/all-things-ai.json` (ATA `5c02f03`)
does not load as a pack homepage today. Its hidden `tickets` section has an
empty config, and its hidden `watch` (`SESSION_LIBRARY`) section does too.
The owner supplies a valid config, or removes the section, in the private
repo. The other parsed sections in that file match their parsers.

## Site chrome

The pack's site chrome file uses the #392 chrome schema
(`parseSiteChromeJson`). Unknown chrome fields fail. Image paths inside
chrome are not existence-checked, the same as a direct `SITE_CHROME_CONFIG`
file. The bundled `config/examples/site-chrome.example.json` is separately
checked by `tests/unit/site-chrome-config.test.ts`: every local asset path, icon
alias, and favicon probe must resolve to a shipped file. Its example links are
fictional; replace them with your own before using the file.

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
the pack. The cap is 32 MiB, which covers the ATA sizzle video and rejects
anything larger.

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

## Owner steps

These are not done by this pull request. The private repository does not
exist yet, and this repository has no token.

1. Create the private repository `The-AIE/ata-install-content`.
2. Put the ATA files listed below into that repository using this directory
   layout. Convert the prospectus and homepage into the JSON this parser
   accepts. Put `src/lib/ata-2027-playbook.json` under `docs/` so its table
   headers are not interpreted. Do not commit a token.
3. Create a read-only deploy token for that repository. Add the token only
   to the ATA Vercel project.
4. In the ATA deploy, check out one pinned commit into a directory and set
   `CONTENT_PACK_DIR` to that directory. Do not set `CONTENT_PACK_GIT_URL`.
   If the pack includes site chrome, do not also set `SITE_CHROME_CONFIG`.
5. Update references that still use the old public URLs. A file that moves
   from `public/brand/allthingsai-horizontal.png` to
   `assets/brand/allthingsai-horizontal.png` is served at
   `/content-pack/brand/allthingsai-horizontal.png`, not at
   `/brand/allthingsai-horizontal.png`. Check the deployed asset URLs
   before deleting the original files.
6. Publish the 2027 prospectus only when Mark wants it public. Until then,
   omit that event from `prospectus`, or set its document `pdf` to
   `withheld` so an editorial page can go live without database prices or
   the PDF. Set `pdf` to `database` only to publish the price grid and the
   PDF. An unset `CONTENT_PACK_DIR` withholds commercial terms for every
   event.

## Files that move to the private repository

Counted on 2026-11-25 from ATA `5c02f03` against this worktree. The #379
inventory prose said 116 docs and 51 public assets. The recount finds 117
docs paths and 64 public paths that exist only in ATA. Of the public paths,
50 are new served assets, 8 are brand files this repository once
contained (`ata-only-known`), `public/org-marks/SOURCES.md` is an install
note stored under `docs/` (Markdown is not a served type), and 5 are
Next.js starter SVGs that do not move. The class in parentheses is the
#379 inventory class (`ata-only-new` or `ata-only-known`). One venue-specific
photo is omitted from the copy list below because this repository does not
supply permission to redistribute it.

Source files, converted into pack JSON or stored under `docs/`. Not copied
by this pull request:

- `src/components/prospectus/atai-2027-prospectus.tsx`
- `src/components/prospectus/atai-2027-prospectus.module.css`
- `src/components/prospectus/atai-2027-content.ts`
- `src/lib/ata-2027-playbook.json` (store under `docs/`; do not parse it)
- `src/lib/atai-2027-public-content.ts`
- `config/homepage/all-things-ai.json` (reshape the two hidden sections
  described above)

Public assets (57):

- `public/2027/prospectus-web/ada-badge.webp` (ata-only-new)
- `public/2027/prospectus-web/adam-sullivan.webp` (ata-only-new)
- `public/2027/prospectus-web/chris-heivly.webp` (ata-only-new)
- `public/2027/prospectus-web/cover.webp` (ata-only-new)
- `public/2027/prospectus-web/david-winter.webp` (ata-only-new)
- `public/2027/prospectus-web/erkang-zheng.webp` (ata-only-new)
- `public/2027/prospectus-web/igor-jablokov.webp` (ata-only-new)
- `public/2027/prospectus-web/james-kaplan.webp` (ata-only-new)
- `public/2027/prospectus-web/victoria-vojnovich.webp` (ata-only-new)
- `public/2027/prospectus-web/whurley.webp` (ata-only-new)
- `public/brand/allthingsai-favicon.svg` (ata-only-known)
- `public/brand/allthingsai-horizontal.png` (ata-only-known)
- `public/brand/atai-favicon-v1/apple-touch-icon.png` (ata-only-known)
- `public/brand/atai-favicon-v1/favicon-16x16.png` (ata-only-known)
- `public/brand/atai-favicon-v1/favicon-32x32.png` (ata-only-known)
- `public/brand/atai-favicon-v1/favicon.ico` (ata-only-known)
- `public/brand/atai-favicon-v1/favicon.svg` (ata-only-known)
- `public/brand/atai-navigation-sky-v2.svg` (ata-only-known)
- `public/events/all-things-ai-2026/photos/ballroom-packed.webp` (ata-only-new)
- `public/events/all-things-ai-2026/photos/breakout-standing-room.webp` (ata-only-new)
- `public/events/all-things-ai-2026/photos/hallway-conversation.webp` (ata-only-new)
- `public/events/all-things-ai-2026/photos/hallway-track.webp` (ata-only-new)
- `public/events/all-things-ai-2026/photos/keynote-ballroom.webp` (ata-only-new)
- `public/events/all-things-ai-2026/photos/luis-packed-session.webp` (ata-only-new)
- `public/events/all-things-ai-2026/photos/welcome-sign.webp` (ata-only-new)
- `public/events/all-things-ai-2027/photos/downtown-raleigh-outdoor-stage.webp` (ata-only-new)
- `public/events/all-things-ai-2027/photos/downtown-raleigh-skyline-dusk.webp` (ata-only-new)
- `public/events/all-things-ai-2027/photos/downtown-raleigh-train-sunset.webp` (ata-only-new)
- `public/events/all-things-ai-2027/photos/downtown-raleigh-welcome-mural.webp` (ata-only-new)
- `public/events/all-things-ai-2027/photos/raleigh-room-to-grow.webp` (ata-only-new)
- `public/events/all-things-ai-2027/sizzle-poster.jpg` (ata-only-new)
- `public/events/all-things-ai-2027/sizzle.mp4` (ata-only-new)
- `public/org-marks/advanceautoparts.com.svg` (ata-only-new)
- `public/org-marks/amgen.com.svg` (ata-only-new)
- `public/org-marks/bandwidth.com.svg` (ata-only-new)
- `public/org-marks/basf.com.svg` (ata-only-new)
- `public/org-marks/db.com.svg` (ata-only-new)
- `public/org-marks/dukehealth.org.svg` (ata-only-new)
- `public/org-marks/epicgames.com.svg` (ata-only-new)
- `public/org-marks/fidelity.com.svg` (ata-only-new)
- `public/org-marks/fujifilmdiosynth.com.svg` (ata-only-new)
- `public/org-marks/ibm.com.svg` (ata-only-new)
- `public/org-marks/iqvia.com.svg` (ata-only-new)
- `public/org-marks/labcorp.com.svg` (ata-only-new)
- `public/org-marks/lenovo.com.svg` (ata-only-new)
- `public/org-marks/martinmarietta.com.svg` (ata-only-new)
- `public/org-marks/metlife.com.svg` (ata-only-new)
- `public/org-marks/ncsecu.org.svg` (ata-only-new)
- `public/org-marks/redhat.com.svg` (ata-only-new)
- `public/org-marks/syngenta.com.svg` (ata-only-new)
- `public/org-marks/unchealth.org.svg` (ata-only-new)
- `public/org-marks/wakemed.org.svg` (ata-only-new)
- `public/org-marks/wolfspeed.com.svg` (ata-only-new)
- `public/sponsors/allthingsopen.svg` (ata-only-new)
- `public/sponsors/seed/anthropic.svg` (ata-only-new)
- `public/sponsors/seed/databricks.svg` (ata-only-new)
- `public/sponsors/seed/openai.svg` (ata-only-new)

Docs (118):

- `docs/CODEX-HANDOFF.md` (ata-only-new)
- `docs/LAUNCH-CHECKLIST.md` (ata-only-known)
- `docs/active-work.md` (ata-only-new)
- `docs/agent-harness.md` (ata-only-new)
- `docs/agent-reference.md` (ata-only-new)
- `docs/archive/2026-07-27/2026-07-bigger-stuff.md` (ata-only-known)
- `docs/archive/2026-07-27/agent-wave-1.md` (ata-only-new)
- `docs/archive/2026-07-27/handoff-2026-07-23-grok-fanout.md` (ata-only-new)
- `docs/archive/2026-07-30/active-work-mutex-retired.md` (ata-only-new)
- `docs/ata-config-todo.md` (ata-only-new)
- `docs/ata/README.md` (ata-only-new)
- `docs/ata/brief/.gitignore` (ata-only-new)
- `docs/ata/brief/README.md` (ata-only-new)
- `docs/ata/brief/build/build.sh` (ata-only-new)
- `docs/ata/brief/build/build_report.py` (ata-only-new)
- `docs/ata/brief/build/report.css` (ata-only-new)
- `docs/ata/brief/data/freepaid.csv` (ata-only-new)
- `docs/ata/brief/data/zip-counts.csv` (ata-only-new)
- `docs/ata/brief/data/zip_places.csv` (ata-only-new)
- `docs/ata/brief/dist/All-Things-AI-Raleigh-Economic-Development-Brief.pdf` (ata-only-new)
- `docs/ata/brief/images/ballroom.jpg` (ata-only-new)
- `docs/ata/brief/images/breakout.jpg` (ata-only-new)
- `docs/ata/brief/images/builders.jpg` (ata-only-new)
- `docs/ata/brief/images/durhammayor.jpg` (ata-only-new)
- `docs/ata/brief/images/hallway.jpg` (ata-only-new)
- `docs/ata/brief/images/keynote-crowd.jpg` (ata-only-new)
- `docs/ata/brief/images/logos/p-aitinkerers.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-ato.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-au.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-cbhe.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-ced.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-cnm.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-codethedream.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-cwit.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-cyber.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-districtc.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-dukeie.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-echo.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-emilyk.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-girlscouts.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-hispanic.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-innovatecarolina.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-jobworks.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-leadershiptri.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-lfaidata.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-loadingdock.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-ncbiotech.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-ncidea.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-ncstateentre.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-npower.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-oin.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-raleighfounded.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-revtech.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-riot.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-sbtdc.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-sim.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-startupweek.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-twstem.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-veterans.png` (ata-only-new)
- `docs/ata/brief/images/logos/p-womeninbio.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-acorn.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-alpha.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-atolio.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-auth0.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-aws.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-coginiti.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-couchbase.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-crosscomm.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-duke.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-elastic.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-flox.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-gitbutler.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-gitlab.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-glean.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-ibm.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-infinitered.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-make.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-mlh.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-ncstate.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-neo4j.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-newstack.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-obot.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-redhat.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-scaledagile.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-stacklok.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-tidb.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-torc.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-unicorniq.png` (ata-only-new)
- `docs/ata/brief/images/logos/s-vonage.png` (ata-only-new)
- `docs/ata/brief/images/organizers.jpg` (ata-only-new)
- `docs/ata/brief/images/raleigh.jpg` (ata-only-new)
- `docs/ata/brief/images/training.jpg` (ata-only-new)
- `docs/ata/brief/images/whurley.jpg` (ata-only-new)
- `docs/ata/brief/manuscript.md` (ata-only-new)
- `docs/ata/legal-docs-todo.md` (ata-only-new)
- `docs/ata/legal/code-of-conduct.md` (ata-only-new)
- `docs/ata/legal/environmental-policy.md` (ata-only-new)
- `docs/ata/legal/privacy-policy.md` (ata-only-new)
- `docs/ata/legal/terms-and-conditions.md` (ata-only-new)
- `docs/ata/media-import-todo.md` (ata-only-new)
- `docs/concurrent-agents.md` (ata-only-new)
- `docs/events/ata-2027/nonprofit-letter.html` (ata-only-new)
- `docs/events/ata-2027/organizer-plan.html` (ata-only-new)
- `docs/events/ata-2027/sponsorship-prospectus.html` (ata-only-new)
- `docs/fleet-board.md` (ata-only-new)
- `docs/fleet-memory.md` (ata-only-new)
- `docs/handoff-claude-merge-2026-07-26.md` (ata-only-new)
- `docs/ip-hardening-briefing.md` (ata-only-new)
- `docs/process/fleet-doctrine-2026-08-10.md` (ata-only-new)
- `docs/process/outcome-ledger.jsonl` (ata-only-new)
- `docs/process/workflows/multi-lens-review.workflow.js` (ata-only-new)
- `docs/runbooks/agent-efficiency.md` (ata-only-new)
- `docs/runbooks/agent-qa-playbook.md` (ata-only-new)
- `docs/runbooks/ata-2026-recording-import.md` (ata-only-known)
- `docs/runbooks/ata-archive-export.md` (ata-only-known)
- `docs/runbooks/merge-cadence.md` (ata-only-new)
- `docs/runbooks/three-role-pr-workflow.md` (ata-only-new)
- `public/org-marks/SOURCES.md` (ata-only-new; store under `docs/`, not `assets/`)

## What does not move

Seed and import JSON is already in the production database. Delete it from
the ATA tree later; do not port it. This pull request does not delete it.

- `prisma/import-data/ata-2026-recordings.json`
- `prisma/seed-data/ata-2025-import.json`
- `prisma/seed-data/talk-speakers-2025.json`
- `prisma/seed-data/wp-schedule-2025.json`
- `prisma/seed-data/sessions-2026.json` (ATA's bytes differ; this repo's copy stays)
- `prisma/seed-data/speakers-2026.json` (ATA's bytes differ; this repo's copy stays)

Working files, not ported: `STATE.md`, `MEMORY.md`, `SPEC.md`,
`spec-review.log`, `output/`.

Next.js starter SVGs that happen to be absent from this tree and are not
ATA content: `public/file.svg`, `public/globe.svg`, `public/next.svg`,
`public/vercel.svg`, `public/window.svg`.

ATA code that is a product delta (analytics consent, scholarship, migration
tooling) is other phase-2 work. It is not a content pack.

## Known limits

- The homepage file is validated and stored on the pack object.
  `src/app/(public)/page.tsx` still reads database homepage rows. Pack
  homepage content is not what the public homepage renders.
- `docs/` is not imported. A playbook under `docs/` is not a product
  playbook.
- There is no editorial PDF generator. `pdf: "withheld"`, or no prospectus
  entry, is a short HTML 410, and the public page does not show database
  prices. `pdf: "database"` publishes the database price grid and the PDF.
- The generic prospectus is semantic HTML. The ATA CSS module and icon map
  are not ported.
- An asset larger than 32 MiB fails the pack.
- Edge middleware does not read the pack.
- `.git/` is ignored. `README.md` and `.gitignore` at the pack root are
  allowed and are not parsed.
- Site-chrome image paths are not existence-checked.
- `MANIFESTO` fills defaults. `HERO` can drop a bad slide. A successful
  load of those sections is not a byte-for-byte copy.
- A known homepage type with no parser is opaque JSON, and it is still not
  applied to the live homepage.
- This repository does not fetch a private git URL. A checkout of a pinned
  commit is an owner deploy step. An untested fetch would be a fail-open.
- `next.config.ts` traces the product favicon only. A dynamic
  `CONTENT_PACK_DIR` may be missing from a traced server bundle. The deploy
  has to make that directory available to the server the same way
  `SITE_CHROME_CONFIG` is available.
- The route table and the permission matrix are built in code. The pack
  tests assert the live functions while `CONTENT_PACK_DIR` points at a pack
  that asks for `ALLOWALL` in an unparsed doc. They do not re-import those
  modules after changing the environment inside the test process.
