/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  analyzeSource,
  areaKey,
  assessFunction,
  checkRepository,
  decideExit,
  GUARDS,
  parseBaseline,
  reconcileBaseline,
} from "./check-server-action-guards.mjs";

const FILE = "src/fixture-action.ts";

function source(body, extraImports = "") {
  return `"use server";
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
${extraImports}
${body}
`;
}

function run(text, file = FILE, options) {
  return analyzeSource(file, text, options);
}

function codes(result) {
  return result.violations.map((violation) => violation.code);
}

test("guarded export async function passes", () => {
  const result = run(source(`
    export async function saveThing() {
      await requireAdmin();
      await prisma.user.delete({ where: { id: "1" } });
    }
  `));
  assert.deepEqual(result.fatal, []);
  assert.deepEqual(result.violations, []);
});

test("guarded arrow function passes", () => {
  const result = run(source(`
    export const saveThing = async () => {
      const actor = await requireAdmin();
      await prisma.user.delete({ where: { id: actor } });
    };
  `));
  assert.deepEqual(result.fatal, []);
  assert.deepEqual(result.violations, []);
});

test("guard after a database call fails", () => {
  const result = run(source(`
    export async function saveThing() {
      await prisma.user.delete({ where: { id: "1" } });
      await requireAdmin();
    }
  `));
  assert.deepEqual(result.fatal, []);
  assert.deepEqual(codes(result), ["unguarded-await"]);
  assert.equal(result.violations[0].function, "saveThing");
});

test("missing guard fails", () => {
  const result = run(source(`
    export async function saveThing() {
      const name = "ada";
      return { name };
    }
  `));
  assert.deepEqual(codes(result), ["missing-guard"]);
});

test("public marker without a reason fails and is not a pass", () => {
  const result = run(source(`
    // server-action-guard: public —
    export async function subscribe() {
      await prisma.user.create({ data: { id: "1" } });
    }
  `));
  assert.equal(result.violations.length, 0);
  assert.equal(result.fatal[0].code, "public-marker-empty");
  assert.equal(result.fatal[0].function, "subscribe");
});

test("public marker with a reason passes", () => {
  const result = run(source(`
    // server-action-guard: public — newsletter signup has no account yet
    export async function subscribe() {
      await prisma.user.create({ data: { id: "1" } });
    }
  `));
  assert.deepEqual(result.fatal, []);
  assert.deepEqual(result.violations, []);
});

test("non-exported helper is ignored", () => {
  const result = run(source(`
    async function helper() {
      await prisma.user.delete({ where: { id: "1" } });
    }
    export async function saveThing() {
      await requireAdmin();
      return helper();
    }
  `));
  assert.deepEqual(result.fatal, []);
  assert.deepEqual(result.violations, []);
  assert.deepEqual(result.actions, ["saveThing"]);
});

test("stale baseline entry fails and a new violation fails", () => {
  const guarded = run(source(`
    export async function saveThing() {
      await requireAdmin();
    }
  `));
  const stale = reconcileBaseline(guarded.violations, [
    { file: FILE, function: "saveThing" },
  ]);
  assert.equal(stale.ok, false);
  assert.equal(stale.stale[0].function, "saveThing");

  const bare = run(source(`
    export async function saveThing() {
      return 1;
    }
  `));
  const unexpected = reconcileBaseline(bare.violations, []);
  assert.equal(unexpected.ok, false);
  assert.equal(unexpected.unexpected[0].function, "saveThing");

  const matched = reconcileBaseline(bare.violations, [
    { file: FILE, function: "saveThing" },
  ]);
  assert.equal(matched.ok, true);
});

test("arrow and export async function forms are both checked", () => {
  const result = run(source(`
    export async function saveDeclared() {
      await prisma.user.delete({ where: { id: "1" } });
    }
    export const saveArrow = async () => {
      await prisma.user.delete({ where: { id: "1" } });
    };
  `));
  assert.deepEqual(
    result.violations.map((violation) => violation.function).sort(),
    ["saveArrow", "saveDeclared"]
  );
});

test("a guard inside if does not cover the function", () => {
  const result = run(source(`
    export async function saveThing(cond) {
      if (cond) {
        await requireAdmin();
      }
      await prisma.user.delete({ where: { id: "1" } });
    }
  `));
  assert.equal(result.violations[0].code, "conditional-await");
});

