/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  contributionFingerprint,
  evidenceCarriesForward,
  resolveEquivalentHeads,
  touchedPaths,
  treeModeIndex,
} from "./pr-review-carryover.mjs";

const OLD_BASE = "1".repeat(40);
const NEW_BASE = "2".repeat(40);
const OLD_HEAD = "3".repeat(40);
const NEW_HEAD = "4".repeat(40);

function blob(seed) {
  return seed.repeat(40).slice(0, 40);
}

function compare({ base = NEW_BASE, files = [], status = "ahead" } = {}) {
  return { merge_base_commit: { sha: base }, status, files };
}

// The base-branch movement `evidenceCarriesForward` accepts: a strictly forward
// move from the reviewed merge base to the current one.
function forwardMovement(files = []) {
  return compare({ base: OLD_BASE, status: "ahead", files });
}

function file({
  filename = "src/lib/example.ts",
  status = "modified",
  sha = blob("a"),
  previous = undefined,
} = {}) {
  return {
    filename,
    status,
    sha,
    ...(previous ? { previous_filename: previous } : {}),
  };
}

// Mode/type index for every non-removed path in a compare payload, as
// `resolveEquivalentHeads` would build it from the head's git tree.
function treeFor(comparePayload, mode = "100644") {
  const index = new Map();
  for (const entry of comparePayload.files) {
    if (entry.status === "removed") continue;
    index.set(entry.filename, `${mode}:blob:${entry.sha}`);
  }
  return index;
}

test("fingerprint ignores file order but not content", () => {
  const one = compare({
    files: [
      file({ filename: "a.ts", sha: blob("a") }),
      file({ filename: "b.ts", sha: blob("b") }),
    ],
  });
  const reordered = compare({
    files: [
      file({ filename: "b.ts", sha: blob("b") }),
      file({ filename: "a.ts", sha: blob("a") }),
    ],
  });
  const changed = compare({
    files: [
      file({ filename: "a.ts", sha: blob("a") }),
      file({ filename: "b.ts", sha: blob("c") }),
    ],
  });

  assert.equal(
    contributionFingerprint(one),
    contributionFingerprint(reordered)
  );
  assert.notEqual(contributionFingerprint(one), contributionFingerprint(changed));
});

test("fingerprint separates a mode-only change from its unchanged blob", () => {
  const payload = compare({ files: [file({ filename: "scripts/run.sh" })] });

  assert.notEqual(
    contributionFingerprint(payload, treeFor(payload, "100644")),
    contributionFingerprint(payload, treeFor(payload, "100755")),
    "the executable bit is part of what a reviewer read"
  );
  assert.equal(
    contributionFingerprint(payload, new Map()),
    null,
    "a touched path the tree does not describe is not comparable"
  );
});

test("treeModeIndex refuses a truncated or missing tree", () => {
  assert.equal(treeModeIndex(null), null);
  assert.equal(
    treeModeIndex({ truncated: true, tree: [] }),
    null,
    "a truncated tree cannot prove any path's mode"
  );
  const index = treeModeIndex({
    truncated: false,
    tree: [
      { path: "src", mode: "040000", type: "tree", sha: blob("d") },
      { path: "src/a.ts", mode: "100644", type: "blob", sha: blob("a") },
      { path: "link", mode: "120000", type: "blob", sha: blob("a") },
      { path: "broken", mode: "100644", type: "blob", sha: "nope" },
    ],
  });

  assert.deepEqual(
    [...index.entries()],
    [
      ["src/a.ts", `100644:blob:${blob("a")}`],
      ["link", `120000:blob:${blob("a")}`],
    ],
    "directories and unusable entries are not path evidence"
  );
});

test("fingerprint refuses data it cannot compare", () => {
  assert.equal(contributionFingerprint({}), null);
  assert.equal(
    contributionFingerprint(
      compare({ files: [{ filename: "a.ts", status: "modified" }] })
    ),
    null,
    "a modified file with no resulting blob SHA is not comparable"
  );
  assert.equal(
    contributionFingerprint(
      compare({
        files: Array.from({ length: 300 }, (_unused, index) =>
          file({ filename: `f${index}.ts` })
        ),
      })
    ),
    null,
    "a response at GitHub's file cap may be truncated"
  );
  assert.notEqual(
    contributionFingerprint(
      compare({ files: [file({ status: "removed", sha: undefined })] })
    ),
    null,
    "a removed file legitimately has no resulting blob"
  );
});

test("touchedPaths includes the pre-rename path", () => {
  const paths = touchedPaths(
    compare({
      files: [file({ filename: "new.ts", status: "renamed", previous: "old.ts" })],
    })
  );

  assert.deepEqual([...paths].sort(), ["new.ts", "old.ts"]);
});

