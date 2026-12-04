/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { inspectSchemaDiff } from "../../scripts/schema-diff-guard.mjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  COMPARE_INCOMPLETE_REASON,
  CUSTOMER_PIN_BRANCH_PATTERN,
  GITHUB_COMPARE_FILES_CAP,
  NOT_FORWARD_REASON,
  NOT_PRODUCTION_REASON,
  PROJECT_MISMATCH_REASON,
  PROMOTE_LOCK_TTL_MS,
  REF_MISMATCH_REASON,
  SCHEMA_CHANGE_BLOCKED_MESSAGE,
  SCHEMA_CHANGE_BLOCKED_REASON,
  applyPinUpdate,
  assertProductionInstallTarget,
  createGithubPort,
  createMemoryPromoteAudit,
  createMemoryPromoteLock,
  evaluateMigrationDeltaGate,
  formatSkewAge,
  getInstallUpdateStatus,
  githubTokenFromEnv,
  inspectPromotionSql,
  isBlessedReleaseAncestor,
  isCustomerPinBranch,
  isPromoteMarkerMessage,
  isStrictForwardPromotion,
  plainCommitMessage,
  promoteCommitIdentityFromEnv,
  promoteInstall,
  resolveThisInstall,
  shortSha,
  type GitHubCommit,
  type GitHubCompare,
  type GitHubPort,
  type InstallMap,
  type PromoteActor,
  type VercelPort,
} from "../../src/lib/install-updates";

const MAP: InstallMap = {
  installs: {
    "acme-pinned": {
      slug: "pinned",
      vercelProject: "acme-pinned",
      pinBranch: "pinned/release",
    },
    "conference-os-vercel": {
      slug: "canonical",
      vercelProject: "conference-os-vercel",
      pinBranch: "release",
    },
    "conference-os-demo": {
      slug: "demo",
      vercelProject: "conference-os-demo",
      pinBranch: null,
    },
  },
};

const RUNNING = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const RELEASE = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const PIN_OLD = "cccccccccccccccccccccccccccccccccccccccc";
const PIN_NEW = "dddddddddddddddddddddddddddddddddddddddd";
const BAD = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const TREE_OLD = "1111111111111111111111111111111111111111";
const TREE_NEW = "2222222222222222222222222222222222222222";

function commit(
  sha: string,
  tree: string,
  opts?: Partial<GitHubCommit>,
): GitHubCommit {
  return {
    sha,
    treeSha: tree,
    parentShas: opts?.parentShas ?? [],
    message: opts?.message ?? "feat: something",
    date: opts?.date ?? "2026-08-01T00:00:00Z",
    author: opts?.author ?? "dev",
  };
}

function cmp(
  partial: Partial<GitHubCompare> & Pick<GitHubCompare, "status">,
): GitHubCompare {
  const commits = partial.commits ?? [];
  const files = partial.files ?? [];
  return {
    aheadBy: 0,
    behindBy: 0,
    totalCommits: partial.totalCommits ?? commits.length,
    truncated: false,
    commits,
    files,
    ...partial,
  };
}

function mockGithub(overrides: Partial<GitHubPort> = {}): GitHubPort {
  const getFileContent = vi.fn(async () => null);
  const getMigrationFiles = vi.fn(async () => ({ truncated: false, files: [] }));
  const createCommit = vi.fn(async () => ({ sha: PIN_NEW }));
  const refs: Record<string, string> = {
    "pinned/release": PIN_OLD,
    release: RELEASE,
  };
  const updateRef = vi.fn(async (branch: string, sha: string) => {
    refs[branch] = sha;
  });
  const commits: Record<string, GitHubCommit> = {
    [RUNNING]: commit(RUNNING, TREE_OLD, {
      date: "2026-08-01T00:00:00Z",
      message: "chore(pinned): promote acme-pinned to release old\n",
      parentShas: [PIN_OLD],
    }),
    [PIN_OLD]: commit(PIN_OLD, TREE_OLD, {
      date: "2026-08-01T00:00:00Z",
      message: "feat: previous blessed",
    }),
    [RELEASE]: commit(RELEASE, TREE_NEW, {
      date: "2026-08-13T00:00:00Z",
      message: "feat: newest blessed",
    }),
    [PIN_NEW]: commit(PIN_NEW, TREE_NEW, {
      message: "chore(pinned): promote acme-pinned to release bbbbbbb\n",
      parentShas: [RELEASE],
    }),
    [BAD]: commit(BAD, "3333333333333333333333333333333333333333", {
      message: "feat: only on main",
    }),
  };

  const port: GitHubPort = {
    async getRef(branch) {
      return refs[branch] ?? null;
    },
    async getCommit(sha) {
      if (commits[sha]) return commits[sha];
      if (sha.length >= 7) {
        const hit = Object.values(commits).find((c) => c.sha.startsWith(sha));
        if (hit) return hit;
      }
      return null;
    },
    async compare(base, head) {
      if (base === RELEASE && head === BAD) {
        return cmp({ status: "diverged", aheadBy: 4, behindBy: 2 });
      }
      if (base === BAD && head === RELEASE) {
        return cmp({ status: "diverged", aheadBy: 2, behindBy: 4 });
      }
      if (head === RELEASE && (base === RUNNING || base === PIN_OLD)) {
        return cmp({
          status: "ahead",
          aheadBy: 3,
          behindBy: 0,
          commits: [
            {
              sha: RELEASE,
              shortSha: "bbbbbbb",
              message: "newest blessed",
              date: "2026-08-13T00:00:00Z",
              author: "dev",
            },
          ],
        });
      }
      if (base === RELEASE && (head === RUNNING || head === PIN_OLD)) {
        return cmp({ status: "behind", aheadBy: 0, behindBy: 3 });
      }
      if (base === RELEASE && head === RELEASE) {
        return cmp({ status: "identical" });
      }
      if ((base === PIN_OLD || base === RUNNING) && head === RELEASE) {
        return cmp({
          status: "ahead",
          aheadBy: 3,
          behindBy: 0,
          commits: [
            {
              sha: RELEASE,
              shortSha: "bbbbbbb",
              message: "newest blessed",
              date: "2026-08-13T00:00:00Z",
              author: "dev",
            },
          ],
        });
      }
      return cmp({ status: "ahead", aheadBy: 1, behindBy: 0 });
    },
    getMigrationFiles,
    getFileContent,
    async listFreezeIssues() {
      return [];
    },
    createCommit,
    updateRef,
    ...overrides,
  };
  return port;
}