test("a guard on both if branches still fails", () => {
  const result = run(source(`
    export async function saveThing(cond) {
      if (cond) {
        await requireAdmin();
      } else {
        await requireAdmin();
      }
    }
  `));
  assert.equal(result.violations[0].code, "conditional-await");
});

test("try { await requireAdmin() } then the write passes", () => {
  const result = run(source(`
    export async function saveThing() {
      try {
        await requireAdmin();
        await prisma.user.delete({ where: { id: "1" } });
        return { ok: true };
      } catch (error) {
        return { ok: false, error };
      }
    }
  `));
  assert.deepEqual(result.fatal, []);
  assert.deepEqual(result.violations, []);
});

test("a guard only in catch fails", () => {
  const result = run(source(`
    export async function saveThing() {
      try {
        await prisma.user.delete({ where: { id: "1" } });
      } catch (error) {
        await requireAdmin();
        return { error };
      }
    }
  `));
  assert.equal(result.violations[0].code, "unguarded-await");
});

test("an empty catch does not let a later database call pass", () => {
  const result = run(source(`
    export async function saveThing() {
      try {
        await requireAdmin();
      } catch (error) {
        void error;
      }
      await prisma.user.delete({ where: { id: "1" } });
    }
  `));
  assert.equal(result.violations[0].code, "guard-swallowed");
});

test("a database call in catch after the guard fails", () => {
  const result = run(source(`
    export async function saveThing() {
      try {
        await requireAdmin();
      } catch (error) {
        await prisma.user.delete({ where: { id: error } });
      }
    }
  `));
  assert.equal(result.violations[0].code, "data-on-failure-path");
});

test("await requireAdmin().catch still counts as the guard", () => {
  const result = run(source(`
    export async function saveThing() {
      const actor = await requireAdmin().catch(() => null);
      if (!actor) return { ok: false };
      await prisma.user.delete({ where: { id: "1" } });
    }
  `));
  assert.deepEqual(result.violations, []);
});

test("a database await inside the guard arguments fails", () => {
  const result = run(source(`
    export async function saveThing() {
      await requireAdmin(await prisma.user.findFirst());
    }
  `));
  assert.equal(result.violations[0].code, "unguarded-await");
});

test("an un-awaited prisma call before the guard fails", () => {
  const result = run(source(`
    export async function saveThing() {
      const pending = prisma.user.delete({ where: { id: "1" } });
      await requireAdmin();
      await pending;
    }
  `));
  assert.equal(result.violations[0].code, "data-call-before-guard");
});

test("a const inside a later branch does not shadow the guard", () => {
  const result = run(source(`
    export async function saveThing(cond) {
      await requireAdmin();
      if (cond) {
        const requireAdmin = async () => "nope";
        await requireAdmin();
      }
      await prisma.user.delete({ where: { id: "1" } });
    }
  `));
  assert.deepEqual(result.fatal, []);
  assert.deepEqual(result.violations, []);
});

test("a const in an earlier branch does not shadow the later guard", () => {
  const result = run(source(`
    export async function saveThing(cond) {
      if (cond) {
        const requireAdmin = async () => "nope";
      }
      await requireAdmin();
      await prisma.user.delete({ where: { id: "1" } });
    }
  `));
  assert.deepEqual(result.fatal, []);
  assert.deepEqual(result.violations, []);
});

test("a same-named local is not the guard", () => {
  const result = run(source(`
    export async function saveThing() {
      const requireAdmin = async () => "nope";
      await requireAdmin();
      await prisma.user.delete({ where: { id: "1" } });
    }
  `));
  assert.equal(result.violations[0].code, "shadowed-guard");
});

test("a guard imported from the wrong module fails", () => {
  const result = run(`"use server";
import { requireAdmin } from "@/lib/not-auth";
export async function saveThing() {
  await requireAdmin();
}
`);
  assert.equal(result.violations[0].code, "unguarded-await");
});

test("an unresolved requireAdmin fails", () => {
  const result = run(`"use server";
export async function saveThing() {
  await requireAdmin();
}
`);
  assert.equal(result.violations[0].code, "unguarded-await");
  assert.match(result.violations[0].detail, /not an imported/);
});

