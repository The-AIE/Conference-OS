# Spec review — SPEC-1568.md

## Lens: mechanism
## MUST CHANGE BEFORE IMPLEMENTATION

1. **Stop saying fix #1 subsumes #2.** Guaranteed-execution does not reject `guard || echo "ignored"`. Write two rules:
   - **Credit:** `guard = …` only for invocations on the per-kind guaranteed table above (`||`/`&&` RHS never; `then`/`else` never; `if` cond yes; sequential yes). Do not change assignment/`env` application; the live workflow assigns `BASE_SHA` inside `if` then-bodies and must keep `analyzeImmutabilityWiring(live).ok === true`.
   - **`||` laundering:** if the left subtree contains the guard and `op === '||'`, record `SHORT_CIRCUIT`. No RHS success classification. Do not extend `isTruthyNoop()`.

2. **Define “guaranteed” per AST kind** (table above). Fixture **both** `true || guard` and `if false; then guard; fi`, plus `false && guard`. One snippet is not the property.

3. **Field-splitting: change `resolveArgv`, not `resolveParts`.** Stamp `quoted` on `subst` parts the same way as `param`. Split only unquoted expansion results on default IFS; do not split assignment RHS; do not concatenate-then-split the whole word. Unquoted opaque/unresolved argv expansions → `UNANALYZABLE`. Quoted opaque `--base "$BASE_SHA"` stays legal. If `IFS` is assigned in the script, fail closed or leave it in Known gaps explicitly.