function asMock<T extends (...args: never[]) => unknown>(
  fn: T
): ReturnType<typeof vi.fn<T>> {
  return fn as unknown as ReturnType<typeof vi.fn<T>>;
}

function envForExampleInstall(sha = RUNNING, extra: Record<string, string> = {}) {
  return {
    VERCEL_GIT_COMMIT_SHA: sha,
    VERCEL_GIT_COMMIT_REF: "pinned/release",
    VERCEL_PROJECT_NAME: "acme-pinned",
    VERCEL_ENV: "production",
    GITHUB_INSTALL_PROMOTE_TOKEN: "ghs_test",
    GITHUB_INSTALL_PROMOTE_BOT_NAME: "cos-install-promote[bot]",
    GITHUB_INSTALL_PROMOTE_BOT_EMAIL:
      "123456+cos-install-promote[bot]@users.noreply.github.com",
    ...extra,
  };
}

const ACTOR: PromoteActor = { actorType: "HUMAN", actorId: "admin-1" };

function exampleInstallIdentityDeps() {
  return {
    installMap: MAP,
    env: envForExampleInstall(),
    lock: createMemoryPromoteLock(),
    audit: createMemoryPromoteAudit(),
  };
}

describe("install identity helpers (#1096)", () => {
  it("accepts customer pin branches and refuses release/main", () => {
    expect(isCustomerPinBranch("pinned/release")).toBe(true);
    expect(CUSTOMER_PIN_BRANCH_PATTERN.test("pinned/release")).toBe(true);
    expect(isCustomerPinBranch("release")).toBe(false);
    expect(isCustomerPinBranch("main")).toBe(false);
    expect(isCustomerPinBranch(null)).toBe(false);
  });

  it("resolves the pinned install from the pin-branch git ref", () => {
    const id = resolveThisInstall(envForExampleInstall(), MAP);
    expect(id?.installKey).toBe("acme-pinned");
    expect(id?.pinBranch).toBe("pinned/release");
  });

  it("formats skew age in plain language", () => {
    expect(formatSkewAge(12 * 86_400_000)).toBe("12 days");
    expect(formatSkewAge(86_400_000)).toBe("1 day");
    expect(formatSkewAge(3_600_000)).toBe("1 hour");
    expect(plainCommitMessage("feat(tickets): add refunds")).toBe("add refunds");
    expect(isPromoteMarkerMessage("chore(pinned): promote acme-pinned to release abc")).toBe(
      true,
    );
    expect(shortSha(RUNNING)).toBe("aaaaaaa");
  });
});

