# Review on a phone: Vest's schema relationships stack, 30 November 2026

A real review of a real change, done through the native Review flow on an iPhone simulator,
to answer two questions: does Vest's typed-schema and field-relationship stack match its spec,
and can that review be done confidently from a phone with Agent House? Runtime facts (probes,
`tsc`, focused tests) came from the terminal; every place the app couldn't answer is said below.
Nothing was posted to GitHub, approved, merged or sent to a live session during the run.

**Setup.** App 1.1.3 (1) built from agent-house `5f6a28ae`, on an iPhone 18 Pro simulator, iOS 27.0.
A disposable host from the same commit (its own state, tmux, config and port; the real `gh`
login for reads), reached through a reverse tunnel. A read-only Claude session (plan mode) in a
fresh Vest checkout found the stack and posted the PR link the review started from.

## The change and the spec

- **Stack** (open, into `latest`), heads verified with `gh` on 30 November:
  H0 vest#1351 `f35a9ccd` → O14 vest#1357 `ac850536` → O13 vest#1356 `9a3334e2` →
  O15 vest#1363 `0fb318d1` → H1 vest#1374 `e72ea649` → F1 vest#1353 `b7cee769` →
  F2 vest#1354 `771937b9` → F3 vest#1355 `dcb4accc` → F5 vest#1358 `f3cb2e63` →
  F6 vest#1359 `69ad9def` → O10 vest#1360 `6bf9dc81`.
- **Lineage.** vest#1324 closed for vest#1326 (same tree); vest#1326 closed on 3 October for this
  staged stack. vest#1289/vest#1290 (`codex/dependsOn`) are an older, unrelated line.
- **Spec used.** The stack's own guide, API reference, upgrade guide and AI guide at `69ad9def`
  (29 November), the bodies of vest#1351 (the plan, the +512 B core cap), vest#1353, vest#1354,
  vest#1355 and vest#1360, and the explicit decisions on vest#1364 and vest#1366. The vest#1326
  spec and ADR, the hardening and consolidation plans and the deleted acceptance docs are
  superseded. Where sources disagree the later explicit decision wins: opt-in entry over inline,
  `$('password')` over `$.password`, "skip wins", whole top-level fields over narrowed execution,
  partial parsed output over `DeepDraft` types.
- O14 moved from `ebbf3dd0` to `ac850536` on the day (a fix from an earlier Review dispatch);
  O13 and the layers above it aren't rebased on it yet.

## Vest: needs changes

### Acceptance checklist
| # | Spec item | Result |
|---|---|---|
| 1 | A typo'd local reference fails to compile (`$('pasword')`) | ✅ rejected by `tsc` |
| 2 | The types reject references the runtime rejects | ❌ finding 7 |
| 3 | Only `$.root()` and dynamic names skip the compile-time check | ❌ finding 8 |
| 4 | Dependents are one hop (`a→b→c`: `changed('a')` runs `a`, `b`) | ✅ ran `a,b` |
| 5 | Cycles terminate (`checkIn↔checkOut`) | ✅ each ran once |
| 6 | Container members and root fan-out | ✅ `rows.1.country` → `rows.1.state`; `currency` → every `price` |
| 7 | A static path is planned with its data absent | ✅ `company.country` → `vat` |
| 8 | A later `changed()` replaces the selection; unrelated results are kept | ✅ |
| 9 | Skip wins | ❌ finding 1 |
| 10 | `create()` reports graph errors before any run | ❌ also throws for valid forward `lazy()` (finding 2) |
| 11 | `get()` keeps complete types | ❌ its value is partial (finding 3) |
| 12 | Core grows at most +512 B over H1 | ✅ +489/+493 B; every layer matches its PR's numbers |
| 13 | A suite without the entry behaves as before | ✅ |
| 14 | The stack's relationship tests | ✅ 148 of 148 at F3 |