test("requireAdminApi is not a guard", () => {
  assert.equal(
    GUARDS.some((guard) => guard.name === "requireAdminApi"),
    false
  );
  const result = run(`"use server";
import { requireAdminApi } from "@/lib/auth";
export async function saveThing() {
  await requireAdminApi();
  await prisma.user.delete({ where: { id: "1" } });
}
`);
  assert.equal(result.violations[0].code, "unguarded-await");
});

test("getCurrentUser before a write is not a guard", () => {
  const result = run(`"use server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
export async function saveThing() {
  await getCurrentUser();
  await prisma.user.delete({ where: { id: "1" } });
}
`);
  assert.equal(result.violations[0].code, "unguarded-await");
});

test("headers() from next/headers may precede the guard", () => {
  const result = run(`"use server";
import { requireAdmin } from "@/lib/auth";
import { headers } from "next/headers";
export async function saveThing() {
  await headers();
  await requireAdmin();
}
`);
  assert.deepEqual(result.violations, []);
});

test("a local headers() does not skip the guard", () => {
  const result = run(`"use server";
import { requireAdmin } from "@/lib/auth";
async function headers() { return {}; }
export async function saveThing() {
  await headers();
  await requireAdmin();
}
`);
  assert.equal(result.violations[0].code, "unguarded-await");
});

test("headers() alone is still missing a guard", () => {
  const result = run(`"use server";
import { headers } from "next/headers";
export async function saveThing() {
  await headers();
}
`);
  assert.equal(result.violations[0].code, "missing-guard");
});

test("the exact public action limiter may precede a directly following auth guard", () => {
  const result = run(`"use server";
import { requirePageActor } from "@/lib/auth";
import { assertPublicActionRateLimit } from "@/lib/rate-limit";
export async function saveThing() {
  await assertPublicActionRateLimit("public:signup", "publicForm");
  await requirePageActor("/events/test/schedule");
}
`);
  assert.deepEqual(result.violations, []);
});

test("the public action limiter exception is exact and mutation-resistant", () => {
  const mutations = [
    {
      name: "another awaited helper before auth",
      imports: 'import { otherHelper } from "@/lib/rate-limit";',
      body: 'await otherHelper();\n  await requirePageActor("/events/test/schedule");',
    },
    {
      name: "renamed limiter export",
      imports: 'import { renamedPublicActionRateLimit } from "@/lib/rate-limit";',
      body: 'await renamedPublicActionRateLimit("public:signup", "publicForm");\n  await requirePageActor("/events/test/schedule");',
    },
    {
      name: "aliased limiter import",
      imports: 'import { assertPublicActionRateLimit as limiter } from "@/lib/rate-limit";',
      body: 'await limiter("public:signup", "publicForm");\n  await requirePageActor("/events/test/schedule");',
    },
    {
      name: "missing auth",
      imports: 'import { assertPublicActionRateLimit } from "@/lib/rate-limit";',
      body: 'await assertPublicActionRateLimit("public:signup", "publicForm");',
    },
    {
      name: "auth before limiter",
      imports: 'import { assertPublicActionRateLimit } from "@/lib/rate-limit";',
      body: 'await requirePageActor("/events/test/schedule").catch(() => null);\n  await assertPublicActionRateLimit("public:signup", "publicForm");',
    },
    {
      name: "auth not directly after limiter",
      imports: 'import { assertPublicActionRateLimit } from "@/lib/rate-limit";',
      body: 'await assertPublicActionRateLimit("public:signup", "publicForm");\n  const marker = true;\n  await requirePageActor(marker ? "/events/test/schedule" : "/");',
    },
    {
      name: "second await between limiter and auth",
      imports: 'import { assertPublicActionRateLimit } from "@/lib/rate-limit";\nimport { headers } from "next/headers";',
      body: 'await assertPublicActionRateLimit("public:signup", "publicForm");\n  await headers();\n  await requirePageActor("/events/test/schedule");',
    },
  ];

  for (const mutation of mutations) {
    const result = run(`"use server";
import { requirePageActor } from "@/lib/auth";
${mutation.imports}
export async function saveThing() {
  ${mutation.body}
}
`);
    assert.equal(result.violations.length, 1, mutation.name);
    assert.equal(result.violations[0].function, "saveThing", mutation.name);
  }
});