describe("getInstallUpdateStatus (#1096)", () => {
  it("renders already up to date when running tree matches release", async () => {
    const github = mockGithub();
    const status = await getInstallUpdateStatus({
      ...exampleInstallIdentityDeps(),
      env: envForExampleInstall(RELEASE),
      github,
      vercel: { listProductionDeployments: async () => [] },
    });
    expect(status.state).toBe("up_to_date");
    expect(status.canPromote).toBe(false);
    expect(status.promoteBlockedReason).toMatch(/already on the blessed release/i);
    expect(status.skew.behindByCommits).toBe(0);
  });

  it("shows update available with skew age when behind release", async () => {
    const github = mockGithub();
    const status = await getInstallUpdateStatus({
      ...exampleInstallIdentityDeps(),
      github,
      vercel: { listProductionDeployments: async () => [] },
      now: () => new Date("2026-08-13T00:00:00Z"),
    });
    expect(status.state).toBe("update_available");
    expect(status.canPromote).toBe(true);
    expect(status.running.shortSha).toBe("aaaaaaa");
    expect(status.available.shortSha).toBe("bbbbbbb");
    expect(status.skew.ageLabel).toBe("12 days");
    expect(status.changelog.length).toBeGreaterThan(0);
  });

  it("shows building when the pin moved and Vercel is still building (survives navigate-away)", async () => {
    const github = mockGithub({
      getRef: async (branch) => (branch === "pinned/release" ? PIN_NEW : RELEASE),
    });
    const vercel: VercelPort = {
      listProductionDeployments: async () => [
        {
          uid: "dpl_1",
          state: "BUILDING",
          url: "https://example.vercel.app",
          createdAt: "2026-08-13T01:00:00Z",
          sha: PIN_NEW,
        },
      ],
    };
    const first = await getInstallUpdateStatus({
      ...exampleInstallIdentityDeps(),
      github,
      vercel,
    });
    expect(first.state).toBe("building");
    expect(first.canPromote).toBe(false);

    // Navigate away and back: no client memory — recompute from GitHub + Vercel.
    const second = await getInstallUpdateStatus({
      ...exampleInstallIdentityDeps(),
      github,
      vercel,
    });
    expect(second.state).toBe("building");
    expect(second.deploy.state).toBe("BUILDING");
  });

  it("shows failed and still-serving when the pin deploy errors", async () => {
    const github = mockGithub({
      getRef: async (branch) => (branch === "pinned/release" ? PIN_NEW : RELEASE),
    });
    const status = await getInstallUpdateStatus({
      ...exampleInstallIdentityDeps(),
      github,
      vercel: {
        listProductionDeployments: async () => [
          {
            uid: "dpl_bad",
            state: "ERROR",
            url: null,
            createdAt: "2026-08-13T01:00:00Z",
            sha: PIN_NEW,
          },
        ],
      },
    });
    expect(status.state).toBe("failed");
    expect(status.failureMessage).toMatch(/did not go live/i);
    expect(status.failureMessage).toMatch(/still serving/i);
    expect(status.running.sha).toBe(RUNNING);
    expect(status.canPromote).toBe(false);
  });

  it("refuses the canonical release pointer", async () => {
    const status = await getInstallUpdateStatus({
      installMap: MAP,
      env: {
        VERCEL_GIT_COMMIT_SHA: RELEASE,
        VERCEL_GIT_COMMIT_REF: "release",
        GITHUB_INSTALL_PROMOTE_TOKEN: "ghs_test",
      },
      github: mockGithub(),
    });
    expect(status.state).toBe("canonical");
    expect(status.canPromote).toBe(false);
    expect(status.promoteBlockedReason).toMatch(/RELEASING/i);
  });
});