test("a clean rebase carries its review forward", () => {
  const files = [file({ filename: "src/a.ts" })];
  const current = compare({ base: NEW_BASE, files });
  const decision = evidenceCarriesForward({
    current,
    candidate: compare({ base: OLD_BASE, files }),
    baseMovement: forwardMovement([file({ filename: "docs/unrelated.md" })]),
    currentTree: treeFor(current),
    candidateTree: treeFor(current),
  });

  assert.equal(decision.carried, true);
});

test("a mode-only difference between the two heads does not carry", () => {
  const files = [file({ filename: "scripts/run.sh" })];
  const current = compare({ base: NEW_BASE, files });
  const decision = evidenceCarriesForward({
    current,
    candidate: compare({ base: OLD_BASE, files }),
    baseMovement: forwardMovement(),
    currentTree: treeFor(current, "100755"),
    candidateTree: treeFor(current, "100644"),
  });

  assert.equal(decision.carried, false);
  assert.match(decision.reason, /different content/);
});

test("an unavailable or truncated tree fails closed", () => {
  const files = [file({ filename: "src/a.ts" })];
  const current = compare({ base: NEW_BASE, files });
  for (const trees of [
    { currentTree: null, candidateTree: treeFor(current) },
    { currentTree: treeFor(current), candidateTree: null },
  ]) {
    const decision = evidenceCarriesForward({
      current,
      candidate: compare({ base: OLD_BASE, files }),
      baseMovement: forwardMovement(),
      ...trees,
    });

    assert.equal(decision.carried, false);
    assert.match(decision.reason, /git tree/);
  }
});

test("base movement that is not strictly forward does not carry", () => {
  const files = [file({ filename: "src/a.ts" })];
  const current = compare({ base: NEW_BASE, files });
  // `behind` and `diverged` both report an empty file list, which must never
  // read as "the base gained nothing under this pull request".
  for (const baseMovement of [
    compare({ base: OLD_BASE, status: "behind", files: [] }),
    compare({ base: OLD_BASE, status: "diverged", files: [] }),
    compare({ base: OLD_BASE, status: "identical", files: [] }),
    // `ahead`, but the comparison's own merge base is not the reviewed base:
    // the reviewed base was rewritten out of the current history.
    compare({ base: blob("f"), status: "ahead", files: [] }),
    { merge_base_commit: { sha: OLD_BASE }, files: [] },
  ]) {
    const decision = evidenceCarriesForward({
      current,
      candidate: compare({ base: OLD_BASE, files }),
      baseMovement,
      currentTree: treeFor(current),
      candidateTree: treeFor(current),
    });

    assert.equal(decision.carried, false);
    assert.match(decision.reason, /strictly forward/);
  }
});

test("a rebase over a file the pull request also touches does not carry", () => {
  const files = [file({ filename: "src/a.ts" })];
  const current = compare({ base: NEW_BASE, files });
  const decision = evidenceCarriesForward({
    current,
    candidate: compare({ base: OLD_BASE, files }),
    baseMovement: forwardMovement([
      file({ filename: "src/a.ts", sha: blob("c") }),
    ]),
    currentTree: treeFor(current),
    candidateTree: treeFor(current),
  });

  assert.equal(decision.carried, false);
  assert.match(decision.reason, /also touches/);
});

test("changed content never carries, on any base", () => {
  const current = compare({ base: NEW_BASE, files: [file({ sha: blob("a") })] });
  const candidate = compare({
    base: OLD_BASE,
    files: [file({ sha: blob("b") })],
  });
  const decision = evidenceCarriesForward({
    current,
    candidate,
    baseMovement: forwardMovement(),
    currentTree: treeFor(current),
    candidateTree: treeFor(candidate),
  });

  assert.equal(decision.carried, false);
  assert.match(decision.reason, /different content/);
});

test("an added or removed file changes the contribution", () => {
  const base = [file({ filename: "src/a.ts" })];
  const candidate = compare({ base: OLD_BASE, files: base });
  for (const currentFiles of [
    [...base, file({ filename: "src/b.ts", status: "added", sha: blob("b") })],
    [],
  ]) {
    const current = compare({ base: NEW_BASE, files: currentFiles });
    const decision = evidenceCarriesForward({
      current,
      candidate,
      baseMovement: forwardMovement(),
      currentTree: treeFor(current),
      candidateTree: treeFor(candidate),
    });

    assert.equal(decision.carried, false);
  }
});

test("a same-base committer-only re-commit carries identical contribution", () => {
  const files = [file()];
  const current = compare({ base: OLD_BASE, files });
  const decision = evidenceCarriesForward({
    current,
    candidate: compare({ base: OLD_BASE, files }),
    baseMovement: null,
    currentTree: treeFor(current),
    candidateTree: treeFor(current),
  });

  assert.equal(decision.carried, true);
  assert.match(decision.reason, /committer-only re-commit/);
});