test("a file that does not opt into server actions is ignored", () => {
  const result = run(`
    import { prisma } from "@/lib/db";
    export async function saveThing() {
      await prisma.user.delete({ where: { id: "1" } });
    }
  `);
  assert.deepEqual(result.violations, []);
  assert.equal(result.actions.length, 0);
  assert.equal(result.serverFile, false);
});

test("a comment that mentions use server does not make a file an action module", () => {
  const result = run(`
    // There is no "use server" directive in this file.
    export async function saveThing() {
      return 1;
    }
  `);
  assert.equal(result.serverFile, false);
  assert.deepEqual(result.violations, []);
});

test("inline use server is checked even when the function is not exported", () => {
  const result = run(`
    export async function outer() {
      async function inner() {
        "use server";
        await prisma.user.delete({ where: { id: "1" } });
      }
      return inner;
    }
  `);
  assert.deepEqual(
    result.violations.map((violation) => violation.function),
    ["inner"]
  );
  assert.equal(result.inline.length, 1);
  assert.equal(result.actions.includes("outer"), false);
});

test("a use server string after a real statement is not a silent skip", () => {
  const result = run(`
    const ready = true;
    "use server";
    export async function saveThing() {
      return ready;
    }
  `);
  assert.equal(result.fatal[0].code, "misplaced-use-server");
  assert.equal(result.actions.length, 0);
});

test("a syntax error fails and is not an empty pass", () => {
  const result = run(`"use server";
export async function saveThing( {
`);
  assert.equal(result.fatal[0].code, "parse-error");
  assert.equal(result.violations.length, 0);
  assert.equal(
    decideExit({
      fatal: result.fatal,
      unexpected: [],
      stale: [],
      serverFiles: 1,
      actionCount: 1,
    }),
    2
  );
});

test("zero actions and a missing scan fail closed", () => {
  assert.equal(
    decideExit({
      fatal: [],
      unexpected: [],
      stale: [],
      serverFiles: 0,
      actionCount: 0,
    }),
    2
  );
  assert.equal(
    decideExit({
      fatal: [],
      unexpected: [{ file: FILE, function: "saveThing" }],
      stale: [],
      serverFiles: 1,
      actionCount: 1,
    }),
    1
  );
  assert.equal(
    decideExit({
      fatal: [],
      unexpected: [],
      stale: [],
      serverFiles: 2,
      actionCount: 3,
    }),
    0
  );
  assert.equal(
    decideExit({
      fatal: [],
      unexpected: [],
      stale: [],
      serverFiles: 0,
      actionCount: 4,
    }),
    2
  );
  assert.equal(
    decideExit({
      fatal: [],
      unexpected: [],
      stale: [],
      serverFiles: 3,
      actionCount: 0,
    }),
    2
  );
});

test("a broken baseline fails closed", () => {
  assert.equal(parseBaseline("{").ok, false);
  assert.equal(parseBaseline('{"entries":[{"file":"a.ts"}]}').ok, false);
  assert.equal(
    parseBaseline(
      '{"entries":[{"file":"a.ts","function":"a"},{"file":"a.ts","function":"a"}]}'
    ).ok,
    false
  );
});

test("a hyphen does not count as the public marker", () => {
  const result = run(source(`
    // server-action-guard: public -- newsletter signup
    export async function subscribe() {
      await prisma.user.create({ data: { id: "1" } });
    }
  `));
  assert.equal(result.fatal[0].code, "public-marker-empty");
});

test("a marker that is not the immediately previous line does not exempt", () => {
  const result = run(source(`
    // server-action-guard: public — newsletter signup
    /** docs */
    export async function subscribe() {
      await prisma.user.create({ data: { id: "1" } });
    }
  `));
  assert.equal(result.violations[0].code, "unguarded-await");
});