describe("promoteInstall safety gates (#1096)", () => {
  let github: ReturnType<typeof mockGithub>;

  beforeEach(() => {
    github = mockGithub();
  });

  it("dry-run (confirm=false) never writes the pin and returns planned, not building", async () => {
    const result = await promoteInstall(
      { confirm: false },
      { ...exampleInstallIdentityDeps(), github },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.state).toBe("planned");
      expect(result.message).toMatch(/dry-run/i);
    }
    expect(asMock(github.createCommit)).not.toHaveBeenCalled();
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("refuses a floating target without writing", async () => {
    const result = await promoteInstall(
      { confirm: true, target: "latest", actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.state).toBe("refused");
      expect(result.reason).toBe("floating-ref");
      expect(result.message).toMatch(/floating/i);
      expect(result.stillServingMessage).toMatch(/still serving/i);
    }
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("refuses a non-blessed ref and leaves the old version serving", async () => {
    const result = await promoteInstall(
      { confirm: true, target: BAD, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("not-blessed");
      expect(result.message).toMatch(/blessed release ancestors/i);
      expect(result.stillServingSha).toBe(RUNNING);
      expect(result.stillServingMessage).toMatch(/still serving/i);
    }
    expect(asMock(github.createCommit)).not.toHaveBeenCalled();
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("refuses to promote when the currently-serving commit cannot be resolved, rather than basing the forward check on the pin", async () => {
    // Regression: when VERCEL_GIT_COMMIT_SHA is unavailable, the forward
    // check must not silently fall back to using the CURRENT PIN as the
    // baseline. The pin is not proof of what is actually being served, and
    // using it here would let a promote target that is only forward of a
    // stale/rewound pin (not of the real running commit) sail through as
    // "strictly forward" — a downgrade in disguise.
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), env: envForExampleInstall(""), github },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe(NOT_FORWARD_REASON);
      expect(result.message).toMatch(/could not resolve the currently-serving commit/i);
    }
    expect(asMock(github.createCommit)).not.toHaveBeenCalled();
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("refuses ANY new migration file, including additive CREATE TABLE", async () => {
    const addSql = 'CREATE TABLE "Widget" ("id" TEXT NOT NULL);';
    asMock(github.getMigrationFiles).mockImplementation(async (ref: string) => {
      if (ref === RELEASE) {
        return {
          truncated: false,
          files: [
            {
              path: "prisma/migrations/20260828030000_widgets/migration.sql",
              sha: "migsha1",
            },
          ],
        };
      }
      return { truncated: false, files: [] };
    });

    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe(SCHEMA_CHANGE_BLOCKED_REASON);
      expect(result.message).toBe(SCHEMA_CHANGE_BLOCKED_MESSAGE);
      expect(result.stillServingMessage).toMatch(/still serving/i);
    }
    expect(asMock(github.createCommit)).not.toHaveBeenCalled();
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
    expect(inspectPromotionSql(addSql).safe).toBe(true);
  });

  it("refuses DROP TABLE via the same any-migration-delta gate (classifier still rejects it)", async () => {
    const dropSql = 'DROP TABLE "Registration";';
    expect(inspectSchemaDiff(dropSql, { exceptions: [] }).safe).toBe(false);
    expect(inspectPromotionSql(dropSql).safe).toBe(false);

    asMock(github.getMigrationFiles).mockImplementation(async (ref: string) => {
      if (ref === RELEASE) {
        return {
          truncated: false,
          files: [
            {
              path: "prisma/migrations/20260828030000_oops/migration.sql",
              sha: "dropsha",
            },
          ],
        };
      }
      return { truncated: false, files: [] };
    });

    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe(SCHEMA_CHANGE_BLOCKED_REASON);
      expect(result.stillServingMessage).toMatch(/still serving/i);
    }
    expect(asMock(github.createCommit)).not.toHaveBeenCalled();
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("refuses modified existing migrations", async () => {
    asMock(github.getMigrationFiles).mockImplementation(async (ref: string) => {
      const path = "prisma/migrations/20260101000000_init/migration.sql";
      return {
        truncated: false,
        files: [{ path, sha: ref === RELEASE ? "newblob" : "oldblob" }],
      };
    });
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe(SCHEMA_CHANGE_BLOCKED_REASON);
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("advances the pin with a DCO-signed bot marker commit when gates pass", async () => {
    const audit = createMemoryPromoteAudit();
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github, audit },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.state).toBe("building");
      expect(result.pinBranch).toBe("pinned/release");
      expect(result.promotionSha).toBe(PIN_NEW);
      expect(result.message).toMatch(/previous version/i);
    }
    expect(asMock(github.createCommit)).toHaveBeenCalled();
    const created = asMock(github.createCommit).mock.calls[0][0] as {
      message: string;
      author: { name: string; email: string };
      committer: { name: string; email: string };
    };
    expect(created.author.name).toBe("cos-install-promote[bot]");
    expect(created.committer).toEqual(created.author);
    expect(created.message).toMatch(/Signed-off-by: cos-install-promote\[bot\]/);
    expect(asMock(github.updateRef)).toHaveBeenCalledWith("pinned/release", PIN_NEW, PIN_OLD);
    expect(audit.entries).toHaveLength(1);
    expect(audit.entries[0]?.actorId).toBe("admin-1");
    expect(audit.entries[0]?.diff.ok).toBe(true);
  });

  it("returns up_to_date without writing when already on the target", async () => {
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), env: envForExampleInstall(RELEASE), github },
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.state).toBe("up_to_date");
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("refuses freeze without writing and ignores any claimed override", async () => {
    github.listFreezeIssues = async () => [
      { number: 1, title: "live freeze", url: "https://example" },
    ];
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("freeze-active");
      expect(result.message).toMatch(/freeze/i);
    }
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("refuses moving the canonical release pin", async () => {
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      {
        ...exampleInstallIdentityDeps(),
        env: {
          ...envForExampleInstall(),
          VERCEL_GIT_COMMIT_REF: "release",
          VERCEL_PROJECT_NAME: "conference-os-vercel",
        },
        github,
      },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("non-customer-pin");
      expect(result.message).toMatch(/non-customer pin/i);
    }
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("refuses a Preview deployment of the same project (does not write pinned/release)", async () => {
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      {
        ...exampleInstallIdentityDeps(),
        env: envForExampleInstall(RUNNING, {
          VERCEL_ENV: "preview",
          VERCEL_GIT_COMMIT_REF: "pinned/feature",
        }),
        github,
      },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe(NOT_PRODUCTION_REASON);
      expect(result.message).toMatch(/not production/i);
    }
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("refuses when VERCEL_PROJECT_NAME does not match the install-map entry", async () => {
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      {
        ...exampleInstallIdentityDeps(),
        env: envForExampleInstall(RUNNING, { VERCEL_PROJECT_NAME: "conference-os-demo" }),
        github,
      },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe(PROJECT_MISMATCH_REASON);
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("refuses when the serving git ref is not the pin branch", async () => {
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      {
        ...exampleInstallIdentityDeps(),
        env: envForExampleInstall(RUNNING, { VERCEL_GIT_COMMIT_REF: "pinned/feature" }),
        github,
      },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe(REF_MISMATCH_REASON);
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("refuses a target that is not strictly ahead of the currently-serving commit", async () => {
    const older = "ffffffffffffffffffffffffffffffffffffffff";
    github.getCommit = async (sha) => {
      if (sha === older || sha.startsWith("ffff")) {
        return {
          sha: older,
          treeSha: "4444444444444444444444444444444444444444",
          parentShas: [],
          message: "feat: older blessed",
          date: "2026-07-01T00:00:00Z",
          author: "dev",
        };
      }
      return mockGithub().getCommit(sha);
    };
    github.compare = async (base, head) => {
      if (head === older) {
        return cmp({ status: "behind", aheadBy: 0, behindBy: 2 });
      }
      if (base === older && head === RELEASE) {
        return cmp({ status: "ahead", aheadBy: 5 });
      }
      return mockGithub().compare(base, head);
    };
    const result = await promoteInstall(
      { confirm: true, target: older, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe(NOT_FORWARD_REASON);
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("refuses a freeze that opens AFTER the initial check but before the lock-held write (round-2 finding: freeze was only checked once, before several round trips)", async () => {
    let calls = 0;
    github.listFreezeIssues = async () => {
      calls += 1;
      // First check (before lock): no freeze. Second check (after lock is
      // held, immediately before the write): an operator opened one while
      // the earlier checks and GitHub round trips were in flight.
      return calls === 1
        ? []
        : [{ number: 1, title: "live freeze", url: "https://example" }];
    };
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("freeze-active");
    expect(asMock(github.createCommit)).not.toHaveBeenCalled();
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("second concurrent promote is refused by the per-install lock", async () => {
    const lock = createMemoryPromoteLock();
    await lock.acquire("acme-pinned", "other-holder");
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github, lock },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("promote-in-progress");
    expect(asMock(github.createCommit)).not.toHaveBeenCalled();
  });

  it("a second concurrent promote with the SAME actor+target is still refused, not treated as reentrant", async () => {
    // Regression: the holder string is actorType:actorId:targetSha only —
    // no per-request id — so two genuinely concurrent calls from the same
    // actor targeting the same commit produce an IDENTICAL holder. The
    // lock must not treat "the existing claim's holder matches mine" as
    // proof this is a retry of its own request; only a stale/released
    // claim may be reclaimed.
    const lock = createMemoryPromoteLock();
    const sameHolder = `HUMAN:${ACTOR.actorId}:${RELEASE.slice(0, 12)}`;
    await lock.acquire("acme-pinned", sameHolder);
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github, lock },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("promote-in-progress");
    expect(asMock(github.createCommit)).not.toHaveBeenCalled();
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("refuses to write when the lease is lost before the write, even though acquire succeeded (round-3 finding: the fence alone did not stop a stalled caller from writing anyway)", async () => {
    // Simulate: acquire succeeds normally, but by the time the code reaches
    // the pre-write ownership check (after several round trips), a LATER
    // attempt has reclaimed this installKey -- our fence no longer matches
    // the current claim. The marker commit (harmless while unreferenced)
    // may still be created, but the ref must never be written.
    const baseLock = createMemoryPromoteLock();
    const lock = {
      ...baseLock,
      async renew() {
        return { ok: false };
      },
    };
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github, lock },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("promote-lease-lost");
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("does NOT release the lease when the pin-update outcome is not confirmed success (round-5 finding: an unconfirmed PATCH may still land later and race a reclaiming caller)", async () => {
    // A client-side error from updateRef does not prove GitHub never
    // applied the write -- releasing here anyway would let a reclaiming
    // caller write a NEWER promotion that this already-submitted, still-
    // possibly-in-flight PATCH could then silently overwrite once it
    // lands. The claim must stay held (COMMITTING) for manual
    // reconciliation instead.
    const realLock = createMemoryPromoteLock();
    github.updateRef = async () => {
      throw new Error("simulated network error mid-PATCH");
    };
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github, lock: realLock },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/pin-update/);

    // The lease must still be held -- a second attempt must refuse,
    // proving release() was correctly suppressed rather than letting a
    // reclaiming caller in behind an unconfirmed outcome.
    const second = await realLock.acquire("acme-pinned", "someone-else");
    expect(second.ok).toBe(false);
  });

  it("retry of the same already-reached target is idempotent (no second marker)", async () => {
    github.getRef = async (branch) => (branch === "pinned/release" ? PIN_NEW : RELEASE);
    const result = await promoteInstall(
      { confirm: true, actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.state).toBe("building");
      expect(result.promotionSha).toBe(PIN_NEW);
      expect(result.message).toMatch(/already in progress/i);
    }
    expect(asMock(github.createCommit)).not.toHaveBeenCalled();
    expect(asMock(github.updateRef)).not.toHaveBeenCalled();
  });

  it("audits refused attempts as well as successes", async () => {
    const audit = createMemoryPromoteAudit();
    const result = await promoteInstall(
      { confirm: true, target: "latest", actor: ACTOR },
      { ...exampleInstallIdentityDeps(), github, audit },
    );
    expect(result.ok).toBe(false);
    expect(audit.entries).toHaveLength(1);
    expect(audit.entries[0]?.action).toBe("install.promote");
    expect(audit.entries[0]?.diff.ok).toBe(false);
    expect(audit.entries[0]?.diff.reason).toBe("floating-ref");
    expect(audit.entries[0]?.actorId).toBe("admin-1");
    // Regression: a failed attempt's row must still answer "what was
    // requested" and "why" — not just null out targetSha/promotionSha with
    // no other trace of the request.
    expect(audit.entries[0]?.diff.requestedTarget).toBe("latest");
    expect(audit.entries[0]?.diff.errorMessage).toEqual(expect.any(String));
  });
});

describe("createMemoryPromoteLock fencing (round-2 finding: holder alone cannot fence a stale release against a later reclaim)", () => {
  it("a stale caller's release() (wrong fence) does not release a fresh reclaiming acquisition holding the SAME holder string", async () => {
    let clock = 0;
    const lock = createMemoryPromoteLock(() => clock);
    const holder = "HUMAN:admin-1:aaaaaaaaaaaa";
    const first = await lock.acquire("install-x", holder);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // Advance the injected clock past the TTL so the first claim is now
    // stale, then a SECOND acquisition with the identical holder string
    // (same actor+target -- exactly what a caller retrying its own
    // timed-out request would produce) reclaims it with a NEW fence.
    clock = PROMOTE_LOCK_TTL_MS + 1;
    const second = await lock.acquire("install-x", holder);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.fence).not.toBe(first.fence);

    // The FIRST (now-stale) caller's release, using its OWN (old) fence,
    // must not release the SECOND caller's active claim.
    await lock.release("install-x", holder, first.fence);

    // A third acquire attempt must still be refused -- the second caller's
    // claim must still be held.
    const third = await lock.acquire("install-x", holder);
    expect(third.ok).toBe(false);
  });

  it("release() with the correct fence releases the lock", async () => {
    const lock = createMemoryPromoteLock();
    const holder = "HUMAN:admin-1:bbbbbbbbbbbb";
    const acquired = await lock.acquire("install-y", holder);
    expect(acquired.ok).toBe(true);
    if (!acquired.ok) return;
    await lock.release("install-y", holder, acquired.fence);
    const reacquired = await lock.acquire("install-y", holder);
    expect(reacquired.ok).toBe(true);
  });

  it("renew() fails once a DIFFERENT acquisition has reclaimed the same installKey (round-3 finding: a stalled caller must be told it lost ownership)", async () => {
    let clock = 0;
    const lock = createMemoryPromoteLock(() => clock);
    const holder = "HUMAN:admin-1:cccccccccccc";
    const first = await lock.acquire("install-z", holder);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    clock = PROMOTE_LOCK_TTL_MS + 1;
    const second = await lock.acquire("install-z", holder);
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    // The FIRST caller's own fence must no longer renew -- it lost the
    // lease to the reclaiming second acquisition.
    const renewed = await lock.renew("install-z", holder, first.fence);
    expect(renewed.ok).toBe(false);

    // The SECOND (current) holder's renew still works.
    const stillRenewed = await lock.renew("install-z", holder, second.fence);
    expect(stillRenewed.ok).toBe(true);
  });

  it("once renew() succeeds, the lease can NEVER be reclaimed by TTL alone -- closes the round-4 finding that a fence check cannot fence an in-flight PATCH", async () => {
    // Round 4's exact reachable sequence: caller A's renew() succeeds, but
    // A's actual network write (the ref PATCH, outside this lock entirely)
    // is delayed past the TTL. A token check right before the write cannot
    // fence the write itself, since the check and the network call are
    // two separate steps -- so the ONLY way to make a reclaim-then-race
    // impossible (not just less likely) is: once renew() succeeds, NOTHING
    // may reclaim the lease by TTL, no matter how long it's been. A
    // genuinely crashed caller now blocks future promotes for this install
    // until release() runs (or an operator manually clears it) -- that is
    // the deliberate tradeoff for closing the race, not narrowing it.
    let clock = 0;
    const lock = createMemoryPromoteLock(() => clock);
    const holder = "HUMAN:admin-1:dddddddddddd";
    const acquired = await lock.acquire("install-w", holder);
    expect(acquired.ok).toBe(true);
    if (!acquired.ok) return;

    const renewed = await lock.renew("install-w", holder, acquired.fence);
    expect(renewed.ok).toBe(true);

    // Advance the clock WAY past the TTL -- far longer than any real
    // network call would plausibly take -- and confirm a second caller
    // still cannot reclaim.
    clock = PROMOTE_LOCK_TTL_MS * 100;
    const second = await lock.acquire("install-w", holder);
    expect(second.ok).toBe(false);

    // Only this caller's own release() clears it.
    await lock.release("install-w", holder, acquired.fence);
    const third = await lock.acquire("install-w", holder);
    expect(third.ok).toBe(true);
  });
});

describe("blessed ancestor + migration gate units", () => {
  it("isBlessedReleaseAncestor is true for identical and ahead, false for diverged", async () => {
    const github = mockGithub();
    expect(await isBlessedReleaseAncestor(RELEASE, RELEASE, github)).toBe(true);
    expect(await isBlessedReleaseAncestor(PIN_OLD, RELEASE, github)).toBe(true);
    expect(await isBlessedReleaseAncestor(BAD, RELEASE, github)).toBe(false);
  });

  it("evaluateMigrationDeltaGate fails closed when the tree inventory is truncated", async () => {
    const github = mockGithub({
      getMigrationFiles: async () => ({ truncated: true, files: [] }),
    });
    const gate = await evaluateMigrationDeltaGate(github, RUNNING, RELEASE);
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reason).toBe(COMPARE_INCOMPLETE_REASON);
  });

  it("evaluateMigrationDeltaGate fails closed when compare is unavailable after a clean tree", async () => {
    const github = mockGithub({
      compare: async () => null,
    });
    const gate = await evaluateMigrationDeltaGate(github, RUNNING, RELEASE);
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reason).toBe(COMPARE_INCOMPLETE_REASON);
  });

  it("evaluateMigrationDeltaGate fails closed on a truncated 300-file compare, regardless of what the truncated list shows", async () => {
    const files = Array.from({ length: GITHUB_COMPARE_FILES_CAP }, (_, i) => ({
      filename: i === 0 ? "prisma/migrations/x/migration.sql" : `src/f${i}.ts`,
      status: "added",
    }));
    const github = mockGithub({
      compare: async () =>
        cmp({
          status: "ahead",
          aheadBy: 40,
          truncated: true,
          totalCommits: 40,
          files,
        }),
    });
    const gate = await evaluateMigrationDeltaGate(github, RUNNING, RELEASE);
    expect(gate.ok).toBe(false);
    // A truncated compare can no longer prove completeness on its own (a
    // real migration path can sit outside GitHub's 300-file window), so
    // the gate refuses closed rather than trusting what the truncated
    // list happens to show — regardless of whether it lists a migration.
    if (!gate.ok) expect(gate.reason).toBe(COMPARE_INCOMPLETE_REASON);
  });

  it("evaluateMigrationDeltaGate fails closed on a truncated compare with NO migration path visible either", async () => {
    const files = Array.from({ length: GITHUB_COMPARE_FILES_CAP }, (_, i) => ({
      filename: `src/f${i}.ts`,
      status: "added",
    }));
    const github = mockGithub({
      compare: async () =>
        cmp({
          status: "ahead",
          aheadBy: 40,
          truncated: true,
          totalCommits: 40,
          files,
        }),
    });
    const gate = await evaluateMigrationDeltaGate(github, RUNNING, RELEASE);
    expect(gate.ok).toBe(false);
    if (!gate.ok) expect(gate.reason).toBe(COMPARE_INCOMPLETE_REASON);
  });

  it("isStrictForwardPromotion rejects behind/identical/diverged", async () => {
    const github = mockGithub();
    const ahead = await isStrictForwardPromotion(PIN_OLD, RELEASE, github);
    expect(ahead.ok).toBe(true);
    const back = await isStrictForwardPromotion(RELEASE, PIN_OLD, github);
    expect(back.ok).toBe(false);
    if (!back.ok) expect(back.reason).toBe(NOT_FORWARD_REASON);
  });

  it("applyPinUpdate treats a lost PATCH response as success when the ref landed", async () => {
    const github = mockGithub({
      updateRef: async () => {
        throw new Error("network drop");
      },
      getRef: async (branch) => (branch === "pinned/release" ? PIN_NEW : RELEASE),
    });
    const applied = await applyPinUpdate(github, "pinned/release", PIN_NEW, PIN_OLD);
    expect(applied.ok).toBe(true);
  });

  it("applyPinUpdate fails closed when PATCH errors and the ref did not move", async () => {
    const github = mockGithub({
      updateRef: async () => {
        throw new Error("GitHub updateRef failed: 502");
      },
    });
    const applied = await applyPinUpdate(github, "pinned/release", PIN_NEW, PIN_OLD);
    expect(applied.ok).toBe(false);
    if (!applied.ok) expect(applied.reason).toBe("pin-update-failed");
  });

  it("githubTokenFromEnv does not fall back to ambient GITHUB_TOKEN", () => {
    expect(
      githubTokenFromEnv({ GITHUB_TOKEN: "ghp_owner_pat" }),
    ).toBeNull();
    expect(
      githubTokenFromEnv({
        GITHUB_TOKEN: "ghp_owner_pat",
        GITHUB_INSTALL_PROMOTE_TOKEN: "ghs_dedicated",
      }),
    ).toBe("ghs_dedicated");
  });

  it("promoteCommitIdentityFromEnv refuses a human or owner identity", () => {
    expect(
      promoteCommitIdentityFromEnv({
        GITHUB_INSTALL_PROMOTE_BOT_NAME: "Alex Example",
        GITHUB_INSTALL_PROMOTE_BOT_EMAIL: "alex-example@users.noreply.github.com",
      }),
    ).toEqual(expect.objectContaining({ error: expect.stringMatching(/bot/i) }));
    expect(
      promoteCommitIdentityFromEnv({
        GITHUB_INSTALL_PROMOTE_BOT_NAME: "cos-install-promote[bot]",
        GITHUB_INSTALL_PROMOTE_BOT_EMAIL:
          "123+cos-install-promote[bot]@users.noreply.github.com",
      }),
    ).toEqual({
      name: "cos-install-promote[bot]",
      email: "123+cos-install-promote[bot]@users.noreply.github.com",
    });
  });

  it("assertProductionInstallTarget requires env, project, and pin ref to agree", () => {
    const identity = {
      installKey: "acme-pinned",
      slug: "pinned",
      vercelProject: "acme-pinned",
      pinBranch: "pinned/release",
    };
    expect(assertProductionInstallTarget(envForExampleInstall(), identity).ok).toBe(true);
    expect(
      assertProductionInstallTarget(
        envForExampleInstall(RUNNING, { VERCEL_ENV: "preview" }),
        identity,
      ).ok,
    ).toBe(false);
  });
});

describe("getInstallUpdateStatus production + schema gates (#1096 follow-up)", () => {
  it("does not offer Update on a pinned-install Preview even when the project name matches", async () => {
    const status = await getInstallUpdateStatus({
      ...exampleInstallIdentityDeps(),
      env: envForExampleInstall(RUNNING, {
        VERCEL_ENV: "preview",
        VERCEL_GIT_COMMIT_REF: "pinned/feature",
      }),
      github: mockGithub(),
      vercel: { listProductionDeployments: async () => [] },
    });
    expect(status.canPromote).toBe(false);
    expect(status.promoteBlockedReason).toMatch(/not production/i);
  });

  it("surfaces schema-change-blocked copy instead of an Update button", async () => {
    const github = mockGithub();
    asMock(github.getMigrationFiles).mockImplementation(async (ref: string) => {
      if (ref === RELEASE) {
        return {
          truncated: false,
          files: [
            {
              path: "prisma/migrations/20260828040000_add/migration.sql",
              sha: "new",
            },
          ],
        };
      }
      return { truncated: false, files: [] };
    });
    const status = await getInstallUpdateStatus({
      ...exampleInstallIdentityDeps(),
      github,
      vercel: { listProductionDeployments: async () => [] },
    });
    expect(status.canPromote).toBe(false);
    expect(status.schemaChangeBlocked).toBe(true);
    expect(status.promoteBlockedReason).toMatch(/database change/i);
  });

  it("marks status unknown when a pin deploy has no Vercel signal after the timeout", async () => {
    const github = mockGithub({
      getRef: async (branch) => (branch === "pinned/release" ? PIN_NEW : RELEASE),
      getCommit: async (sha) => {
        if (sha === PIN_NEW) {
          return {
            sha: PIN_NEW,
            treeSha: TREE_NEW,
            parentShas: [RELEASE],
            message: "chore(pinned): promote acme-pinned to release bbbbbbb\n",
            date: "2026-08-13T00:00:00Z",
            author: "bot",
          };
        }
        return mockGithub().getCommit(sha);
      },
    });
    const status = await getInstallUpdateStatus({
      ...exampleInstallIdentityDeps(),
      github,
      vercel: { listProductionDeployments: async () => [] },
      now: () => new Date("2026-08-13T00:20:00Z"),
    });
    expect(status.state).toBe("building");
    expect(status.statusUnknown).toBe(true);
    expect(status.failureMessage).toMatch(/check Vercel directly/i);
  });
});

describe("createGithubPort().getMigrationFiles (#1096 follow-up: fail closed on unreadable tree)", () => {
  const TREE_SHA = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

  function commitResponse() {
    return new Response(
      JSON.stringify({
        sha: RUNNING,
        commit: { tree: { sha: TREE_SHA }, message: "x", author: { date: "2026-01-01", name: "dev" } },
        parents: [],
      }),
      { status: 200 },
    );
  }

  function makeFetch(treeResponse: () => Response) {
    return vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/commits/")) return commitResponse();
      if (url.includes("/git/trees/")) return treeResponse();
      throw new Error(`unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;
  }

  it("returns null (fail closed) on a 404 tree, instead of an empty-but-complete inventory", async () => {
    const fetchImpl = makeFetch(() => new Response(null, { status: 404 }));
    const github = createGithubPort(
      { GITHUB_INSTALL_PROMOTE_TOKEN: "test-token" },
      fetchImpl,
    );
    const result = await github.getMigrationFiles(RUNNING);
    expect(result).toBeNull();
  });

  it("returns null (fail closed) when the tree response has no `tree` field", async () => {
    const fetchImpl = makeFetch(
      () => new Response(JSON.stringify({ truncated: false }), { status: 200 }),
    );
    const github = createGithubPort(
      { GITHUB_INSTALL_PROMOTE_TOKEN: "test-token" },
      fetchImpl,
    );
    const result = await github.getMigrationFiles(RUNNING);
    expect(result).toBeNull();
  });

  it("indexes every blob under prisma/migrations/, not just files literally named migration.sql", async () => {
    const fetchImpl = makeFetch(
      () =>
        new Response(
          JSON.stringify({
            truncated: false,
            tree: [
              { path: "prisma/migrations/20260101_x/migration.sql", sha: "a1", type: "blob" },
              // A differently-named file under the same directory (e.g. a
              // renamed/companion file) must still be caught — the whole
              // point of the gate is proving the directory did not change
              // at all, not just that no migration.sql changed.
              { path: "prisma/migrations/20260101_x/README.md", sha: "a2", type: "blob" },
              { path: "src/unrelated.ts", sha: "a3", type: "blob" },
            ],
          }),
          { status: 200 },
        ),
    );
    const github = createGithubPort(
      { GITHUB_INSTALL_PROMOTE_TOKEN: "test-token" },
      fetchImpl,
    );
    const result = await github.getMigrationFiles(RUNNING);
    expect(result?.truncated).toBe(false);
    expect(result?.files.map((f) => f.path).sort()).toEqual([
      "prisma/migrations/20260101_x/README.md",
      "prisma/migrations/20260101_x/migration.sql",
    ]);
  });
});

it("loads explicit maps and GitHub helpers but refuses unconfigured database fallback", async () => {
  const inventory = process.env.CONFERENCEOS_DATABASE_IDENTIFIERS;
  try {
    for (const value of [undefined, "{", "null", "{}"] as const) {
      vi.stubEnv("CONFERENCEOS_DATABASE_IDENTIFIERS", value);
      vi.resetModules();
      const target = await import("../../src/lib/install-updates/install-target");
      const helpers = await import("../../src/lib/install-updates");
      expect(helpers.githubTokenFromEnv({})).toBeNull();
      expect(target.isGitHubConfigured({})).toBe(false);
      expect(target.loadInstallMap(MAP)).toBe(MAP);
      const privateMap = (await import("@/lib/operator-install-map")).default;
      expect(() => privateMap.installs["conference-os-vercel"].neon.production.projectId).toThrow(/CONFERENCEOS_DATABASE_IDENTIFIERS/);
      expect(() => privateMap.installs["conference-os-vercel"].neon.preview.projectId).toThrow(/CONFERENCEOS_DATABASE_IDENTIFIERS/);
    }
    vi.stubEnv("CONFERENCEOS_DATABASE_IDENTIFIERS", inventory);
    expect((await import("../../src/lib/install-updates/install-target")).loadInstallMap().installs).toHaveProperty("conference-os-ata");
  } finally { vi.unstubAllEnvs(); }
});