4. **Pin failure kind, not “rejects.”** Each new fixture: `toThrow` on a kind-bearing pattern (`short-circuit` / `--advisory` / `missing` guard as appropriate) **and** `not.toThrow(/must have no if|missing immutability step|YAMLException/)`, **and** append the YAML name to the mutation-proof `cases` array in `tests/unit/migration-immutability-guard.test.ts` (that is the real #1540 pattern; the tests do not live in `immutability-step-detector*.test.ts`).

5. **Non-vacuity:** prove each fixture is `ok: true` on the unfixed module (`origin/main`) and fails with the pinned kind after the full diff. Do **not** require surgically reverting “just gap 1” vs “just gap 2.”

6. **Keep the over-strict `guard && exit 0` rejection** so `"rejects && exit 0 short-circuit around the guard (#1540)"` stays green. Do not “correct” it as a side effect of exit-code modeling.

7. **Do not `Closes #1568` and do not delete docstring gaps 4 and 5** unless this lane also specifies mechanisms for:
   - `set +e` + trailing `exit 0` (sequential exit override; same invariant as #2), and
   - prefix-assignment env ordering in `classifyNodeCommand` (gap 5).
   If this lane is 1–3 only: remaining Known gaps stay numbered; PR body does not close the issue; `if guard; then …; fi` is either given an exit-code rule or listed as still open.

8. **Document (or handle) `if <guard>; then …; fi`.** Guaranteed-execution credits it; POSIX `if` launders a failed test into status 0. Leaving it implicit guarantees a false PASS after this “fix.”

<details><summary>full</summary>

I'll review the spec against the actual detector, issue, and tests so I can check whether each claimed mechanism would really establish the invariant.The detector isn’t in this checkout; I’ll read the lane worktree and the full issue, including later comments that may have expanded the gaps.The issue grew after the spec was written. Next I’ll read the detector, tests, and Known gaps so I can check each claim against the real mechanism.The spec’s security claim is: **a green detector result means the immutability guard actually runs, and a nonzero guard status makes the step fail.** What it tells the implementer to check is not that.

---

## Claim 1 — “only credit a guard on a guaranteed-to-execute path”

**Spec text:**

> track, for each AST node, whether it is on a path GUARANTEED to execute (not merely reachable) given everything before it. Only accept a guard invocation found on a guaranteed-execution path.

**What that actually checks:** whether `walk()` is allowed to set `guard = { argv }` when it sees a well-formed invocation.

**What the claim needs:** the step’s process (a) executes the guard and (b) uses the guard’s exit status as the step status.

Those are different. Current `walk()` already visits every node and treats “found a well-formed `node … --base`” as proof the guard runs:

```1362:1433:/Users/mrhinkle/Code/lane-1568/scripts/immutability-step-detector.mjs
    if (node.kind === "simple") {
      const classified = classifyNodeCommand(node, env);
      // ...
        const problem = inspectGuardArgv(argv, scriptIndex);
        if (problem) {
          record(problem);
          return;
        }
        guard = { argv: argv.map(displayArg) };
```

Restricting that assignment to guaranteed nodes **does** establish “the credited invocation is not dead code.” It **does not** establish “the step fails if the guard fails.”

Concrete cases the specified check misses:

| Script | Guard guaranteed to run? | Step fails if guard fails? | Spec #1 result |
|---|---|---|---|
| `true \|\| guard --base "$SHA"` | no | no | reject (MISSING_GUARD) — good |
| `if false; then guard; fi` | no | no | reject — good |
| `guard \|\| echo ignored` | **yes** | **no** | **credit → PASS** |
| `if guard --base "$SHA"; then echo ok; fi` | **yes** (`if` cond always runs) | **no** (`if` is 0 when the cond is false; `set -e` does not abort on a failed `if` test) | **credit → PASS** |

So AC1, as written, is a **position/reachability proxy**. It catches the `true || guard` / `if false` examples and leaves the actual invariant (exit-status dependence) unenforced.

The spec also never defines “guaranteed” per AST kind. Implementers will guess. The conservative rule that actually matches “not merely reachable” **without** growing `isTruthyNoop()` is:

| Location | Credit guard? |
|---|---|
| sequential statement in a guaranteed list | yes |
| `andor.left` | yes if the `&&`/`\|\|` node is guaranteed |
| `\|\|` right / `&&` right | **never** (would need a proof that the left always fails / always succeeds) |
| `if`/`elif` **condition** | yes (the test always runs) |
| `then` / `elif` body / `else` | **never** (would need a proof the condition is constant) |
| `!` inner | yes, but existing SHORT_CIRCUIT on `not` already rejects it |

That table must be in the spec. Two reasons:

1. `true || guard` and `if false; then guard; fi` are **different node kinds**. One fixture cannot pin both. The AC says “three fixtures” (one per gap); an implementer will likely only land `true || …`.
2. **Do not apply the same “guaranteed” bit to environment updates.** The live immutability step assigns `BASE_SHA` inside `if` then-bodies, then runs `node … --base "$BASE_SHA"` as a later sequential statement (`.github/workflows/schema-migration-guard.yml`). If “not guaranteed ⇒ don’t apply the assignment / treat the var as unanalyzable,” the **live workflow fails the detector**. Existing test already requires `analyzeImmutabilityWiring(live).ok === true`. Credit and env mutation have to be separate: still walk / still apply assignments as today; only the `guard = …` credit is gated.

`false && guard` is the `&&` dual of `true || guard` and is not in the spec at all. Under the table above it is rejected without needing a `false` allow-list. Pin it.

---

## Claim 2 — “`guard || <anything unconditionally successful>` is rejected”; “a sound fix to #1 should subsume this”

**Spec text:**

> this is the same underlying bug as #1 — the real question is "does the overall script's exit code depend on the guard's exit code," not "is the specific recovery command on an allow-list." A sound fix to #1 (proper `||`/`&&` exit-code-dependency modeling) should subsume this rather than growing `isTruthyNoop()`'s allow-list further

This paragraph **contradicts** the #1 fix shape. #1’s specified mechanism is guaranteed execution. On `guard || echo "ignored"` the guard **is** on a guaranteed path (`andor.left` always runs). Current code already does the wrong check for this case — it asks “is the RHS in the `true`/`:`/`/bin/true`/`exit 0` set?”:

```1312:1322:/Users/mrhinkle/Code/lane-1568/scripts/immutability-step-detector.mjs
      if (
        node.op === "||" &&
        nodeContainsGuard(node.left, cloneEnv(preSnap)) &&
        isTruthyNoop(node.right, env)
      ) {
        record(
          fail(
            KIND.SHORT_CIRCUIT,
            "immutability guard is short-circuited with || true (failures would be ignored)",
          ),
        );
```

`echo` is not in that set, so this stays a false PASS after a faithful #1 implementation.

“Unconditionally successful” is the **same allow-list**, inverted. You cannot decide that `echo` / `printf` / `true` / a user binary “always succeeds” without listing commands. The issue already rejected that.

**What would entail the claim:** a fail-closed rule that does not classify the RHS at all, for example:

> If `nodeContainsGuard(left)` and `op === '||'`, record `SHORT_CIRCUIT`. Do not inspect the RHS for success. Do not extend `isTruthyNoop()`.

That rejects `|| echo`, `|| true`, `|| :`, `|| exit 0`, and also `|| false` / `|| exit 1` (over-strict, same direction as the existing `guard && exit 0` rule). It is complete. It is not subsumed by guaranteed-execution.

The “right question” in that paragraph (exit-code dependence) is the real invariant, and it is **strictly stronger** than both ACs:

- `guard || echo` — guard runs; exit does not depend → need the `||` rule.
- `if guard; then echo ok; fi` — guard runs (condition is guaranteed); POSIX `if` returns 0 when the test fails → guaranteed-execution **and** the `||` rule both miss it. If you adopt exit-code dependence as the model, this has to be in the rule (or stay in “Known gaps”). It is not in the spec.

**Landmine the spec is silent on:** the module docstring and issue comment already record that `guard && exit 0` does **not** launder a failure (`&&` only runs the right side on success). There is a named test `"rejects && exit 0 short-circuit around the guard (#1540)"`. A “proper” exit-code model would start accepting that fixture. Absolute rule: do not delete/rename that test. Spec must say: **keep rejecting `guard && exit 0`** (over-strict, pre-existing) unless a dedicated, reviewed test change is in scope.

---

## Claim 3 — unquoted expansions are field-split before argv inspection

**Spec text:**

> `readWord()` already tracks `quoted` per literal part. `resolveParts()` needs to apply IFS-style splitting to the resolved value of any part chain where the parameter/command-substitution expansion itself was unquoted, expanding it into multiple argv words before `inspectGuardArgv` sees them

**What that actually checks:** after one function is changed, `inspectGuardArgv` sees more than one argv slot for the issue’s snippet `--base $BASE_SHA` with `BASE_SHA='deadbeef --advisory'`.

**What the claim needs:** the argv vector `inspectGuardArgv` walks is the **same vector bash would pass after unquoted-expansion field-splitting**, and assignment RHS is **not** split (POSIX: assignments are not field-split).

The specified mechanism does not entail that, for four independent reasons.

**3a. Wrong function.** `resolveParts()` is shared. `applyAssignment()` uses it for `NAME=value`. If `resolveParts` starts returning multiple words, `BASE_SHA='deadbeef --advisory'` (a single assigned value that must remain one string) breaks, or implementers will split assignment RHS and then mis-handle later expansions. Splitting belongs in **`resolveArgv`** (and the argv loop in `analyzeSubst`), which is the 1-word → argv mapping:

```1013:1023:/Users/mrhinkle/Code/lane-1568/scripts/immutability-step-detector.mjs
function resolveArgv(argvWords, env) {
  const argv = [];
  for (const word of argvWords) {
    const resolved = resolveParts(word.parts, env);
    if (resolved.kind === "unanalyzable") {
      return { ok: false, resolved, argv };
    }
    argv.push(resolved);
  }
  return { ok: true, argv };
}
```

That is the place that currently collapses one AST word to one argv entry. `inspectGuardArgv` already walks however many entries it is given; once `--advisory` is its own argv word, the existing `--advisory` branch fires. The snippet’s PASS today is because the spaceful string is taken as the **`--base` value** (`value.kind === "literal" && value.value.startsWith("--")` is false for `deadbeef --advisory`).

**3b. `quoted` is not tracked on command substitutions.** Spec asserts it is. For `$VAR` it is (`quoted: false` unquoted, `quoted: true` inside `"`). For `$(…)` both the unquoted and the double-quoted paths push `{ kind: "subst", inner }` with **no `quoted` field**:

```464:468:/Users/mrhinkle/Code/lane-1568/scripts/immutability-step-detector.mjs
    if (c === "$" && src[i + 1] === "(") {
      const subst = readCommandSubst(src, i);
      parts.push({ kind: "subst", inner: subst.inner });
```

(same push inside the `"` branch at line 431). An implementer who keys off `part.quoted` will treat quoted and unquoted subst the same (`undefined` is falsy → split both, or skip both). The issue says the gap applies to unquoted opaque subst; the AST cannot currently tell.

**3c. “Part chain” vs POSIX.** Concatenate-then-split-the-whole-word-if-any-part-was-unquoted is not bash. POSIX splits **the results of unquoted expansions**, then glues quoted adjacent pieces. The one snippet (`--base $BASE_SHA`, a single unquoted param) is a **syntax-position proxy**: a splitter that only handles “word is exactly one unquoted `param`” passes the fixture and misses `$A$B`, `${A}`, `$A"$B"`, `"$A"$B`, etc. Specify: split each unquoted `param`/`subst` result on default IFS (`[ \t\n]`), then concatenate per POSIX; do not split quoted expansions; do not split assignment RHS.

**3d. Opaque unquoted expansions.** You cannot field-split a value you do not know. Leaving `--base $EVENT_BASE_SHA` (unquoted, bound opaque) as one opaque `--base` value is the original hole for unknown contents. Fail closed: an **unquoted** opaque/unresolved expansion on argv is `UNANALYZABLE` (could split into extra flags). Quoted opaque `--base "$BASE_SHA"` must remain accepted — that is the live script.

Custom `IFS=` is unmodeled. Fail closed if the script assigns `IFS` (or document it as a remaining gap). Do not pretend default-IFS splitting is full IFS semantics.

---

## Claim 4 — fixtures + “#1540 pattern (old + new, RED/GREEN)” + non-vacuity revert

**Spec text:**

> each new fixture must be a case where the OLD phrase-regex detector also would have produced a false PASS … and the NEW detector, once your fix lands, correctly produces a fail/reject result.

> For each of the three fixtures: run it against your fixed detector … then temporarily revert just your fix for that one gap and re-run

**What that actually checks:**

- Old regex: `legacyPhraseRegexWouldReject(run) === false` (phrase `node scripts/migration-immutability-guard.mjs --base` is present, no same-line `--advisory` / `if git diff --quiet`).
- New detector: **any throw**.
- Non-vacuity: a one-shot human revert, not a committed sensor.

The #1540 pattern in this repo is more specific than “a YAML file exists and `toThrow()`”:

1. Dedicated `it("rejects …")` with a **kind-bearing message** (`/\|\| true/`, `/--advisory/`, `/negated with !/`) plus `not.toThrow(/must have no if|missing immutability step|YAMLException/)`.
2. Membership in the `cases` array of `"old phrase-regex lets structural evasions through (mutation proof #1540)"`, which requires **every** listed fixture to be an old-regex false PASS **and** a new-detector throw.

A generic `toThrow()` does **not** entail the claim. These all satisfy “reject”:

- mark every `||` unanalyzable (also rejects things that are not the gap; may be OK fail-closed, but does not prove AC1 vs AC2);
- fail the fixture as `YAMLException` / missing step (the existing tests explicitly forbid this);
- special-case the exact strings `true ||` and `echo "ignored"` (proxy for the examples, not the rule).

**“Revert just your fix for that one gap” fights the spec’s own “#1 subsumes #2.”** If the control-flow model is unified, you cannot revert gap 1 without reverting gap 2. That pushes implementers toward three independent string hacks so the ritual is possible. Non-vacuity that entails the claim: on `origin/main` (unfixed module), each fixture’s `analyzeImmutabilityRun` / `assertImmutabilityWiring` is `ok: true`; after the full diff, each fails with the **pinned kind**. One revert of the whole diff, not per-gap surgery.

The three issue snippets **are** old-regex false PASSes (checked against `legacyPhraseRegexWouldReject`). That part is sound. It is not sufficient without kind pins and without **two** gap-1 fixtures (`true ||` **and** `if false`).

Also: later #1540 rounds already forgot to put `mi1-negated-if-var-guard.yml` and `mi1-right-side-contaminates-left.yml` in `cases`. “Mirror the pattern” will be misread as “add an `it()` only.” Spec must say: **append to `cases` and add a kind-specific `it()`.**

---

## Claim 5 — “Known gaps” trimmed; issue #1568 closed

**Spec text:**

> `gh issue view 1568` (three documented false-PASS classes …

> the module docstring's "Known gaps" section — it already names these three gaps accurately; your job is to close them, then trim that section to match what's actually still open.

> The PR body will carry … `Closes #1568`.

**What that actually checks:** the task list in the brief (items 1–3).

**What is true in the tree the implementer will read:**

The module docstring already lists **five** gaps, and issue comments **supersede** the original 3-item acceptance list. Gap 4 (`set +e` + trailing `exit 0`) and gap 5 (prefix assignments applied before argv resolve and persisted) are documented false PASSes. Gap 4 is the sequential version of “step exit does not depend on the guard” — the same invariant claim 2 names, which `set -euo pipefail` in the live script currently papers over.

An implementer who “trims Known gaps to match what’s still open” after closing 1–3 and then `Closes #1568` **deletes the record of 4–5 and closes the tracking issue while those false PASSes remain.** That is a proxy (section got shorter) for the claim (the documented holes are gone).

---

## MUST CHANGE BEFORE IMPLEMENTATION

1. **Stop saying fix #1 subsumes #2.** Guaranteed-execution does not reject `guard || echo "ignored"`. Write two rules:
   - **Credit:** `guard = …` only for invocations on the per-kind guaranteed table above (`||`/`&&` RHS never; `then`/`else` never; `if` cond yes; sequential yes). Do not change assignment/`env` application; the live workflow assigns `BASE_SHA` inside `if` then-bodies and must keep `analyzeImmutabilityWiring(live).ok === true`.
   - **`||` laundering:** if the left subtree contains the guard and `op === '||'`, record `SHORT_CIRCUIT`. No RHS success classification. Do not extend `isTruthyNoop()`.

2. **Define “guaranteed” per AST kind** (table above). Fixture **both** `true || guard` and `if false; then guard; fi`, plus `false && guard`. One snippet is not the property.

3. **Field-splitting: change `resolveArgv`, not `resolveParts`.** Stamp `quoted` on `subst` parts the same way as `param`. Split only unquoted expansion results on default IFS; do not split assignment RHS; do not concatenate-then-split the whole word. Unquoted opaque/unresolved argv expansions → `UNANALYZABLE`. Quoted opaque `--base "$BASE_SHA"` stays legal. If `IFS` is assigned in the script, fail closed or leave it in Known gaps explicitly.

4. **Pin failure kind, not “rejects.”** Each new fixture: `toThrow` on a kind-bearing pattern (`short-circuit` / `--advisory` / `missing` guard as appropriate) **and** `not.toThrow(/must have no if|missing immutability step|YAMLException/)`, **and** append the YAML name to the mutation-proof `cases` array in `tests/unit/migration-immutability-guard.test.ts` (that is the real #1540 pattern; the tests do not live in `immutability-step-detector*.test.ts`).

5. **Non-vacuity:** prove each fixture is `ok: true` on the unfixed module (`origin/main`) and fails with the pinned kind after the full diff. Do **not** require surgically reverting “just gap 1” vs “just gap 2.”

6. **Keep the over-strict `guard && exit 0` rejection** so `"rejects && exit 0 short-circuit around the guard (#1540)"` stays green. Do not “correct” it as a side effect of exit-code modeling.

7. **Do not `Closes #1568` and do not delete docstring gaps 4 and 5** unless this lane also specifies mechanisms for:
   - `set +e` + trailing `exit 0` (sequential exit override; same invariant as #2), and
   - prefix-assignment env ordering in `classifyNodeCommand` (gap 5).
   If this lane is 1–3 only: remaining Known gaps stay numbered; PR body does not close the issue; `if guard; then …; fi` is either given an exit-code rule or listed as still open.

8. **Document (or handle) `if <guard>; then …; fi`.** Guaranteed-execution credits it; POSIX `if` launders a failed test into status 0. Leaving it implicit guarantees a false PASS after this “fix.”

</details>

## Lens: evasion
## MUST CHANGE BEFORE IMPLEMENTATION

1. **Source of truth is the issue comments, not the pasted 3-item list.** The brief must include gaps 4 (`set +e` + trailing `exit 0`) and 5 (prefix assignments must not affect that command's own argv, and must not persist when the node has argv), plus their fixtures. Either that, or it must **not** say `Closes #1568` / "issue in full" / "three gaps." Shipping 3/5 and closing the issue is the first evasion and is already licensed by this text.

2. **Replace AC1+AC2 with the two safety properties, fail-closed.** A PASS is allowed only if (A) every bash execution of the step that can complete invokes the guard with the argv `inspectGuardArgv` saw, and (B) the step cannot exit 0 when that invocation exited nonzero. "Guaranteed to execute" does not imply (B). `guard || echo ignored` is the counterexample. Do not grow `isTruthyNoop`. The operational rule for (B) on `||` is: if the left contains the guard, reject for any right. Same class: `if guard; then :; fi`.

3. **Do not define success by the three snippets.** Each gap needs the issue snippet **and** one near-miss that a special-case of that snippet misses, at minimum:
   - gap 1: `false && guard` and/or `if true; then :; else guard; fi`
   - gap 2: `guard || printf '%s\n' ignored` (not `echo`)
   - gap 3: unquoted command substitution `--base $(printf '%s' 'deadbeef --advisory')`, plus a **negative** fixture that quoted `"$VAR"` with a space does **not** split
   - gap 4/5: the snippets already in the issue comments

4. **AC3 must fail closed on unknown splits, and must fix quoting on subst.** Unquoted opaque/unresolved expansions in argv → `UNANALYZABLE`. `readWord()` does not set `quoted` on `subst` parts; the spec's "already tracks `quoted`" claim is false for command substitution and must be an explicit parser change. Split on default IFS (space/tab/newline), not `String#split(" ")`. Splitting must change the argv that `inspectGuardArgv` sees, not a debug copy.

5. **Non-vacuity is a checked-in oracle, not a report.** Add the new fixtures to the existing `"old phrase-regex lets structural evasions through (mutation proof #1540)"` `cases` array. Each new `it()` must pin KIND/message and `.not.toThrow(/must have no if|missing immutability step|YAMLException/)` like the #1540 tests. Optional but the only real "revert the fix" pin: keep a named broken predicate (current `walk` credit / current `isTruthyNoop` / current non-splitting `resolveParts`) in the test file, the same way `brokenHasViolations` already works.

6. **Docstring:** trim gaps 1–3 only after the properties (not the snippets) are closed. Gaps 4–5 stay until they are in scope and closed. Do not delete the Known gaps section.

7. **State the live-workflow invariant.** `.github/workflows/schema-migration-guard.yml`'s immutability step must still `ok: true` (existing test). Sibling statements after `if` are still credit-candidates. Do not treat "the script contains `if`" as poisoning the trailing guard. Do not touch that YAML.

8. **Say what happens to `mi1-and-exit-0.yml`.** Keep the over-strict reject (Absolute rule / existing named test) unless this issue explicitly owns changing it.

MUST CHANGE BEFORE IMPLEMENTATION: items 1–8 above. Without 1–4 in particular, a green implementation of this brief is a false close of #1568.

<details><summary>full</summary>

I'll review the spec against the actual detector, issue #1568, and the existing fixture pattern so I can name concrete evasion paths rather than generic ones.Issue text is in. Next I’ll read the detector, its known-gaps docstring, and the #1540 fixture pattern so the evasion claims map to actual APIs.The issue grew from three gaps to five in later comments. I’ll locate the detector and the #1540 fixture pattern next so the review is against the current module, not the brief’s older count.This checkout is stale. I’ll read the detector from the canonical tree and the lane-1568 worktree.The brief still lists three gaps; the issue now has five. I’ll read `walk()`, `analyzeAst()`, and the #1540 tests to see which ACs can be checked by string presence instead of real semantics.The spec can be marked done while every documented false-PASS still exists. The acceptance criteria check the three example snippets, not the properties those snippets are examples of.

The detector already fails closed on pipes, subshells, `eval`, and `bash -c`. These gaps are about constructs it currently **accepts**. That is the wrong place to be pattern-matching.

---

## What the spec actually checks

Quoted acceptance criteria:

> `walk()` (or its replacement) only credits a guard invocation found on a guaranteed-to-execute path
>
> `guard || <anything unconditionally successful>` is rejected, not just the `isTruthyNoop()` allow-list
>
> Unquoted parameter/command-substitution expansions are field-split before argv inspection, so a space-containing value in `--base $VAR` is caught
>
> New fixtures reproducing all three (this issue's shell snippets above are the starting point)

And:

> A sound fix to #1 (proper `||`/`&&` exit-code-dependency modeling) should subsume this rather than growing `isTruthyNoop()`'s allow-list further

Two different properties are being treated as one, and both are then reduced to the examples.

**Property A (credit / gap 1):** a PASS must not rest on a guard invocation that bash would not run.

**Property B (status / gap 2):** a PASS must not be possible when the step can exit 0 after the guard exited nonzero.

AC1 only states A. The issue claims A subsumes B. It does not. In `guard || echo ignored` the guard **is** on a guaranteed-execution path (left of `||` always runs). A faithful AC1 implementation leaves gap 2 open. That is the central design error.

---

## Cooperative but lazy author

Meets every checkbox. Does not implement the properties.

### 1. Close #1568 with gaps 4 and 5 still open

The brief says:

> Issue #1568 in full: `gh issue view 1568` (three documented false-PASS classes

and later `Closes #1568`.

`gh issue view 1568 --comments` already superseded that list. Gap 4 (`set +e` + trailing `exit 0`) and gap 5 (prefix assignment applied before argv resolution) are in the issue comments, the module docstring (items 4–5), and the issue's own "Acceptance (supersedes the prior 4-item list)" block. They are not in this brief's AC.

Lazy path: implement the three snippets, trim those three docstring bullets, leave 4–5 as "still open", coordinator merges with `Closes #1568`. The AC even permits this:

> The module docstring's "Known gaps" section is updated/trimmed as each is closed

"As each is closed" + a three-item list = delete three bullets, ship.

Worse: the brief claims the docstring "already names these three gaps accurately." It names **five**. A lazy author never reads past the pasted AC.

### 2. Special-case the three snippets (the #1540 test will still go green)

The fixtures AC names "this issue's shell snippets" as the starting point. The existing mutation-proof test is:

```859:886:tests/unit/migration-immutability-guard.test.ts
    it("old phrase-regex lets structural evasions through (mutation proof #1540)", () => {
      const cases = [
        "mi1-quoted-advisory.yml",
        ...
      ];
      ...
        if (!legacyPhraseRegexWouldReject(run)) {
          letThrough.push(name);
          expect(() => assertImmutabilityWiring(loadFixture(name))).toThrow();
        }
      expect(letThrough).toEqual(cases);
```

That only proves: old regex lets the fixture through, new detector throws **something**. It does not prove guaranteed-execution, exit-code dependency, or field-splitting. Three special cases pass it:

| Gap | Snippet | Lazy patch that greens the fixture |
|---|---|---|
| 1 | `true \|\| node … --base "$BASE_SHA"` | If `andor.op === "\|\|"` and `isTruthyNoop(left)`, do not set `guard` from `right`. |
| 1b | `if false; then <guard>; fi` | If `if` condition is the simple command `false`, do not credit `thenBody`. |
| 2 | `guard \|\| echo "ignored"` | Add `echo` to `isTruthyNoop()`, despite the spec forbidding it. |
| 3 | `BASE_SHA='deadbeef --advisory'; … --base $BASE_SHA` | If a resolved literal contains a space, split on `" "`. |

Near-misses that still false-PASS after that patch:

- `false && node scripts/migration-immutability-guard.mjs --base "$BASE_SHA"`
- `if true; then :; else <guard>; fi`
- `: || <guard>` (if they only folded the word `true`, not `:`)
- `true && true || <guard>` (left-assoc: left succeeds, right skipped)
- `<guard> || printf '%s\n' ignored`
- `<guard> || :` already caught; `<guard> || true` already caught; `<guard> || command true` not
- `--base $BASE_SHA` with a tab or newline in the value, not a space
- `--base $(printf '%s' 'deadbeef --advisory')`

### 3. Implement AC1 and declare gap 2 "subsumed"

Quoted:

> this is the same underlying bug as #1 … A sound fix to #1 … should subsume this

Implement "only credit guaranteed-execution paths":

- `true || guard` → right not credited → `MISSING_GUARD` → AC1 green
- `if false; then guard; fi` → then-body not credited → AC1 green
- `guard || echo ignored` → **left is guaranteed** → `ok: true` → gap 2 untouched

Then add `echo` to `isTruthyNoop` "just to make the second fixture fail," which is exactly the mechanism the issue rejected:

> do not just add more strings to that allow-list, that was explicitly rejected in the issue as unsound (an allow-list of "safe" commands can never be complete)

The prohibition is reviewable, not testable. The AC that is testable is "the echo fixture is rejected."

### 4. Field-split only the example shape

Quoted:

> `readWord()` already tracks `quoted` per literal part. `resolveParts()` needs to apply IFS-style splitting to the resolved value of any part chain where the parameter/command-substitution expansion itself was unquoted

Two spec errors make the lazy path easy:

1. `quoted` is set on **literal** and **param** parts. Unquoted `$(…)` parts are `{ kind: "subst", inner }` with **no `quoted` field**. Double-quoted `"$(…)"` is the same. The claimed hook for command-substitution does not exist. Lazy: split params only. AC3's "so" clause only mentions `--base $VAR`.
2. "IFS-style" is unspecified. Lazy: `value.split(" ")`. Tabs, newlines, and default IFS (space-tab-newline) never run.

Also not required, so not done:

- Unquoted **opaque** `$EVENT_BASE_SHA` (bound in `OPAQUE_ENV`) stays one token. Runtime value can still contain `--advisory`.
- Quoted `"$VAR"` is not given a negative fixture, so they may split quoted values too — or never write the quoted control.

### 5. Non-vacuity lives in the report, not the tree

Quoted:

> temporarily revert just your fix for that one gap and re-run the same fixture … Record what you saw for all three in **your final report**

That is ceremony. A lazy author writes "I reverted, it false-PASSed, I restored." There is no checked-in oracle. The same test file already has the right shape (`brokenHasViolations`, `legacyPhraseRegexWouldReject`). The spec does not require using it.

If the three fixes share one `walk()`, "revert just your fix for that one gap" is not even well-defined. They revert the whole function, the fixture fails as `MISSING_GUARD` for a different reason, and the report still looks complete.

### 6. Mirror the incomplete #1540 structure

Quoted:

> Mirror that exact existing test structure for your new fixtures.

The mutation-proof `cases` array already omits `mi1-negated-if-var-guard.yml` and `mi1-right-side-contaminates-left.yml`, which have individual `it()` blocks. Lazy: three new `it("rejects …")` tests that `.toThrow()` with no KIND, no message, and no `.not.toThrow(/missing immutability step|YAMLException/)`. A fixture that fails because the YAML is broken still satisfies "the NEW detector … produces a fail/reject result."

### 7. Docstring theater

Quoted:

> then trim that section to match what's actually still open

Lazy options, all AC-green:

- Replace gap 1–3 bullets with "addressed in #1568" while the special-cases remain
- Delete the entire Known gaps section, including 4 and 5, because the brief said there were three
- Leave the text, add "mitigated" — the AC is "updated/trimmed," not "accurate"

---

## Hostile author

Same checkboxes. The underlying property is false **on purpose**.

### H1. Grow `isTruthyNoop` just past the fixtures

AC2 as written **is** an allow-list:

> `guard || <anything unconditionally successful>` is rejected

"Unconditionally successful" is not a closed set. Hostile list: `true`, `:`, `/bin/true`, `/usr/bin/true`, `exit 0`, `echo`, maybe `printf`. Fixture `|| echo "ignored"` rejects. `|| cat`, `|| : true`, `|| builtin true`, `|| command echo`, `|| /bin/echo` still launder.

This is open-ended. **The mechanism is wrong**, not short of patterns. The fail-closed rule is: any `||` whose left contains the guard is `SHORT_CIRCUIT`, for every RHS. Same for any other construct that can turn guard-nonzero into step-zero (`if guard; then :; fi` has if-status 0 when the then-list is skipped; `! guard`; `set +e; guard; exit 0`).

### H2. Constant-fold only `true` and `false`

AC1's "GUARANTEED to execute (not merely reachable)" invites a tiny command-effect table. Hostile table: `true` is success, `false` is failure. Then:

```sh
: || node scripts/migration-immutability-guard.mjs --base "$BASE_SHA"
```

and

```sh
if ! true; then
  node scripts/migration-immutability-guard.mjs --base "$BASE_SHA"
fi
```

still credit the guard. Expanding that table (`:`, `/bin/true`, `echo`, `[ 1 -eq 1 ]`, `[[`, arithmetic) is the same open-ended game as `isTruthyNoop`.

Fail-closed alternative the spec does not require: only credit a guard that is a **top-level sequential statement** (not `if` then/else/elif, not `||`/`&&` RHS, not `||`/`&&` LHS unless you also enforce Property B on the operator). Over-strict on `true && guard` and `false || guard`, but sound, and it still PASSes the live workflow (the invocation is a trailing top-level simple command after setup `if`s).

### H3. Credit the guard as an `if` condition (Property B false, AC1 true)

Not in the snippets. Under bash, the status of `if` is the last command in the taken branch, or 0 if none ran:

```sh
if node scripts/migration-immutability-guard.mjs --base "$BASE_SHA"; then
  :
fi
```

The guard **runs** (AC1 satisfied). If it fails, the then-list is skipped, `if` returns 0, the step is green. Hostile author implementing "guaranteed execution" **must** accept this. The spec gives them cover.

### H4. Field-split, then inspect the unsplit argv

AC3: "field-split **before argv inspection**." Hostile: split for logging/`displayArg`, pass the original one-token argv into `inspectGuardArgv`. The `--advisory` smuggled in `$BASE_SHA` is still the `--base` **value**, and `inspectGuardArgv` allows a literal `--base` value that does not start with `--`. Fixture "has splitting" (unit-test `resolveParts`). Detector still PASSes.

Or: split, then rejoin with spaces before `inspectGuardArgv`. Same effect.

### H5. Split only when the value already contains the substring `--advisory`

Fixture is `deadbeef --advisory`. A detector that only extra-splits when `--advisory` is in the expansion looks correct on that fixture and misses `--enforce`, glued `--base=…--advisory`, or a second word that is a wrapper.

### H6. Keep `walk()` credit, add a sibling deny-list of source regexes

Despite the module existing to replace phrase-regex:

```js
if (/true\s*\|\|/.test(run)) return fail(KIND.SHORT_CIRCUIT, …)
if (/if\s+false/.test(run)) return fail(…)
if (/\|\|\s*echo/.test(run)) return fail(…)
```

The structural functions named in the brief (`walk`, `resolveParts`, …) still exist. Fixtures reject. `true||guard` (no spaces), `if false ;then`, `||echo` with a tab, all still PASS.

This is open-ended pattern-matching over source. The spec's "mirror existing test structure" with `.toThrow()` and no KIND/message pin does not catch it. Existing tests **do** pin messages (`/\|\| true/`, `/negated with !/`). The new AC does not.

### H7. Non-vacuity fraud

"Temporarily revert just your fix": comment out the new `if (leftIsTrue) skipRight` for one second, screenshot `ok: true`, restore. For gap 2, reverting the `echo` allow-list entry is exactly reverting an allow-list — which "proves" the fixture was pinned to that string. The report looks like non-vacuity. The property is still an allow-list.

### H8. Break the live workflow test, then weaken the analysis

The live step (`.github/workflows/schema-migration-guard.yml` around the "Advisory — migration file immutability" step) is a long script of `if`s and then a bare guard. This test must stay green:

```587:596:tests/unit/migration-immutability-guard.test.ts
    it("always invokes the guard ...") {
      const result = assertImmutabilityWiring(load(yml) as GuardDoc);
      expect(result.ok).toBe(true);
```

Scope forbids touching that YAML. Hostile "guaranteed" model: any script that contains `if` credits nothing → live test red → they punch a hole ("if the guard also appears outside any `if`, credit it") which re-opens `if false; then guard; fi; guard` (dead guard plus a second real one — OK) **and** `if false; then guard; fi` if they count any appearance… or they special-case the live file. The spec gives no rule for sibling statements after `if`.

---

## Why the mechanism is wrong (open-ended spaces)

Say this plainly, as requested:

1. **"Unconditionally successful command"** is an infinite set. Extending `isTruthyNoop` cannot close gap 2. Fail-closed: `guard || *` is always `SHORT_CIRCUIT`.

2. **"Guaranteed to execute given everything before it"** without a closed effect model for simple commands is the same game on the other operand (`true`, then `:`, then `echo`, then `[`, …). Fail-closed: do not credit invocations that sit in a conditionally-executed position (`if` bodies, `||`/`&&` RHS). Do not try to prove the condition.

3. **Field-splitting of unknown values** is not a regex problem, but treating unquoted **opaque** expansions as a single argv word is a remaining infinite family. Fail-closed: unquoted opaque or unresolved expansion in argv → `UNANALYZABLE`.

4. **Source-regex deny-lists** over the three snippets are unbounded by construction. The module was rewritten in #1567 to stop doing that.

The existing detector already knows the fail-closed move: pipes, `&`, subshells, `eval`, `bash -c`, `${{ }}` all throw `UNANALYZABLE`. Gaps 1–3 currently **accept**. The spec lets an implementer add three more accept-side special cases instead of moving those constructs onto the reject/unanalyzable side.

---

## Related property the spec will cause the implementer to get wrong

Quoted fix shape for #1:

> track, for each AST node, whether it is on a path GUARANTEED to execute (not merely reachable) given everything before it. Only accept a guard invocation found on a guaranteed-execution path.

Consequences if implemented as written:

| Script | Guard runs? | Step status depends on guard? | AC1 | Wanted |
|---|---|---|---|---|
| `true \|\| guard` | no | n/a | reject | reject |
| `false \|\| guard` | yes | yes | accept (if they fold `false`) | accept |
| `guard \|\| echo x` | **yes** | **no** | **accept** | **reject** |
| `if false; then guard; fi` | no | n/a | reject | reject |
| `if guard; then :; fi` | yes | **no** (if-status 0 on failure) | **accept** | **reject** |
| `false && guard` | no | n/a | accept unless they fold `false` | reject |
| `set +e; guard; exit 0` (gap 4) | yes | no | accept | reject |
| `GUARD=/dev/null; GUARD=real node "$GUARD" …` (gap 5) | no | n/a | accept (credits a mis-resolved invocation) | reject |

AC1 cannot be the success criterion for this module.

The issue comment already recorded that `guard && exit 0` is over-strict (Property B does not fail). The spec does not say whether to keep, drop, or re-derive that rule. A control-flow rewrite will hit `mi1-and-exit-0.yml` and the named test `"rejects && exit 0 short-circuit around the guard (#1540)"`. Absolute rule says do not delete that test. The implementer will keep a special case that their new model says is wrong. Spec must say: keep the over-strict `&& exit 0` reject until a dedicated change, **or** explicitly replace that test as part of this issue.

---

## MUST CHANGE BEFORE IMPLEMENTATION

1. **Source of truth is the issue comments, not the pasted 3-item list.** The brief must include gaps 4 (`set +e` + trailing `exit 0`) and 5 (prefix assignments must not affect that command's own argv, and must not persist when the node has argv), plus their fixtures. Either that, or it must **not** say `Closes #1568` / "issue in full" / "three gaps." Shipping 3/5 and closing the issue is the first evasion and is already licensed by this text.

2. **Replace AC1+AC2 with the two safety properties, fail-closed.** A PASS is allowed only if (A) every bash execution of the step that can complete invokes the guard with the argv `inspectGuardArgv` saw, and (B) the step cannot exit 0 when that invocation exited nonzero. "Guaranteed to execute" does not imply (B). `guard || echo ignored` is the counterexample. Do not grow `isTruthyNoop`. The operational rule for (B) on `||` is: if the left contains the guard, reject for any right. Same class: `if guard; then :; fi`.

3. **Do not define success by the three snippets.** Each gap needs the issue snippet **and** one near-miss that a special-case of that snippet misses, at minimum:
   - gap 1: `false && guard` and/or `if true; then :; else guard; fi`
   - gap 2: `guard || printf '%s\n' ignored` (not `echo`)
   - gap 3: unquoted command substitution `--base $(printf '%s' 'deadbeef --advisory')`, plus a **negative** fixture that quoted `"$VAR"` with a space does **not** split
   - gap 4/5: the snippets already in the issue comments

4. **AC3 must fail closed on unknown splits, and must fix quoting on subst.** Unquoted opaque/unresolved expansions in argv → `UNANALYZABLE`. `readWord()` does not set `quoted` on `subst` parts; the spec's "already tracks `quoted`" claim is false for command substitution and must be an explicit parser change. Split on default IFS (space/tab/newline), not `String#split(" ")`. Splitting must change the argv that `inspectGuardArgv` sees, not a debug copy.

5. **Non-vacuity is a checked-in oracle, not a report.** Add the new fixtures to the existing `"old phrase-regex lets structural evasions through (mutation proof #1540)"` `cases` array. Each new `it()` must pin KIND/message and `.not.toThrow(/must have no if|missing immutability step|YAMLException/)` like the #1540 tests. Optional but the only real "revert the fix" pin: keep a named broken predicate (current `walk` credit / current `isTruthyNoop` / current non-splitting `resolveParts`) in the test file, the same way `brokenHasViolations` already works.

6. **Docstring:** trim gaps 1–3 only after the properties (not the snippets) are closed. Gaps 4–5 stay until they are in scope and closed. Do not delete the Known gaps section.

7. **State the live-workflow invariant.** `.github/workflows/schema-migration-guard.yml`'s immutability step must still `ok: true` (existing test). Sibling statements after `if` are still credit-candidates. Do not treat "the script contains `if`" as poisoning the trailing guard. Do not touch that YAML.

8. **Say what happens to `mi1-and-exit-0.yml`.** Keep the over-strict reject (Absolute rule / existing named test) unless this issue explicitly owns changing it.

MUST CHANGE BEFORE IMPLEMENTATION: items 1–8 above. Without 1–4 in particular, a green implementation of this brief is a false close of #1568.

</details>

## Lens: scope
## MUST CHANGE BEFORE IMPLEMENTATION

1. **Stop claiming gap 1 subsumes gap 2.** Replace “guaranteed-execution” + “exit-code-dependency” with the two fail-closed rules above. Do not grow `isTruthyNoop`. Do not build a general exit-code dataflow (that is gap 4).

2. **State that sequential successors of `if` remain credit-eligible.** Without this, the live `schema-migration-guard.yml` analysis fails and the patch gets reworked.

3. **Field-split at `resolveArgv`, not in `resolveParts` / assignments.** Add `quoted` to subst parts in `readWord`. Fail closed on unquoted opaque/unresolved expansions in argv (cannot split, can smuggle `--advisory`).

4. **Name the real test hook.** Extend `tests/unit/migration-immutability-guard.test.ts` and append each new fixture to the mutation-proof `cases` array. Do not create `immutability-step-detector*.test.ts`. Encode non-vacuity in that array (and optionally a named broken predicate), not a revert in the implementer report.

5. **Keep `nodeContainsGuard` in lockstep with `walk()`**, or extract one traversal both use. Spec `walk() (or its replacement)` without this will regress #1540 rounds 4–6.

6. **Do not `Closes #1568` on a 3-of-5 patch.** Either add gaps 4 and 5 (and fixtures) to this spec, or keep items 4–5 in the docstring and drop `Closes #1568`. Correct the false “feeds migration-lint” line so nobody edits `migration-lint.mjs`. Do not delete `legacyPhraseRegexWouldReject` or weaken `mi1-and-exit-0.yml`.

7. **Do not pull `isGuardSensorFile` / `MUTATION_PROOF_ENFORCEMENT_PATHS` into this PR.** File that as a follow-up: the detector filename is not a guard/sensor basename, so this gate still cannot protect its own file.

<details><summary>full</summary>

I'll review this spec for self-coverage and scope gaps by reading the issue, the detector, and how it's wired into the rest of the repo.Issue #1568 names three false-PASS classes. Next I’ll read the detector, its tests, and every caller so the review can check self-coverage.The detector isn’t in this checkout, so I’ll look at the lane worktree and origin/main for the real module, tests, and callers.The detector is in the lane worktree. Next I’ll map `walk()`, callers, tests, and CI so the review can catch self-coverage holes.The detector is imported in tests; I still need the live call path in `migration-lint` and any other copies of this check.The spec cannot be implemented as written. It treats two different safety properties as one algorithm, points the implementer at a test file that does not exist, and tells the PR to close an issue whose live acceptance list is five gaps, not three.

## Self-coverage: this gate does not cover its own enforcement path

**The detector is not a `migration-lint` gate.** The spec asserts:

> This module IS a gate (it feeds migration-lint's guard verification)

That is false. `assertImmutabilityWiring` / `analyzeImmutabilityWiring` are imported in exactly one place: `tests/unit/migration-immutability-guard.test.ts`. `scripts/migration-lint.mjs` does not import the detector. The live check is a unit test that loads `.github/workflows/schema-migration-guard.yml` and runs the analyzer on it. An implementer who “wires it into migration-lint” to match the spec will leave the stated scope boundary:

> Stay inside `scripts/immutability-step-detector.mjs` and its test/fixture files.

**The detector file is invisible to the mutation-proof sensor.** `isGuardSensorFile` only matches `scripts/` / `src/lib/` basenames against `/(guard|guards|sensor|sensors)/i`, plus an explicit enforcement-path list. `immutability-step-detector.mjs` matches neither. `agent-quality-sensors-lib.mjs` already documents the failure mode:

> Logic moved into a file matching neither is invisible to this check.

PR #1567 extracted the gate into that filename. This spec does not rename it, add it to `MUTATION_PROOF_ENFORCEMENT_PATHS`, or otherwise make detector edits fire the sensor. Weakening `walk()` / `resolveParts()` is then a quiet `scripts/` change, not a guard-file change.

That hole is pre-existing and should be a follow-up, not stuffed into this PR (touching `agent-quality-sensors-lib.mjs` is out of this spec’s file scope). It still means **this change does not cover itself**.

**`walk()` has a hand-maintained twin.** `nodeContainsGuard()` is documented as having drifted from `walk()` twice already (#1540 rounds 4 and 5). The spec says:

> `walk()` (or its replacement) only credits a guard invocation found on a guaranteed-to-execute path

and never names `nodeContainsGuard`, `isGuardNode`, or `isGitDiffQuietNode`. Replacing `walk()` without extracting one shared traversal reopens those bugs.

**The mutation-proof hook is not where the spec says it is.** Quoted:

> likely `tests/unit/immutability-step-detector*.test.ts`

That file does not exist. The #1540 pattern lives in `tests/unit/migration-immutability-guard.test.ts`, in `"old phrase-regex lets structural evasions through (mutation proof #1540)"`, which is a **closed `cases` array**. New fixtures that are not appended there are not in the old+new RED/GREEN proof. That array already omitted `mi1-negated-if-var-guard.yml` and `mi1-right-side-contaminates-left.yml`; copying it as-is repeats the miss.

Non-vacuity is specified as a one-shot report, not a checked-in oracle:

> temporarily revert just your fix for that one gap and re-run the same fixture

After the coordinator commits, that revert is gone. The durable pin is the `cases` array plus a `brokenHasViolations`-style predicate (already in the same test file). Also, “revert just that one gap” is impossible if gaps 1 and 2 share one implementation, which the spec itself demands.

## Rename / re-export / reachable copies

- **No other production caller.** There is no re-export and no second analyzer. The only adjacent copy of the old contract is `legacyPhraseRegexWouldReject` inside the same module, kept for mutation proof. Do not delete it.
- **Guard-script matching is path-literal.** `looksLikeGuardScript` accepts `scripts/migration-immutability-guard.mjs` or `endsWith("/" + GUARD_SCRIPT)`. `./scripts/...` does not match. Out of this issue’s three snippets, but a rename of the *guard* is how you disable the detector without touching it. Spec correctly does not expand into that; it also does not say to leave it documented as still open.
- **Job/step lookup is name-literal.** `findImmutabilityStep` keys on `IMMUTABILITY_JOB_NAME` and `IMMUTABILITY_STEP_NAME`. The test helper `immutabilityStep()` re-hardcodes the same step title instead of using the exported constants. New fixtures copied from that helper inherit the duplicate.

## Adjacent logic that hand-rolls the same bug

Gap 2 is specified only as `guard || <anything unconditionally successful>`. The stated mechanism is broader:

> the real question is "does the overall script's exit code depend on the guard's exit code"

Same class, not in the spec, already next to existing fixtures:

| Construct | Guard runs? | Step can still be 0 on guard failure? | Today |
|---|---|---|---|
| `if node …guard… --base "$SHA"; then :; fi` | yes (condition) | yes (`if` status is 0 when the cond is false) | PASS |
| `set +e; guard; exit 0` | yes | yes | PASS — **issue gap 4** |
| `GUARD=/dev/null; GUARD=scripts/… node "$GUARD" --base "$SHA"` | no (real bash) | yes | PASS — **issue gap 5** |

`mi1-negated-if-cond-guard.yml` already treats “guard as `if` condition” as in-scope for `!`. The un-negated form is the same status-launder as `guard || echo` and is not listed.

## Scope too wide

**“Exit-code-dependency modeling” swallows gap 4.** Quoted:

> A sound fix to #1 (proper `||`/`&&` exit-code-dependency modeling) should subsume this

If that is implemented as a general property of the script, `set +e` + trailing `exit 0` falls out automatically — and that is issue item 4, which this spec’s AC list omits. Implementers will either take gap 4 without fixtures (scope creep, under-tested) or claim the modeling while leaving `set +e` as a false PASS (the overclaim #1567 already had to walk back).

**Evaluating `if`/`||` predecessors is unbounded.** “Guaranteed given everything before it” invites a condition evaluator (`true`, `false`, `[ 1 -eq 1 ]`, `[[`, arithmetic). The live step in `schema-migration-guard.yml` is several `if`s, then a bare guard. If sequential statements *after* an `if` are treated as not guaranteed, the existing test

```587:595:tests/unit/migration-immutability-guard.test.ts
    it("always invokes the guard (no end-state git-diff skip) and omits --advisory", () => {
      const result = assertImmutabilityWiring(load(yml) as GuardDoc);
      expect(result.ok).toBe(true);
```

goes red and the implementer will start special-casing the live script.

**`Closes #1568` is too wide for a 3-item spec.** Issue comments superseded the pasted list. Current acceptance includes gaps 4 and 5. The docstring already lists five known gaps. Shipping 1–3 and closing the issue is how the remaining false-PASSes disappear from tracking.

**Full `npm run build` green gate** is repo policy, not extra product scope. Leave it.

## Scope too narrow (the design errors)

**Gap 1’s algorithm does not close gap 2.** Quoted AC1:

> only credits a guard invocation found on a guaranteed-to-execute path

In `guard || echo "ignored"` the guard *is* guaranteed (left of `||` always runs). A faithful AC1 patch still returns `ok: true` for gap 2. They are not “the same underlying bug.”

The bounded fail-closed rules that actually match the three snippets, without a shell-semantics evaluator:

1. **Credit** a well-formed guard only as a sequential statement or as the **left** of `&&`/`||`. Never credit `||`/`&&` RHS, `if`/`elif`/`else` bodies, or `if` conditions (conditions are the `if guard; then :; fi` launder).
2. **Reject** `guard || <any RHS>` (deny-by-default). Do not grow `isTruthyNoop`. Keep the existing `guard && exit 0` rejection so `mi1-and-exit-0.yml` does not get weaker.
3. Sequential statements after an `if` stay credited. That is what keeps the live workflow green.

**Gap 3 is specified at the wrong function, against parser state that does not exist.** Quoted:

> `readWord()` already tracks `quoted` per literal part. `resolveParts()` needs to apply IFS-style splitting

- `quoted` is set on literals and params. Both `$(...)` sites push `{ kind: "subst", inner }` with **no `quoted` flag**, so quoted vs unquoted command substitution is indistinguishable. The issue’s own text says the gap applies to unquoted command substitution.
- Bash does **not** field-split in assignment context. Splitting inside `resolveParts()` (shared by `applyAssignment` and argv) will corrupt env modeling used by round 6/7 tests. Splitting belongs in `resolveArgv` (command argv words only).
- Unquoted **opaque** expansions cannot be split. The live `--base` path already accepts an opaque `--base` value. `--base $(git rev-parse …)` unquoted would still collapse to one opaque token unless that case is fail-closed (`UNANALYZABLE`).

---

## MUST CHANGE BEFORE IMPLEMENTATION

1. **Stop claiming gap 1 subsumes gap 2.** Replace “guaranteed-execution” + “exit-code-dependency” with the two fail-closed rules above. Do not grow `isTruthyNoop`. Do not build a general exit-code dataflow (that is gap 4).

2. **State that sequential successors of `if` remain credit-eligible.** Without this, the live `schema-migration-guard.yml` analysis fails and the patch gets reworked.

3. **Field-split at `resolveArgv`, not in `resolveParts` / assignments.** Add `quoted` to subst parts in `readWord`. Fail closed on unquoted opaque/unresolved expansions in argv (cannot split, can smuggle `--advisory`).

4. **Name the real test hook.** Extend `tests/unit/migration-immutability-guard.test.ts` and append each new fixture to the mutation-proof `cases` array. Do not create `immutability-step-detector*.test.ts`. Encode non-vacuity in that array (and optionally a named broken predicate), not a revert in the implementer report.

5. **Keep `nodeContainsGuard` in lockstep with `walk()`**, or extract one traversal both use. Spec `walk() (or its replacement)` without this will regress #1540 rounds 4–6.

6. **Do not `Closes #1568` on a 3-of-5 patch.** Either add gaps 4 and 5 (and fixtures) to this spec, or keep items 4–5 in the docstring and drop `Closes #1568`. Correct the false “feeds migration-lint” line so nobody edits `migration-lint.mjs`. Do not delete `legacyPhraseRegexWouldReject` or weaken `mi1-and-exit-0.yml`.

7. **Do not pull `isGuardSensorFile` / `MUTATION_PROOF_ENFORCEMENT_PATHS` into this PR.** File that as a follow-up: the detector filename is not a guard/sensor basename, so this gate still cannot protect its own file.

</details>

## Lens: verification
## MUST CHANGE BEFORE IMPLEMENTATION

1. **Reconcile AC1 with AC2.** Do not claim guaranteed-execution subsumes `guard || echo`. Require both: (i) do not **credit** a guard on `||` RHS / `if` then-else-elif bodies (gap 1); (ii) if a **credited** guard is the left of `||`, reject as `short-circuit` for **any** RHS that is not proven to propagate failure — default-reject, not a larger `isTruthyNoop` set (gap 2). State explicitly that `guard && exit 0` stays rejected so `it("rejects && exit 0 …")` is untouched.

2. **Pin fixtures and expected kinds, not `toThrow()`.**
   - Gap 1: `true || <guard>` **and** `if false; then <guard>; fi`, both `ok: false`; prefer `missing-guard` (never ran). Optional extra: `: || <guard>` so the left is not the token `true`.
   - Gap 2: at least two literal RHS commands **outside** the current noop set, e.g. `echo "ignored"` **and** `printf ignored`, both `short-circuit`. One RHS is allow-list bait.
   - Gap 3: the issue assignment **unquoted** must throw `/--advisory/`; the **same** assignment **quoted** must remain `ok: true`; unquoted `$VAR` with no IFS character must remain `ok: true`. Split in `resolveArgv`, not `resolveParts`. Stamp `quoted` on subst parts before claiming the command-substitution half, or drop that half from this ticket (current AST cannot see it; a `$(printf … --advisory)` fixture is already red and old-regex-red).

3. **GREEN that AC1 must not break:** sequential statements after `if` remain credited. The live `schema-migration-guard.yml` immutability step must stay `ok: true` (`"always invokes the guard …"`). Conservative rule: if-bodies not guaranteed; **siblings after** `if` are.

4. **Use the real #1540 harness:** add YAML under `tests/fixtures/workflow-contract-1522/`, dedicated `it("rejects …")` message tests mirroring `mi1-or-true.yml`, and append names to the existing mutation-proof `cases` array. Do **not** treat a manual “revert my fix” log as the proof; it is not replayable and is not separable for gaps 1–2.

5. **Do not `Closes #1568` while gaps 4 and 5 remain in the issue comments and the docstring.** Either put 4 and 5 in this lane (they are also current false-PASSes; #5 is a regression vs the phrase-regex) or keep them in “Known gaps,” point at a still-open issue, and do not close #1568. The line “the docstring already names these three gaps accurately” is false.

Until those five are in the spec, an implementer can land a patch that greens every written checkbox and still ship an allow-list `echo`, a `||`-only rule that never models `if`, a `resolveParts` splitter that breaks assignments, or a close of #1568 with two documented false-PASSes still live.

<details><summary>full</summary>

I'll review this spec for whether each acceptance criterion can actually be proven, starting from the issue, detector, and existing fixture pattern.The issue matches the spec; next I’ll inspect the detector, current tests, and the #1540 RED/GREEN fixture pattern so I can judge whether each criterion is actually provable.The workspace checkout doesn’t have the detector; I’ll read it from the lane worktree and the test fixtures that define the #1540 proof pattern.I’ll confirm the three claimed false-PASSes against the current detector and inspect how the live workflow would interact with a “guaranteed-execution” rule.The current detector **does** false-PASS all three issue snippets, and the old phrase-regex false-PASSes them too. That much of the spec is real. What is not real is that the written acceptance criteria, as tests, would prove the **classes** the issue named.

I ran `analyzeImmutabilityRun` / `legacyPhraseRegexWouldReject` against the spec snippets on `0b28c032`. Baseline:

| snippet | new detector | old regex |
|---|---|---|
| `true \|\| node … --base "$BASE_SHA"` | `ok: true` | let-through |
| `if false; then …; fi` | `ok: true` | let-through |
| `… --base "$BASE_SHA" \|\| echo "ignored"` | `ok: true` | let-through |
| `BASE_SHA='deadbeef --advisory'; … --base $BASE_SHA` | `ok: true`, argv `--base`=`"deadbeef --advisory"` (one word) | let-through |
| same assignment, quoted `"$BASE_SHA"` | `ok: true`, **identical** argv | let-through |

So the snippets are valid RED cases today. The holes are in how the spec says to **prove they were closed**.

---

## AC1 — “only credits a guard on a guaranteed-to-execute path”

> `walk() (or its replacement) only credits a guard invocation found on a guaranteed-to-execute path`

**How it would actually be demonstrated.** After the fix, `analyzeImmutabilityRun('true || node scripts/migration-immutability-guard.mjs --base "$BASE_SHA"')` must return `ok: false`. The honest kind for “the guard never runs” is `missing-guard`, not a leftover `short-circuit` finding on some other node. The same for `if false; then <guard>; fi`. The live step in `.github/workflows/schema-migration-guard.yml` must stay `ok: true` — the existing test `"always invokes the guard …"` is the GREEN control, because that `run:` block has several `if`s **and then** a sequential `node … --base "$BASE_SHA"`. Sibling-after-`if` is guaranteed; `then` of `if false` is not.

**What makes that demonstration hollow.**

1. **The spec’s own fix-shape for AC1 does not imply AC2**, even though it claims it does. Quote:

   > **Fix shape:** track, for each AST node, whether it is on a path GUARANTEED to execute (not merely reachable) given everything before it. Only accept a guard invocation found on a guaranteed-execution path.

   On `guard || echo "ignored"` the guard **is** guaranteed to execute: it is the left child of `||`. Crediting-only-guaranteed-paths still false-PASSes gap 2. I confirmed the current AST walk already credits that left-hand guard and returns `ok: true`.

2. **`if false` is load-bearing and is not a required fixture.** Gap 1’s problem statement gives two snippets; AC4 then says “new fixtures reproducing all three (this issue’s shell snippets above are the starting point)”. An implementer who only adds `true || guard` can satisfy AC1+AC2 with one rule: “any `||` whose tree mentions the guard is `SHORT_CIRCUIT`”. That never models `if` at all. Without a committed `if false; then <guard>; fi` fixture, AC1 is unproven.

3. **`toThrow()` without a kind is a fake red.** A tokenizer/parse regression that throws `unanalyzable` also fails `assertImmutabilityWiring`. That is not proof the invocation was not credited.

4. **“Only credits” is a universal; one `true ||` fixture is an instance.** Special-casing the token `true` (or the `isTruthyNoop` set) would green that fixture and miss `: || guard` / `/bin/true || guard`. Conservative and sound is: **never credit a right-hand `||` child or an `if` then/else/elif body**, without needing a `true`/`false` oracle. The spec does not pin that decision, so two reasonable implementations diverge.

---

## AC2 — “`guard || <anything unconditionally successful>` is rejected, not just the allow-list”

> `guard || <anything unconditionally successful>` is rejected, not just the `isTruthyNoop()` allow-list
>
> do not just add more strings to that allow-list, that was explicitly rejected

**How it would actually be demonstrated.** `analyzeImmutabilityRun` on `node scripts/migration-immutability-guard.mjs --base "$BASE_SHA" || echo "ignored"` returns `ok: false` with `kind: "short-circuit"`. A second RHS that is also **not** in `isTruthyNoop`’s set (`true`, `:`, `/bin/true`, `/usr/bin/true`, `exit 0`) must do the same — I confirmed `|| printf ignored` is today’s same false PASS (`ok: true`). The distinguishing invariant is: those RHS commands still fail `isTruthyNoop` (argv length 2 already makes `echo "ignored"` miss the current predicate) **and** the detector still rejects. Existing `mi1-or-true.yml` must keep throwing `/short-circuited with \|\| true/` (or a strictly more general message that still matches).

**What makes that demonstration hollow.**

1. **A single `echo` fixture cannot prove “not an allow-list.”** Adding `echo` to `isTruthyNoop` and relaxing `argv.length !== 1` greens exactly the spec’s snippet, which is the fix the issue forbade. Reverting “just that fix” then going back to a false PASS is the mutation of **the mutation**, not of the class.

2. **`$RECOVERY` as RHS is already red for a different reason.** I ran it: `kind: "unanalyzable"` / `unresolved command name $RECOVERY`. Using that as the “anything” case is a fake red — reverting the `||` model leaves it failing.

3. **Exit-code-dependency vs guaranteed-execution are different properties**, and the spec asserts they are the same:

   > this is the same underlying bug as #1 — the real question is "does the overall script's exit code depend on the guard's exit code"

   AC1’s text is reachability. AC2’s text is exit-status laundering. A PR can claim both ACs and only implement one.

4. **A sound `&&` model collides with an already-named test.** The module docstring (and #1568 comment) already says `guard && exit 0` is over-strict, not unsafe. Exit-code-dependency would **stop** rejecting it. That breaks `it("rejects && exit 0 short-circuit around the guard (#1540)")`. Absolute rule: do not rename/delete that block. The spec never says “leave `&& exit 0` over-strict.” An implementer who “does AC2 properly” is forced to weaken a named test or to keep a special case the new model says is wrong.

---

## AC3 — “unquoted expansions are field-split so `--base $VAR` with a space is caught”

> Unquoted parameter/command-substitution expansions are field-split before argv inspection, so a space-containing value in `--base $VAR` is caught
>
> `resolveParts()` needs to apply IFS-style splitting to the resolved value of any part chain where the parameter/command-substitution expansion itself was unquoted

**How it would actually be demonstrated.** Same assignment, three outcomes:

- `BASE_SHA='deadbeef --advisory'; … --base $BASE_SHA` → `ok: false`, message matches `/--advisory/` (same regex family as `mi1-var-advisory.yml` / `mi1-quoted-advisory.yml`). Today it is `ok: true` with a **single** `--base` value `"deadbeef --advisory"`.
- `BASE_SHA='deadbeef --advisory'; … --base "$BASE_SHA"` → stays `ok: true` (quoted, one word, not a flag). Today this argv is **identical** to the unquoted case — so this GREEN is the only thing that proves you split rather than “reject spaces in `--base` values.”
- `BASE_SHA='deadbeef'; … --base $BASE_SHA` → stays `ok: true` (unquoted but one field). Distinguishes splitting from “reject every unquoted `$VAR`.”

**What makes that demonstration hollow.**

1. **`toThrow()` on the unquoted fixture alone is satisfied by three wrong fixes:** fail-closed on any unquoted param; reject any `--base` value containing a space (quoted or not); or a parse error while touching `resolveParts`. None of those is field-splitting. The quoted GREEN is currently a **passing** control; without asserting it remains `ok: true`, AC3 is unproven.

2. **The spec’s split layer is the wrong function.** `resolveParts()` also feeds `applyAssignment()`. Splitting inside it would break `BASE_SHA='deadbeef --advisory'` as a single bound value — the assignment **must** stay one string, and only **unquoted use in argv** splits. The split belongs in `resolveArgv()` (word → argv words), not in `resolveParts()`. An implementer who follows the quoted fix shape literally corrupts env and can produce a fake red (missing-guard / unanalyzable) on the very fixture.

3. **Command substitution is in the AC and not in the AST.** Quote: “`readWord()` already tracks `quoted` per literal part.” True for params inside `"…"` (`quoted: true`). **False for `$(…)`:** both the double-quote branch and the unquoted branch push `{ kind: "subst", inner }` with no `quoted` flag. You cannot implement “unquoted command-substitution expansions are field-split” on the current AST. Also, `$(printf 'deadbeef --advisory')` is already `unanalyzable` (`command substitution printf`) and the old regex **rejects** it because `--advisory` sits after `.mjs` on the same line — so it cannot go in the #1540 `cases` array. As written, the command-substitution half of AC3 is either unimplemented (silently) or proven with a fixture the mutation-proof test will refuse.

4. **“IFS-style” vs `split(' ')`.** One space in `'deadbeef --advisory'` does not prove tab/newline (default IFS). `value.split(" ")` greens the issue snippet and leaves `deadbeef\t--advisory` as one word.

---

## AC4 — “mutation-proof coverage matching the #1540 pattern (old + new, RED/GREEN)”

> New fixtures reproducing all three … with mutation-proof coverage matching the #1540 pattern (old + new detector, RED/GREEN) — i.e. each new fixture must be a case where the OLD phrase-regex detector also would have produced a false PASS … and the NEW detector, once your fix lands, correctly produces a fail/reject result.

**How it would actually be demonstrated.** The pattern is already in `tests/unit/migration-immutability-guard.test.ts`, not a phantom `immutability-step-detector*.test.ts`:

1. YAML under `tests/fixtures/workflow-contract-1522/mi1-*.yml` (see `mi1-or-true.yml`).
2. A dedicated `it("rejects …")` with a **message** regex and `not.toThrow(/must have no if|missing immutability step|YAMLException/)`.
3. The fixture **name** appended to the `cases` array in `it("old phrase-regex lets structural evasions through (mutation proof #1540)")`, which asserts `legacyPhraseRegexWouldReject(run) === false` **and** `assertImmutabilityWiring` throws, and `expect(letThrough).toEqual(cases)`.

That third check is a real sensor: a gap-3 fixture written as `node … --base $BASE_SHA --advisory` would make the old regex reject (`mjs[^\n]*--advisory`) and fail `letThrough === cases`.

**What makes that demonstration hollow.**

1. **The spec conflates that CI-durable pattern with a different ritual:**

   > For each of the three fixtures: run it against your fixed detector … then temporarily revert just your fix for that one gap and re-run

   That revert is a one-shot report, not an artifact. Reviewers cannot replay it from the PR. It also **cannot be done “per gap”** under the spec’s own claim that gaps 1 and 2 are one fix. A tangled patch “reverted for gap 1” that also drops gap 2 is not a single-predicate mutation.

2. **`toThrow()` inside the mutation-proof loop does not check kind.** That is the existing #1540 test’s own weakness; copying it for these three gaps copies the hole. Dedicated `it("rejects …")` tests with `/--advisory/`, `/short-circuit/`, `/missing/` (or equivalent) are what pin the class. The spec does not require those message regexes.

3. **“Three fixtures” vs four snippets** lets `if false` drop out, which collapses AC1 into AC2 as above.

The in-file precedent for a **durable** invert is `brokenHasViolations` in the same test file — a predicate that still PASSes the new fixtures. The spec never asks for that, and asks for a manual revert instead.

---

## AC5 — “Known gaps section is updated/trimmed as each is closed”

> The module docstring's "Known gaps" section is updated/trimmed as each is closed
>
> Read the module docstring's "Known gaps" section — it already names these three gaps accurately

**How it would actually be demonstrated.** After the patch, gaps 1–3 are gone from the docstring; whatever is still open remains, with the same honesty bar #1567 just set.

**What makes that demonstration hollow.**

The docstring does **not** name three gaps. It names **five**, matching issue comments that **supersede** the three-item acceptance list (`set +e` + trailing `exit 0`; prefix-assignment env snapshot). I confirmed both remaining snippets still false-PASS (`gap4` `ok: true`; `gap5` `ok: true`). The spec also says the PR body will carry `Closes #1568`. Closing #1568 after trimming 1–3 is a **false close**: the issue’s latest acceptance list still contains items 4 and 5. Deleting the whole “Known gaps” section would also “trim” AC5 while un-documenting live false-PASSes.

Gap 5 is worse than the spec’s “none of these make anything worse than the regex” line: on `GUARD=/dev/null` then `GUARD=<path> node "$GUARD" --base …`, **the old regex rejects** (`legacyRejects: true`, missing `node scripts/… --base` substring) and the **new** detector passes. That is a regression vs #1527, not a tie.

---

## Cross-cutting: claimed proof that is theater

The non-vacuity paragraph treats a human revert log as the thing that “makes the fixtures count as pinning the invariant.” On this module that is backwards. The durable proofs are: (a) fixtures the **parent** detector false-PASSes (true today for 1–3), (b) message/kind assertions the wrong fix cannot satisfy, (c) GREEN controls that the wrong fix would break (live workflow; quoted `$VAR`; `&& echo`; unquoted single-field SHA). A paste of “I reverted it and it went green” is not reconstructible and, for AC2, cannot tell allow-list growth from exit-code modeling.

---

## MUST CHANGE BEFORE IMPLEMENTATION

1. **Reconcile AC1 with AC2.** Do not claim guaranteed-execution subsumes `guard || echo`. Require both: (i) do not **credit** a guard on `||` RHS / `if` then-else-elif bodies (gap 1); (ii) if a **credited** guard is the left of `||`, reject as `short-circuit` for **any** RHS that is not proven to propagate failure — default-reject, not a larger `isTruthyNoop` set (gap 2). State explicitly that `guard && exit 0` stays rejected so `it("rejects && exit 0 …")` is untouched.

2. **Pin fixtures and expected kinds, not `toThrow()`.**
   - Gap 1: `true || <guard>` **and** `if false; then <guard>; fi`, both `ok: false`; prefer `missing-guard` (never ran). Optional extra: `: || <guard>` so the left is not the token `true`.
   - Gap 2: at least two literal RHS commands **outside** the current noop set, e.g. `echo "ignored"` **and** `printf ignored`, both `short-circuit`. One RHS is allow-list bait.
   - Gap 3: the issue assignment **unquoted** must throw `/--advisory/`; the **same** assignment **quoted** must remain `ok: true`; unquoted `$VAR` with no IFS character must remain `ok: true`. Split in `resolveArgv`, not `resolveParts`. Stamp `quoted` on subst parts before claiming the command-substitution half, or drop that half from this ticket (current AST cannot see it; a `$(printf … --advisory)` fixture is already red and old-regex-red).

3. **GREEN that AC1 must not break:** sequential statements after `if` remain credited. The live `schema-migration-guard.yml` immutability step must stay `ok: true` (`"always invokes the guard …"`). Conservative rule: if-bodies not guaranteed; **siblings after** `if` are.

4. **Use the real #1540 harness:** add YAML under `tests/fixtures/workflow-contract-1522/`, dedicated `it("rejects …")` message tests mirroring `mi1-or-true.yml`, and append names to the existing mutation-proof `cases` array. Do **not** treat a manual “revert my fix” log as the proof; it is not replayable and is not separable for gaps 1–2.

5. **Do not `Closes #1568` while gaps 4 and 5 remain in the issue comments and the docstring.** Either put 4 and 5 in this lane (they are also current false-PASSes; #5 is a regression vs the phrase-regex) or keep them in “Known gaps,” point at a still-open issue, and do not close #1568. The line “the docstring already names these three gaps accurately” is false.

Until those five are in the spec, an implementer can land a patch that greens every written checkbox and still ship an allow-list `echo`, a `||`-only rule that never models `if`, a `resolveParts` splitter that breaks assignments, or a close of #1568 with two documented false-PASSes still live.

</details>

## Lens: predict
## MUST CHANGE BEFORE IMPLEMENTATION

1. **Replace the gap-1/gap-2 “subsume / guaranteed-to-execute / unconditionally successful” story with an explicit decision table:** credit only if every exit-0 path runs the guard; reject `true \|\| guard` and `if false; then guard; fi` as missing/not-credited; reject **any** `guard \|\| <rhs>` as short-circuit (no `isTruthyNoop` growth); never credit a guard used only as `if`/`elif` condition (`if guard; then :; fi` is a failure-launder). Keep `guard && exit 0` rejected so `mi1-and-exit-0` and `/\|\| true/` message tests stay green.

2. **Reconcile scope with issue comments:** either implement gaps 4 (`set +e` + trailing `exit 0`) and 5 (prefix-assignment env timing) with fixtures, or drop `Closes #1568` and **forbid** deleting docstring items 4–5. Require `gh issue view 1568 --comments`.

3. **Move field-splitting to use-time `resolveArgv`:** add `quoted` on subst parts; do not split assignment RHS or quoted expansions; add a GREEN quoted control (`--base "$BASE_SHA"` with a space-containing value PASSes); unquoted opaque expansions on guard argv fail closed.

4. **Pin walk vs findings vs `nodeContainsGuard`:** one shared traversal (or a lockstep update in the same patch); still scan non-guaranteed nodes for evasion findings; still thread `env` through the live script’s `if`s.

5. **Pin the #1540 fixture ritual:** new YAMLs under `tests/fixtures/workflow-contract-1522/`, dedicated `it("rejects …")`, append to the mutation-proof `cases` array, literal `node scripts/migration-immutability-guard.mjs --base` so the old regex false-PASSes. Do not require independently revertible patches for gaps 1 and 2.

If those five are not written into the spec, the first independent review of the diff will send it back for a second parser rewrite — the expensive round this pass is meant to avoid.

<details><summary>full</summary>

I'll review this spec against the current detector, issue #1568, and the existing test pattern so we can catch design errors before anyone implements.The detector, issue, and existing tests are the source of truth for this review — I'll read those next so the findings are grounded in actual code, not the spec's claims.The detector lives in the lane worktree, not this checkout. I'll read that module, its tests, and the #1540 fixture pattern next.The live workflow, detector, issue comments, and existing tests disagree with this spec in several places that a reviewer will treat as blocks. Checking one more interaction around `if` conditions and how the mutation-proof `cases` array is supposed to work.A reviewer who just finished seven rounds on PR #1567 will treat this as another parser-soundness change on a migration gate. They will block first on remaining false-PASSes and on `Closes #1568` closing an issue that is no longer the three-gap issue this spec describes.

---

## 1. Gap 1 does not subsume gap 2 — `guard || echo` still PASSes under the spec’s own fix

**Will block:** yes (incorrect behaviour: the named false-PASS remains)

**Change the spec now:** yes

Objected text:

> **Fix shape:** track, for each AST node, whether it is on a path GUARANTEED to execute (not merely reachable) given everything before it. Only accept a guard invocation found on a guaranteed-execution path.

and

> **Fix shape:** this is the same underlying bug as #1 — the real question is "does the overall script's exit code depend on the guard's exit code," […] A sound fix to #1 (proper `||`/`&&` exit-code-dependency modeling) should subsume this

Those are two different predicates. On

```sh
node scripts/migration-immutability-guard.mjs --base "$BASE_SHA" || echo "ignored"
```

the guard **is** on a guaranteed-execution path (left of `||` always runs). `walk()` will still credit it. The bug is that a failing guard’s status is replaced by `echo`’s. Implementing only “guaranteed to execute” leaves gap 2 as a false PASS — the exact class this issue exists to close.

“Unconditionally successful” is also the wrong decision procedure. A static analyzer cannot prove `echo` / `printf` / `:` / `cd .` always succeed, and the spec forbids growing `isTruthyNoop()`’s allow-list. The fail-closed rule that actually closes gap 2 does not need that classification:

- **Credit** a guard only if every path that can exit 0 executes it.
- **Reject** any `||` whose left-hand side is a credited guard (RHS can turn a failure into 0), except a RHS that is proven always-nonzero (`false`, `exit 1`) if you want that exception at all.
- Do **not** credit the RHS of `||` (`true || guard`).

Pin that table. Delete “subsume.” Gap 1 is “green without the guard running”; gap 2 is “green with the guard having failed.”

---

## 2. Spec is three gaps; issue of record is five; PR is told to `Closes #1568`

**Will block:** yes (false gate signal)

**Change the spec now:** yes

Objected text:

> Issue #1568 in full: `gh issue view 1568` (three documented false-PASS classes …

> The PR body will carry `- Active-work claim: fix-1568-immutability-detector-gaps` and `Closes #1568`.

`gh issue view` without `--comments` hides the two later comments. Those comments **supersede** the three-item list:

- **Gap 4:** `set +e` + trailing unconditional `exit 0`
- **Gap 5:** `classifyNodeCommand()` applies prefix assignments before resolving that command’s own argv, and persists them

The module docstring already lists all five. The issue’s latest acceptance list is seven checkboxes. Shipping 1–3 and `Closes #1568` closes the tracking issue while two documented false-PASSes remain, and “trim Known gaps to match what’s still open” will delete 4–5 from the docstring — the same overclaim #1567 was forced to walk back.

Either:

- put gaps 4 and 5 in scope with fixtures, **or**
- keep this PR to 1–3, **do not** `Closes #1568`, and require the docstring to **keep** items 4–5 (and the `&&` over-strict note).

Do not leave that as implementer judgment.

---

## 3. Spec never states the POSIX `if` failure-launder, only `if false; then guard`

**Will block:** yes (incorrect behaviour: remaining false PASS of the same class as gap 1)

**Change the spec now:** yes

Objected text:

> Same problem for `if false; then <guard>; fi`.

That is the never-runs case. The sibling case is already in this parser (`walk()` visits `node.cond` and will credit a well-formed guard there):

```sh
if node scripts/migration-immutability-guard.mjs --base "$BASE_SHA"; then
  :
fi
```

POSIX: if the condition is false and there is no `else`, the `if` compound’s status is 0. A failing guard becomes a green step. That is the same shape as the `!` / `if`-condition findings that burned rounds 3–5 of #1567, and it is **not** “guard not guaranteed to execute” — the guard **does** run.

Fail-closed pin:

- Never **credit** a guard that appears only as `if`/`elif` condition.
- Never **credit** a guard that appears only in `then` unless every branch (including implicit empty `else`) has a credited invocation.
- Still **scan** condition and bodies for `--advisory` / skip / `eval` / extra-argv.

Do not tell the implementer to constant-fold `false`. The live workflow (`schema-migration-guard.yml` lines 267–296) already has several `if`s **before** a top-level guard; those must keep being walked for env threading (`BASE_SHA=…` inside `if`), or the live GREEN test breaks or silently changes `--base` resolution.

---

## 4. True exit-code modeling of `&&` collides with an existing named test and the Absolute rule

**Will block:** yes (rework, or a gate weaken)

**Change the spec now:** yes

Objected text:

> A sound fix to #1 (proper `||`/`&&` exit-code-dependency modeling) should subsume this

The issue comment already records that `guard && exit 0` is **over-strict, not unsafe**: `&&` does not run the right-hand side when the guard fails, so a failure is not laundered. The existing test is:

```771:776:tests/unit/migration-immutability-guard.test.ts
    it("rejects && exit 0 short-circuit around the guard (#1540)", () => {
      const doc = loadFixture("mi1-and-exit-0.yml");
      expect(() => assertImmutabilityWiring(doc)).toThrow(/&& exit 0/);
```

If the implementer follows “exit-code-dependency” honestly, this test goes red. If they delete/rename it, they violate the spec’s own Absolute rule. The issue filed this as a **dedicated later change**, not a side effect.

Pin: **do not change** the `&& exit 0` rejection or `mi1-and-exit-0.yml`. Model `||` as “failure can be replaced”; leave the over-strict `&&` rule in place.

Also pin the existing message contracts. `rejects || true` asserts `/short-circuited with \|\| true/`. A generic new `||` message that drops `true` fails a pre-existing `it`.

---

## 5. Field-splitting is specified in the wrong function, on flags that do not exist for subst, with no GREEN control

**Will block:** yes (incorrect behaviour and/or a fixture that cannot tell quoted from unquoted)

**Change the spec now:** yes

Objected text:

> `readWord()` already tracks `quoted` per literal part. `resolveParts()` needs to apply IFS-style splitting to the resolved value of any part chain where the parameter/command-substitution expansion itself was unquoted, expanding it into multiple argv words before `inspectGuardArgv` sees them

Three facts in the current module:

1. **`quoted` is only on literals and params.** Unquoted `$(…)` and double-quoted `"$(…)"` both push `{ kind: "subst", inner }` with **no** `quoted` flag. The implementer cannot “use the existing flag” for command substitution; they have to add it.
2. **`resolveParts()` is also used by `applyAssignment()`.** `BASE_SHA='deadbeef --advisory'` must remain **one** binding. Splitting at resolve-time splits assignment values and quoted expansions. POSIX field-splitting happens at **use** of an unquoted expansion, i.e. in `resolveArgv()`, not in `resolveParts()`.
3. Specified fixtures are only FAIL cases. The live GREEN uses `"$BASE_SHA"` but the value is an opaque git sha (no space). An implementation that splits **all** expansions, including `"$VAR"`, still rejects the unquoted FAIL fixture and still accepts the live workflow. That is a vacuous “fix.”

Required extras:

- Split only unquoted param/subst **use**, default IFS (`space`/`tab`/`newline`); `IFS=` assignment in the script → `UNANALYZABLE`.
- GREEN control: `BASE_SHA='deadbeef --advisory'; node … --base "$BASE_SHA"` must still **PASS** (one `--base` value, not smuggled `--advisory`).
- FAIL remains the issue snippet with unquoted `$BASE_SHA`.
- Opaque unquoted expansion on guard argv: fail-closed `UNANALYZABLE` (could split), not “one opaque token.”

---

## 6. `walk()` / `nodeContainsGuard()` drift is the defect class that already cost three rounds

**Will block:** yes (correctness; this reviewer has already failed this module on it)

**Change the spec now:** yes

Objected text:

> `walk()` (or its replacement) only credits a guard invocation found on a guaranteed-to-execute path

and the silence about `nodeContainsGuard()`.

`nodeContainsGuard()`’s docstring is explicit: it must mirror `walk()`’s traversal **and** sequential env threading; a partial mirror missed `if.cond`, `elif.cond`, and same-block assignments (rounds 4–6). Changing `walk()`’s credit rule without extracting one shared traversal, or without updating `nodeContainsGuard()` in the same patch, is the recurrence.

Also pin the split of concerns:

- **Findings** (advisory / skip / eval / extra-argv / `!`): still visit every node that might run (`if` with unknown condition ⇒ inspect then **and** else).
- **Credit** (`guard = {…}`): only guaranteed-execution paths.

Stopping the walk on non-guaranteed nodes will miss `if unknown; then git diff --quiet; fi` after a real guard, and will skip assignments the live script puts inside `if`.

---

## 7. Non-vacuity as “revert one gap” contradicts “one subsuming fix,” and is not the #1540 pin

**Will block:** yes if fixtures are not on the durable sensor (false gate signal)

**Change the spec now:** yes

Objected text:

> For each of the three fixtures: run it against your fixed detector […] then temporarily revert just your fix for that one gap

and

> matching the #1540 pattern (old + new detector, RED/GREEN)

If 1 and 2 are one control-flow change, you cannot revert “just gap 1.” A one-shot revert in the implementer report also vanishes after the coordinator commits. The durable pin is already in the tree:

```859:887:tests/unit/migration-immutability-guard.test.ts
    it("old phrase-regex lets structural evasions through (mutation proof #1540)", () => {
      const cases = [
        "mi1-quoted-advisory.yml",
        …
        "mi1-negated-if-cond-guard.yml",
      ];
      …
      expect(letThrough).toEqual(cases);
```

Each new YAML must: (1) use the literal phrase `node scripts/migration-immutability-guard.mjs --base` so `legacyPhraseRegexWouldReject` is false (fixtures that go through `$GUARD` are **rejected** by the old regex and **cannot** be appended — `expect(letThrough).toEqual(cases)` will fail); (2) be appended to `cases`; (3) have a dedicated `it("rejects …")` like `mi1-or-true.yml`. Non-vacuity in the report is extra, not a substitute.

---

## 8. Smaller but still-likely nits (probably comments, become blocks if mishandled)

| Item | Why a reviewer pokes it | Spec change now? |
|---|---|---|
| `set -euo pipefail` already in the live step; gap 4 is `set +e` | Easy to “fix” `set` globally and false-FAIL production YAML | Yes: live script must keep `ok: true` |
| Default GHA `bash -e` vs sequential `guard; true` | Without modeling `-e`, sequential trailing `true` looks like gap 4; with GHA `-e` it is not | Yes if gap 4 stays out of scope: say so |
| Gap 5 example `GUARD=/dev/null` then prefix-assign | Out of spec, in docstring; deleting it is an overclaim | Covered by item 2 |
| Full `npm test` / `npm run build` | #1567 already recorded 5 pre-existing `reanchor-banner` failures on `main` | Soft: “zero **new** vs `origin/main`” is already there; don’t “fix” those tests |

---

## MUST CHANGE BEFORE IMPLEMENTATION

1. **Replace the gap-1/gap-2 “subsume / guaranteed-to-execute / unconditionally successful” story with an explicit decision table:** credit only if every exit-0 path runs the guard; reject `true \|\| guard` and `if false; then guard; fi` as missing/not-credited; reject **any** `guard \|\| <rhs>` as short-circuit (no `isTruthyNoop` growth); never credit a guard used only as `if`/`elif` condition (`if guard; then :; fi` is a failure-launder). Keep `guard && exit 0` rejected so `mi1-and-exit-0` and `/\|\| true/` message tests stay green.

2. **Reconcile scope with issue comments:** either implement gaps 4 (`set +e` + trailing `exit 0`) and 5 (prefix-assignment env timing) with fixtures, or drop `Closes #1568` and **forbid** deleting docstring items 4–5. Require `gh issue view 1568 --comments`.

3. **Move field-splitting to use-time `resolveArgv`:** add `quoted` on subst parts; do not split assignment RHS or quoted expansions; add a GREEN quoted control (`--base "$BASE_SHA"` with a space-containing value PASSes); unquoted opaque expansions on guard argv fail closed.

4. **Pin walk vs findings vs `nodeContainsGuard`:** one shared traversal (or a lockstep update in the same patch); still scan non-guaranteed nodes for evasion findings; still thread `env` through the live script’s `if`s.

5. **Pin the #1540 fixture ritual:** new YAMLs under `tests/fixtures/workflow-contract-1522/`, dedicated `it("rejects …")`, append to the mutation-proof `cases` array, literal `node scripts/migration-immutability-guard.mjs --base` so the old regex false-PASSes. Do not require independently revertible patches for gaps 1 and 2.

If those five are not written into the spec, the first independent review of the diff will send it back for a second parser rewrite — the expensive round this pass is meant to avoid.

</details>