test("a wrapper that reads the database first does not cover the caller", () => {
  const wrapperFile =
    "src/app/(admin)/organizer/events/[slug]/promotions/actions/_shared.ts";
  const assessed = assessFunction(
    wrapperFile,
    `
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
export async function requireOrganizerEventAccess() {
  await prisma.event.findFirst();
  await requireAdmin();
}
`,
    "requireOrganizerEventAccess"
  );
  assert.equal(assessed.fatal.length, 0);
  assert.equal(assessed.problem.code, "unguarded-await");

  const caller = run(
    `"use server";
import { requireOrganizerEventAccess } from "./_shared";
export async function push() {
  await requireOrganizerEventAccess({ eventId: "e", slug: "s" });
}
`,
    "src/app/(admin)/organizer/events/[slug]/promotions/actions/google.ts",
    { wrapperStatus: new Map([["requireOrganizerEventAccess", false]]) }
  );
  assert.equal(caller.violations[0].code, "unguarded-await");
});

test("a wrapper that starts with a gate covers the caller", () => {
  const wrapperFile =
    "src/app/(admin)/organizer/events/[slug]/promotions/actions/_shared.ts";
  const assessed = assessFunction(
    wrapperFile,
    `
import { requireAdmin } from "@/lib/auth";
import { prisma } from "@/lib/db";
export async function requireOrganizerEventAccess() {
  const actor = await requireAdmin().catch(() => null);
  if (!actor) return { ok: false };
  await prisma.event.findFirst();
  return { ok: true };
}
`,
    "requireOrganizerEventAccess"
  );
  assert.equal(assessed.problem, null);

  const caller = run(
    `"use server";
import { requireOrganizerEventAccess } from "./_shared";
export async function push() {
  const access = await requireOrganizerEventAccess({ eventId: "e", slug: "s" });
  if (!access.ok) return access;
}
`,
    "src/app/(admin)/organizer/events/[slug]/promotions/actions/google.ts",
    { wrapperStatus: new Map([["requireOrganizerEventAccess", true]]) }
  );
  assert.deepEqual(caller.violations, []);
});

test("return impl() without a listed guard is a missing guard", () => {
  const result = run(`"use server";
import { searchAttendees as searchAttendeesImpl } from "@/lib/checkin-staff-actions";
export async function searchAttendees(eventId: string, query: string) {
  return searchAttendeesImpl(eventId, query);
}
`);
  assert.equal(result.violations[0].code, "missing-guard");
});

test("const binding of the guard and return await both pass", () => {
  const result = run(source(`
    export async function saveThing() {
      return await requireAdmin();
    }
    export const other = async () => {
      const actor = await requireAdmin();
      return actor;
    };
  `));
  assert.deepEqual(result.violations, []);
});

test("allowlist keeps the required names and the real project gates", () => {
  const names = new Set(GUARDS.map((guard) => guard.name));
  for (const required of [
    "requireAdmin",
    "requireSiteAdmin",
    "requireEventPermission",
    "requireAuth",
    "requireAuthorized",
    "requireRole",
    "requireEventMemberAction",
    "requireCheckinOrAdmin",
    "requireAdminOrDemoEvent",
    "requireOrganizerEventAccess",
  ]) {
    assert.equal(names.has(required), true, required);
  }
  for (const forbidden of ["requireAdminApi", "getCurrentUser", "resolveCurrentIdentity"]) {
    assert.equal(names.has(forbidden), false, forbidden);
  }
});

test("area key groups event slug routes by the top-level area", () => {
  assert.equal(
    areaKey("src/app/(admin)/organizer/events/[slug]/checkin/actions.ts"),
    "src/app/(admin)/organizer/events/[slug]/checkin"
  );
  assert.equal(
    areaKey("src/app/(admin)/organizer/events/[slug]/promotions/actions/google.ts"),
    "src/app/(admin)/organizer/events/[slug]/promotions"
  );
  assert.equal(
    areaKey("src/app/(public)/events/[eventSlug]/share-actions.ts"),
    "src/app/(public)/events/[eventSlug]"
  );
  assert.equal(areaKey("src/lib/checkin-staff-actions.ts"), "src/lib");
});

test("the repository scan matches the committed baseline", () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const result = checkRepository(root);
  assert.equal(result.exitCode, 0, result.report);
  assert.ok(result.serverFiles > 0);
  assert.ok(result.actionCount > result.baselineCount);
  assert.equal(result.violations.length, result.baselineCount);
});
