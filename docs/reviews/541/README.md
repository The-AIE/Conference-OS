# Review #541: regional hub

The screenshots render the actual `PlaceTriangleMap` component with the repository's
compiled `src/app/globals.css` at 1280px and 390px. The standalone review page supplies
a dark background, Arial fallback font, 24px padding, and five fictional groups.
These are component screenshots, not a deployed event page. The SVG label and
coordinates are also checked by `tests/unit/homepage-place-map.test.ts`.

- [Desktop](regional-hub-desktop.png)
- [Mobile](regional-hub-mobile.png)

For the seed interaction proof, run:

```sh
COS_REQUIRE_POSTGRES=1 npx vitest run --config vitest.integration.config.ts --maxWorkers=2 tests/integration/demo-seed-coexistence.test.ts
```

The existing harness creates a private local PostgreSQL database, replays the
committed migrations, and stops and removes it afterward. It does not use ambient
database credentials. The suite runs the main seed, adds its organization
prerequisite, then runs the Space Jam seed and the CSV booth importer.
