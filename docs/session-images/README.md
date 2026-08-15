# Session-image catalog foundation

`prompt-library.json` is the source-controlled prompt catalog for backlog B22
and issue #63. It contains 200 stable image slots: 20 per canonical track.
Several slots intentionally share a prompt and receive distinct deterministic
seeds in the dry-run plan; the file is not a claim of 200 unique prompt texts.

The catalog's `rocket_orange` token (and the locked `style_suffix` that embeds
it) is `#b93800`, the current All Things AI accent used by
`public/brand/allthingsai-favicon.svg`. That value was updated in place for
#1245 so future generations follow the live brand. Already-generated session
images may still show the retired `#ef8b39`; the library is no longer a
verbatim record of those historical prompts.

The server-only loader in `src/lib/session-images/catalog.ts` validates the
entire catalog before returning it. Validation covers the declared count,
stable IDs and filenames, canonical track names, 20 slots per track, bounded
strings, colors, and the locked style suffix. Real schedule labels such as
`Closing Keynote` map to the canonical `keynote` catalog; unknown labels map to
the existing public branded fallback.

## Dry-run planning

Print the first ten generic provider request plans:

```sh
npx --no-install tsx scripts/plan-session-image-batch.ts
```

Plan one bounded track batch or page through it deterministically:

```sh
npx --no-install tsx scripts/plan-session-image-batch.ts --track keynote --limit 20
npx --no-install tsx scripts/plan-session-image-batch.ts --track "Closing Keynote" --offset 10 --limit 10
```

Each invocation emits JSON to stdout only and is capped at 20 requests. The
planner reads no environment variables and contains no provider client,
network request, database access, storage integration, generation call, or
asset write. Redirecting stdout is an operator-controlled way to inspect or
compare a plan; the planner itself does not create output files.

## Deferred work

This foundation does not add a gallery picker or persist an assignment, and it
does not close #63. The full feature needs a dedicated asset model and a
nullable Session relation; it must not reuse `Session.slidesBaseUrl`, which is
the real slide-deck base path. That schema and the provider/storage pipeline
remain deferred (unrelated to #89, which reconciled Production migration
history and closed 2026-07-22). Issue #88 has already isolated Preview and
Development from Production.

The public session starfield remains the fallback until an approved, owned
16:9 image asset is available.