### Findings
**Implementation defects**
1. **Blocking** — F3, `packages/vest/src/exports/relationships.ts:192`. With `focus({ skip })`, the
   fallback runs the whole schema with `{}`, so a skipped field's fresh failure and its retained
   one are emitted under the same key: Vest throws `Encountered the same key "[["b"],0]" twice`
   from a timer (uncaught). Expected: only the retained failure.
   `create(() => {}, enforce.partial({ a: enforce.isString(), b: enforce.isString() }))`,
   `run({ a: 'x', b: 1 })`, then `changed('a').focus({ skip: 'b' }).run(same)`.
2. **Should** — F3, `exports/relationships.ts:80`. Importing `vest/relationships` makes every
   `create()` in the app run its `lazy()` factories: a forward reference throws
   `"child" lazy() factory failed: Cannot access 'later' before initialization`; without the entry
   it works.
3. **Should** — F3, `packages/vest/src/suite/SuiteTypes.ts:51`. After a changed run, `get().value`
   is `{"active":true}` (no `age`) while typed as the complete output, against vest#1355's claim.
4. **Should** — O15, `packages/vest/src/suite/useCreateSuiteRunner.ts:284`. The complete-parse
   attempt re-throws, so `only('a')` throws when an unfocused field's custom rule throws on its
   value (`RangeError`); it didn't on O13 or the base. A regression in a patch release.
5. **Should** — F2, `packages/n4s/src/relationshipPlanner.ts:390`. The cycle guard is keyed by the
   data value alone, so a `lazy()` that resolves to another `lazy()` drops its descendants once
   data is present (`resolveAffected(schema, 'profile', { profile: { name: 'x' } })` →
   `[["profile"]]`). Found by a delegated reviewer; not reproduced in this run.
6. Nit, fixed in `ac850536` — O14: a field named `''` lost its issue path.

**Type and contract gaps**

