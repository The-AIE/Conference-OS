# Review #541: regional hub

The screenshots render the actual `PlaceTriangleMap` component with the repository's
compiled `src/app/globals.css` at 1280px and 390px. The standalone review page supplies
a dark background, Arial fallback font, 24px padding, and five fictional groups.
These are component screenshots, not a deployed event page. The SVG label and
coordinates, town clearance, and pointer behavior are also checked by `tests/unit/homepage-place-map.test.ts`.

- [Desktop](regional-hub-desktop.png)
- [Mobile](regional-hub-mobile.png)

For the seed interaction proof, run:

```sh
COS_REQUIRE_POSTGRES=1 npx vitest run --config vitest.integration.config.ts --maxWorkers=2 tests/integration/release-fixture-independence.test.ts
```

The existing harness creates a private local PostgreSQL database, replays the
committed migrations, and stops and removes it afterward. It does not use ambient
database credentials. The suite runs the main seed, adds its organization
prerequisite, then runs the Space Jam seed and the CSV booth importer.

The refreshed screenshots place the hub label above its diamond. Browser hit testing
at both widths confirms the center of the RTP hit circle resolves to the RTP light.
The diamond and its label both ignore pointer events.

The integration suite mocks only the Prisma factory so guarded exported entry points
construct harness-owned clients. There is no runtime test override in either seeder.


## Reserved demo contacts

The contact screenshots render actual returned markup from the prospectus and
sponsor-page tests at 1280px and 390px, using the repository's compiled stylesheet
and an Arial fallback. They are standalone page renders, with synthetic records
and no deployed layout or authentication session. Browser checks confirm that
the mailto and website links are visible at both widths; network requests were
blocked. The PDF and settings-save behavior are covered by tests.

- [Prospectus desktop](prospectus-contact-desktop.png) / [mobile](prospectus-contact-mobile.png)
- [Sponsor desktop](sponsor-contact-desktop.png) / [mobile](sponsor-contact-mobile.png)

Reproduce the rendering and save assertions with:

```sh
npx vitest run --maxWorkers=2 tests/unit/demo-contact-policy.test.ts tests/unit/public-prospectus-schedule-scholarship.test.ts
COS_REQUIRE_POSTGRES=1 npx vitest run --config vitest.integration.config.ts --maxWorkers=2 tests/integration/release-fixture-independence.test.ts tests/integration/demo-seed-coexistence.test.ts
```