test("missing or unusable base movement fails closed", () => {
  const files = [file()];
  const current = compare({ base: NEW_BASE, files });
  for (const baseMovement of [
    null,
    undefined,
    {},
    forwardMovement(
      Array.from({ length: 300 }, (_unused, index) =>
        file({ filename: `f${index}.ts` })
      )
    ),
  ]) {
    const decision = evidenceCarriesForward({
      current,
      candidate: compare({ base: OLD_BASE, files }),
      baseMovement,
      currentTree: treeFor(current),
      candidateTree: treeFor(current),
    });

    assert.equal(decision.carried, false);
  }
});

test("resolveEquivalentHeads compares each candidate against the moving base", async () => {
  const files = [file({ filename: "src/a.ts" })];
  const requested = [];
  const trees = [];
  const { equivalentHeads, decisions } = await resolveEquivalentHeads({
    baseRef: "main",
    headSha: NEW_HEAD,
    candidateShas: [OLD_HEAD, NEW_HEAD, "not-a-sha", OLD_HEAD],
    fetchCompare: async (basish, headish) => {
      requested.push(`${basish}...${headish}`);
      if (headish === NEW_HEAD) return compare({ base: NEW_BASE, files });
      if (headish === OLD_HEAD) return compare({ base: OLD_BASE, files });
      return forwardMovement([file({ filename: "docs/unrelated.md" })]);
    },
    fetchTreeIndex: async (sha) => {
      trees.push(sha);
      return treeFor(compare({ files }));
    },
  });

  assert.deepEqual(equivalentHeads, [OLD_HEAD]);
  assert.equal(decisions.length, 1, "the current head and junk are not candidates");
  assert.deepEqual(requested, [
    `main...${NEW_HEAD}`,
    `main...${OLD_HEAD}`,
    `${OLD_BASE}...${NEW_BASE}`,
  ]);
  assert.deepEqual(trees, [NEW_HEAD, OLD_HEAD]);
});

test("resolveEquivalentHeads carries nothing without a tree source", async () => {
  const { equivalentHeads, decisions } = await resolveEquivalentHeads({
    baseRef: "main",
    headSha: NEW_HEAD,
    candidateShas: [OLD_HEAD],
    fetchCompare: async () => {
      throw new Error("no request expected");
    },
  });

  assert.deepEqual(equivalentHeads, []);
  assert.match(decisions[0].reason, /git-tree source/);
});

test("resolveEquivalentHeads carries nothing when a comparison is unavailable", async () => {
  for (const failing of [NEW_HEAD, OLD_HEAD]) {
    const { equivalentHeads, decisions } = await resolveEquivalentHeads({
      baseRef: "main",
      headSha: NEW_HEAD,
      candidateShas: [OLD_HEAD],
      fetchCompare: async (_basish, headish) =>
        headish === failing ? null : compare({ files: [file()] }),
      fetchTreeIndex: async () => new Map(),
    });

    assert.deepEqual(equivalentHeads, []);
    assert.equal(decisions.length, 1);
    assert.match(decisions[0].reason, /could not be compared/);
  }
});

test("fingerprint escapes tab and newline in paths rather than colliding", () => {
  // Before escaping, a tab in `filename` and a tab in `previous_filename`
  // could produce the same raw tab-delimited row bytes. JSON encoding keeps
  // those bytes inside quoted strings so the two distinct rename sets differ.
  const renamedWithTabInName = compare({
    files: [
      file({
        filename: "a\tb",
        previous: "c",
        status: "renamed",
        sha: blob("c"),
      }),
    ],
  });
  const renamedWithTabInPrevious = compare({
    files: [
      file({
        filename: "a",
        previous: "b\tc",
        status: "renamed",
        sha: blob("c"),
      }),
    ],
  });

  assert.notEqual(
    contributionFingerprint(renamedWithTabInName),
    contributionFingerprint(renamedWithTabInPrevious),
    "tab in filename must not collide with tab in previous_filename"
  );

  const newlineInName = compare({
    files: [
      file({
        filename: "a\nb",
        status: "added",
        sha: blob("d"),
      }),
    ],
  });
  const newlineSplitAcrossFields = compare({
    files: [
      file({ filename: "a", status: "added", sha: blob("d") }),
      file({ filename: "b", status: "added", sha: blob("d") }),
    ],
  });

  assert.notEqual(
    contributionFingerprint(newlineInName),
    contributionFingerprint(newlineSplitAcrossFields),
    "newline in filename must not collide with two separate rows"
  );
});

test("resolveEquivalentHeads makes no requests without candidates", async () => {
  for (const input of [
    { candidateShas: [] },
    { candidateShas: [NEW_HEAD] },
    { baseRef: null, candidateShas: [OLD_HEAD] },
    { headSha: "not-a-sha", candidateShas: [OLD_HEAD] },
  ]) {
    const { equivalentHeads } = await resolveEquivalentHeads({
      baseRef: "main",
      headSha: NEW_HEAD,
      fetchCompare: async () => {
        throw new Error("no request expected");
      },
      fetchTreeIndex: async () => {
        throw new Error("no request expected");
      },
      ...input,
    });

    assert.deepEqual(equivalentHeads, []);
  }
});