7. **Should** — F1, `packages/n4s/src/__tests__/relationships.types.test.ts:72`. `$('rows', '0', 'a')`
   into `isArrayOf` compiles (and this test asserts it's valid) but always fails at runtime.
   Confirmed with a strict `tsc` consumer test: its `@ts-expect-error` went unused.
8. **Should** — F6, guide line 76 and its siblings. An unknown reference inside `optional()`
   compiles; the docs say only `$.root()` and dynamic names skip the check. Fix the wording
   (`dependsOn()` must be outermost) or the types.
9. **Should** — F1 spends about 75 B of core (the `chained` flag, the `describe()` method) on
   things nothing reads until F3, leaving 19 B under the cap.
10. **Should** — O15's `focus.md:102` and PR body say validity is unchanged; a schema-only
    focused run now becomes `valid: true`.

**Release and process**

11. **Should** — F5 imports `vest/relationships` in the TanStack demo, and the website's Sandpack
    pins `vest: latest`: the playground breaks until vest 6.4.0 publishes. Gate the docs deploy
    on the plan's step 12.
12. **Should** — restack O13 and above onto `ac850536`; CI has to run again.

**Open spec questions:** vest#1332 (transitive semantics; the stack keeps one hop) and vest#1367
(unvalidated unfocused fields and `valid`).

**Verdict: needs changes.** Findings 1, 2 and 4 should be fixed before F3 and O15 merge. H0 is
ready as is.

## Agent House: mostly yes, with three things to fix

The phone took the review from the transcript's PR link to a line-anchored, evidence-backed
finding and a reviewer cross-check without leaving the app. Every runtime fact needed the terminal.

### The flow (UTC)
1. **20:13:51** — tapped `vest#1351` in the session's transcript: "Creating Review" within a
   second, H0 at `f35a9cc` with all eleven layers by 15 s.
   ![The PR link in the transcript](01-transcript-pr-link.jpg) ![Creating the review](02-creating-review-1s.jpg) ![H0](03-h0-entry-15s.jpg)
2. **20:15** — the stack: why it exists (H0's plan) and every layer bottom to top with role,
   title and checks. ![The stack page](04-stack-page.jpg)
3. **20:16–20:22** — F3: its description, place in the stack (8 of 11), a model briefing marked
   "a summary, not evidence", then Changes, Files, line 192 and the Ask / Queue / Send bar.
   ![F3's context](05-f3-layer-context.jpg) ![Line 192](07-f3-diff-line192.jpg)
4. **20:24:53** — the built-in reviewer (Claude) on line 192 answered in under two minutes. Its
   "yes, both are emitted" and its citations were right; it guessed the effect "probably benign",
   which the probe disproved. ![The reviewer's answer](08-reviewer-answer.jpg)
5. **About 20:37** — queued the finding on line 192 and made it Blocking from its row.
6. **20:38–20:45** — reopened from the session's link: it lands on H0, not F3; the F3 segment in
   the stack strip, then the findings chip, lead back. ![The finding](09-finding-in-list.jpg)
7. **20:51:43 → 20:53:08** — cut the tunnel, restored it, relaunched and reopened: the finding
   (Blocking, line 192), the queued send, the reviewer thread and head `dcb4acc` were intact.
   ![Disconnect and reconnect](11-disconnect-reconnect.jpg) ![Reopened](12-reopened-after-reconnect.jpg)
8. **20:56–20:58** — opened the merge confirmation and the send sheet and dismissed both: no
   dispatch was recorded and vest#1351 stayed open with no reviews.
   ![Merge confirmation](13-merge-confirmation.jpg)

Not tested: moving between two revisions of a layer. The fresh host only ever read one revision
of each layer, and the real PRs were left alone.

### What got in the way
| | What happens | Effect |
|---|---|---|
| A | The send sheet has **Also Post on GitHub on by default** on a fresh install: one tap of Send would post a review to the real vest#1355. It also calls a read-only session that didn't author the PR the place "fixes go". ![The send sheet](14-send-sheet-post-on-github-default-on.jpg) | Nearly unsafe |
| B | The phone diff never marks a line that has a finding; the list sits below all 38 files; the "1 open" chip that jumps there is laid out off-screen (a 519 pt row in a 346 pt card) and its visible sliver doesn't respond; the row's file and line are under the floating Mark Reviewed bar. ![The clipped chip](10-clipped-findings-chip.jpg) | Slowed: three tries to get back to the finding |
| C | A bare `#N` in a session's words becomes a PR chip for the session's own repository without checking: `#1324` in an agent-house session (meant vest#1324) fails with "not a pull request in ealush/agent-house", and the sheet's Open on GitHub goes to the same wrong address. ![The failed chip](15-user-bare-1324-chip-error.jpg) | Blocked that path |
| D | A link reopens the linked PR, not where you were; there's no way to share a link to a review or a layer | Slowed |
| E | The reviewer's long answer opens at its end in a half-height sheet | Slowed |
| F | Offline in place, nothing says so (stale content 40 s after the cut); after reconnecting, the "Can't reach your host" error stays until a relaunch | Slowed |
| G | Two `relationships.ts` and two `package.json` in the Files menu with no folder ![Files](06-files-menu-duplicate-names.jpg); "No CI" while checks were still loading; the stack named after H0's title; a green Approve & Merge as the main action on an unreviewed layer; Architecture's "No test named for vitest.config.ts"; Send ahead of Queue on a picked line | Friction |

### The three fixes that matter most here
1. Make sending safe: Also Post on GitHub off until you turn it on (remembered per host), and the
   recipient named for what it is. (A)
2. Findings in the phone diff: a mark and the finding on its line, a findings chip that fits, the
   location visible in the row. (B)
3. Links that land: `#N` chips only for real pull requests, shareable links to a review and a
   layer, and reviews in `#` completion; reopening returns to the layer you were on. (C, D)

Recordings of the run (transcript link → finding, the disconnect, the merge confirmation) were
kept outside the repository.
