# ImpactLens working agreement

- Help the project owner learn while building. Before a meaningful change, explain its purpose and why it is the next step. Afterward, explain what changed, how it works, verification, tradeoffs, and the next logical step.
- Make scoped changes backed by evidence. Inspect existing behavior and tests first; do not optimize or expand the product based on guesses.
- Keep code comments rare, short, and necessary. Keep the public README plain and concise.
- Treat impact paths as possible effects of a code change, not proof of a runtime failure.
- Record each meaningful decision in the Decision log below: the choice, reason, alternative, limitation, and evidence. Keep anything private (interview notes, personal plans) outside the repository; this file is public.
- Run relevant Python and frontend tests after changes. For performance work, compare pinned cases in `benchmarks/README.md` and verify report contents as well as time.
- Tell the project owner when a coherent commit is appropriate. Do not assume that project organization or a new chat transfers permission to publish changes.

## Goal

A reviewer understands what a Python pull request can break, and which tests to run, by looking at one map they can trust.

Milestones, each with its check:

1. Clean base: dead code removed, one scope module, `analyzer.py` split, line endings normalized. Check: tests pass and the snapshot comparison is identical.
2. Safety net and ranking: an import-graph ring so the map is never empty, with traced call paths ranked first. Check: on a newly frozen held-out set, a failing test file appears in the top five suggestions for most mutations.
3. A map from a pull request link: paste a GitHub PR URL and see the change, traced paths with code evidence, and the import-only ring. Check: someone new to the project explains a real PR's impact from the map alone.
4. Live: a deployed web app and the PR action posting a small diagram and a link. Check: three to five people use it on their own pull requests.

## Change workflow

0. Name the number or user check the change should move (a milestone check, the held-out benchmark, or the PR casebook). Review findings that do not affect it are recorded under Next steps instead of blocking the change.

1. Reproduce the gap with a small failing test before changing analyzer behavior. Add a guard test for the nearest case that must stay unresolved.
2. Make the smallest change that passes it.
3. Run `python -m pytest -q`, and `npm test` in `frontend/` when the frontend or report shape changes.
4. For analyzer changes, run every case in `benchmarks/pr_cases.json` before and after the change and compare changed symbols, paths, related tests, and call sites. Local checkouts need pull-request refs: `git fetch origin '+refs/pull/*/head:refs/remotes/pr/*'`.
5. For refactors, save `python -m benchmarks.snapshot` output before and after on pinned repositories and cases. It must be identical, or the commit message explains each difference.
6. Work on a branch per milestone and open a pull request, so CI and the ImpactLens summary run on it.
7. Add a Decision log entry, then tell the project owner the change is ready to commit.

## Known environment notes

- Source is parsed with the running interpreter's grammar. Python 3.14 accepts `except A, B:` and older versions do not, so `template-compose-2392` reports a parse error (and fails its required check) below 3.14. Compare benchmark results on the same Python version.
- `tests/test_git_process.py` checks that stopped processes no longer exist. Where PID 1 does not reap orphans (some sandboxes), they remain as zombies and two tests fail. The Docker image uses `tini`, so CI is unaffected.

## Decision log

### 2026-11-23: Resolve calls through `from package import module`

- Choice: in `_resolve_files`, a two-part call such as `services.create_user()` whose first part came from `from pkg import services` (including relative and aliased forms) now looks for `create_user` in module `pkg.services`.
- Reason: a common import style produced no connection at all. A minimal repro reported zero affected symbols and tests.
- Alternative: general dotted-call resolution (`a.b.c.func()`) in the same change. Deferred to keep this change small and easy to verify.
- Limitation: matches only when that module exists in the analyzed snapshot. Imported classes (`Service.create()`) stay unresolved; a guard test covers this.
- Evidence: new tests in `tests/test_repository.py`. The nine real-PR cases are unchanged (before = after) because the template repository keeps code under `backend/app` while importing `app.*`, so module names do not match. Analyzing `backend/` directly as the root, resolved calls rose from 124 to 169 of 793, including 44 `crud.*` calls.

### 2026-11-24: Do not guess a submodule when Python would not load it (review follow-up)

- Choice: before treating `from pkg import X` as submodule `pkg.X`, check the package. If `pkg/__init__.py` binds `X` itself (class, function, assignment, or another import), Python uses that binding, so the call stays unresolved. It still resolves when the initializer re-exports the same submodule (`from . import X`). A plain module `pkg.py` has no submodules, so it never matches. Separately, relative imports inside `__init__.py` now resolve from the package itself, not its parent.
- Reason: an independent review found two wrong links: a package class shadowed by a same-named `pkg/X.py` file, and `from . import services` in `pkg/__init__.py` resolving to a top-level `services.py`. A wrong link sends a reviewer to unrelated code, which is worse than no link. The initializer bug predates the submodule change and also affected `from .services import name`.
- Alternative: mark these calls `ambiguous`. Not chosen, because Python's precedence is defined here; the unresolved case is a call to an attribute of a package binding that the analyzer does not follow.
- Limitation: package bindings are read from source only. A later `import pkg.X` elsewhere replaces the attribute at runtime and is not modeled. If `pkg/__init__.py` fails to parse, the package is treated like a namespace package, and the report already lists the parse error.
- Evidence: three regression tests in `tests/test_repository.py` (export precedence, re-export still resolves, initializer stays inside its package). The nine real-PR cases still match previous results, and analyzing template `backend/` as root still resolves 169 of 793 calls.

### 2026-11-24: Follow a package re-export only when its module-level binding is clear (second review)

- Choice: record every module-level binding in each file (definitions, assignments, deletions, and imports, including inside `if`/`try`, but not inside functions or classes). `from pkg import X` follows submodule `pkg.X` only when `pkg/__init__.py` does not bind `X`, or when every binding of `X` there is an import of that same submodule.
- Reason: the first fix read imports from anywhere in the initializer and ignored later assignments. A second review reproduced wrong links for `from . import services` followed by `services = ...`, and for a re-export that appears only inside a function.
- Alternative: replay statements in order to find the final binding. Not chosen; control flow such as `try`/`if` makes the final value uncertain, and refusing mixed bindings is simpler and errs toward no link.
- Limitation: any non-import binding of the name (for example, a fallback `services = None` in `except ImportError`) leaves the call unresolved even when the import usually succeeds.
- Evidence: two regression tests in `tests/test_repository.py`. The nine real-PR cases still match previous results, and analyzing template `backend/` as root still resolves 169 of 793 calls.

### 2026-11-24: Treat wildcard package exports as uncertain (third review)

- Choice: if `pkg/__init__.py` has a module-level `from ... import *`, `from pkg import X` never infers submodule `pkg.X`.
- Reason: a third review reproduced a wrong link when `from .exports import *` supplied a value named `services`; Python uses that value, not `pkg/services.py`.
- Alternative: read the wildcard source (and its `__all__`) to see whether it binds `X`. Deferred; it needs recursive, cross-file export tracking, and the simple guard prevents the wrong link now.
- Limitation: packages that re-export with `from .models import *` lose every submodule link through that package, even for names the wildcard does not supply. Neither benchmark repository uses wildcard imports in an initializer, so this cost is not yet measured.
- Evidence: one regression test in `tests/test_repository.py`. The nine real-PR cases still match previous results, and analyzing template `backend/` as root still resolves 169 of 793 calls.

### 2026-11-26 — Explicit Python import roots in the CLI

- Choice. Accept one optional repository-relative `--import-root` for Python module names. Keep every analyzed file and its original repository-relative identity. Record the selected root in CLI reports.
- Reason. With the repository root as the default, `backend/app/crud.py` becomes `backend.app.crud` and calls via `app.crud` can be missed.
- Alternative. Detect a root automatically. Defer until concrete layouts make the expected selection clear.
- Limitation. A module or top-level package collision introduced by the chosen root stops the comparison with the conflicting paths. The web form continues to use the repository root.
- Evidence. A real Git regression reaches an unchanged route and an unchanged test that lives outside the selected root. The landed Template #689 comparison went from zero to four paths with `--import-root backend`. All nine default reports match exactly. See [the real-PR casebook](benchmarks/PR_REVIEW.md#opt-in-import-root-check).

### 2026-11-27 — Use explicit parameter types to resolve method calls

- Choice. Use a simple class annotation on a module-level function parameter to resolve `parameter.method()`. Follow direct imports, aliases, and one explicit package re-export. Show the annotation beside the call in the evidence.
- Reason. Two measured FastAPI Users misses used annotated parameters. Bearer and cookie transports share method names, so matching on the method name alone can suggest the wrong test file.
- Alternative. Infer types of local instances or match any method with the same name. Local type inference needs its own evidence, and matching by name introduced unrelated files in the comparison.
- Limitation. Reassigned names, complex annotations, inherited methods, and HTTP dispatch remain outside this rule. The existing test-name heuristic can label a `test_`-named fixture as a test.
- Evidence. Replaying five pinned FastAPI Users mutations against recorded test outcomes increased observed covering file/mutation pairs found from 1 of 9 to 3 of 9 and observed failing pairs found from 1 of 6 to 3 of 6. All three suggestions matched both outcomes in this sample. Eight of nine pinned PR reports matched exactly. FastAPI Users #1552 added a verified method call from the `test_app` fixture in `tests/test_openapi.py`.

### 2026-11-29 — Do not report pytest fixtures as tests

- Choice. Exclude functions whose decorator resolves to pytest's or pytest_asyncio's `fixture` (`@pytest.fixture`, `@pt.fixture` after `import pytest as pt`, `@fixture` after `from pytest import fixture`, with or without arguments), including methods inside test classes. The name is resolved in the scope where the decorator runs: every module-level binding must import the fixture or its module, and any binding in an enclosing function (including parameters) or class body hides it.
- Reason. Test detection was name-based, so FastAPI Users #1552 reported the `test_app` fixture as a test.
- Alternative. Read pytest's collection. Not chosen; ImpactLens reads source and never imports project code.
- Limitation. Fixtures re-exported through another module or applied by a wrapper decorator are still treated as tests when named `test_*`.
- Review. A first version matched any decorator named `fixture`; an independent review showed it hid a real test decorated by another library's `fixture`. Matching now checks the import, with a regression test for that case. A second review found that imports anywhere in the file still counted, so a reassigned `fixture` or a `pytest` import inside another function hid real tests; detection now checks the binding visible at the decorator. A third review found that `from .pytest import fixture` was read as the pytest package; relative imports now never count as pytest.
- Evidence. A regression test covers four decorator forms and a fixture method. Of the nine pinned PR reports, only #1552 changed: one related test (the fixture) removed. All casebook checks pass.

- December 4 follow-up. Reuse the module-level binding scan for fixture detection. With no module context, the scan records a relative import as unresolved. The previous file-wide scan could let a relative import inside an unrelated function hide the name of a genuine pytest fixture. The new regression covers both direct and aliased imports. The project-local helper test still passes, and all nine pinned PR reports match before and after.

### 2026-11-29 — Held-out mutation benchmark

- Choice. Freeze 30 seeded mutations in three outside projects (httpx-oauth, pydantic-settings, SQLModel) and measure coverage and failure ground truth from their own suites. Score ImpactLens per (mutation, test file) pair. See `benchmarks/mutation/README.md`.
- Reason. Earlier gains were measured on the same FastAPI Users mutations that motivated the changes, so they could not show how ImpactLens does on new code.
- Alternative. Grow the FastAPI Users set. Not chosen; it already guided design, so it is development data.
- Rule. This set scores changes and never chooses them. If it starts guiding design, freeze a new set with a new seed and new projects before quoting results.
- Result. ImpactLens suggested no test file for any of the 30 mutations: 0 of 471 covering pairs and 0 of 142 failing pairs. It traced callers for 11 mutations, but no path reached a test. Inspection showed three causes: calls on instances, constructors not linked to `__init__`, and framework hooks.
- Limitation. Thirty coarse entry mutations in library code; three mutations broke pytest and are excluded from failure scores.

### 2026-11-29 — Read-only pull request summary action

- Choice. A composite action (`action.yml`) installs ImpactLens in its own environment and runs it from outside the checkout with `python -I`, passing the checkout only as data. It compares the pull request's merge base with its head and writes Markdown (`github_summary.py`) to the job summary, including base-version connections such as tests that called deleted code. Repeated warnings are grouped and collapsed.
- Reason. Reviewers work in pull requests. A job summary needs only `contents: read`, so it is safe for pull requests from forks.
- Alternative. A pull request comment. Deferred; it needs write permission and separate handling for forks.
- Limitation. Analysis problems are reported in the summary rather than failing the check, but setup failures (for example, a failed install) can still fail the job. The summary says empty sections do not mean a change is safe. When this repository runs the action with `uses: ./`, it installs the pull request's own version of ImpactLens, which is intended for testing the action itself. The action has been tested only by simulating its steps locally.
- Review. An independent review found that `python -m` inside the checkout loaded the pull request's own modules, and that the summary dropped base-version paths for deletions. Both are fixed; a simulation with planted `github_summary.py` and `analyzer.py` files ran none of them.

### 2026-12-13 — A file-level import graph as the baseline to beat

- Finding. Flagging every test file that imports the changed file, directly or transitively, found a failing test file for 23 of 23 held-out mutations and 118 of 142 failing files, against 0 for call tracing. It over-suggests: 35% of its suggestions cover the changed code, and in pydantic-settings it flags every test file.
- Choice. Milestone 2 combines both: the import graph as a safety net, with traced call paths ranked first and explained.
- Caveat. This compares a standard technique (import-based dependency inference, as in Pants) on the held-out set; nothing was tuned on it. Results for the combined version still need a newly frozen set.

### 2026-12-13 — Clean base (milestone 1)

- Choice. Remove unused code (`RouteVisitor`, `extract_routes`, `find_affected_functions`, `extract_functions`); add `.gitattributes` (`* text=auto`); replace four separate scope-binding implementations with `scopes.py`; split `analyzer.py` into `parsing.py`, `resolution.py`, `graph.py`, and `pytest_facts.py`, keeping `analyzer.py` as the entry point and re-exporting its names.
- Reason. Several review rounds fixed one copy of the scope rules at a time, and `analyzer.py` mixed four jobs in 745 lines. CRLF line endings had entered commits from Windows working trees.
- Rule difference. An attribute assignment (`x.a = 1`) no longer counts as rebinding `x`. On the snapshot this changes only a kept parameter annotation on seven calls in pydantic-settings tests, which still resolve to nothing.
- Evidence. Snapshot comparison of full analyzer output on six real repositories and nine pinned pull requests (with and without `--import-root` for the template) is identical apart from that difference. The mutation benchmark is unchanged.

### 2026-12-13 — Partial evidence instead of no report when tracing limits are reached

- Choice. Affected symbols, routes, and tests come from a breadth-first reachability search (`graph.reachable_callers`) whenever the path budget runs out. Path listing stops at the limit, keeps what it found, and the report adds `evidence_limit`. The CLI, the API, the PR summary, and the web app say that paths are partial and the rest is complete.
- Reason. On its first real pull request (#1, the clean-base refactor), the PR summary reported only "exceeded its connection paths limit (2000)". Listing every path grows with the number of routes through the call graph; reachability grows with its size. The same PR now reports 102 changed functions, 15 unchanged callers, and 13 related test files.
- Alternative. Raise the limit. Not chosen; path counts grow exponentially, so any fixed limit fails on a large enough change.
- Limitation. Under the limit, affected symbols still come from listed paths, so normal reports stay byte-identical; only reports that reach the limit change. Which paths are listed before the limit depends on traversal order, not importance.
- Evidence. Regression tests for the analyzer, API, CLI, PR summary, and web app. Snapshot comparison on six repositories and nine pinned pull requests is identical; the mutation benchmark is unchanged.

### 2026-12-13 — Ranked test suggestions with an import-graph safety net (milestone 2)

- Choice. Each report has `test_suggestions`, ranked in three groups: edited test files, tests reached through resolved calls (fewest steps first), and test files that load the changed file only through imports (fewest imports first). Import edges include packages loaded on the way, wildcard imports, and a `conftest.py` whose fixtures a test file requests by parameter name or that has an autouse fixture. The CLI, PR summary, and web app report view show the ranked list with the reason for each file.
- Reason. Call tracing alone found 1 of 40 failing test files on the second held-out set; calls on objects, constructors, and framework dispatch break the trail. An import is a weaker but much more reliable signal.
- Alternative. Link every test file under a `conftest.py` that imports the change. Not chosen: in projects whose root conftest imports the app, that flags the whole suite; pytest only gives a test a conftest fixture it requests or one that is autouse.
- Result (second held-out set, frozen in `e128da4` before this code ran on it). Failing test files found: 40 of 40 (before: 1 of 40). Mutations with a failing file in the first five suggestions: 23 of 25, or 16 of 18 without python-multipart, whose suite has only three test files (before: 1 of 25). Precision is low: 58 of 314 suggested files run the changed code, and in Starlette the list averages 22 of 31 files. See `benchmarks/mutation/set2/README.md`.
- First set, for reference (it guided earlier design, so this is weaker evidence): 142 of 142 failing files and 17 of 23 caught in the top five; SQLModel's tutorial tests tie at the same import distance, so none of its five land in the top five.
- Limitation. Ranking within the import group uses only import distance, so large groups tie. Existing report fields are unchanged (snapshot on six repositories and nine pinned pull requests).
- Review. An independent review found that a test file deleted by the change could still be suggested to run, through the base version; suggestions now list only files present in the version under review, and the deleted test stays in `historical_impact`. It also found that a `conftest.py` fixture requesting a fixture from a parent `conftest.py` was not linked; conftest files now depend on parent conftest files through their own fixtures' parameters. Regression tests cover both. Neither case occurs in the benchmark sets or pinned pull requests, whose results are unchanged.

### 2026-12-14 — Package the code as `impactlens`

- Choice. Move the 15 Python modules into an `impactlens` package with relative imports, add an `impactlens` console command, and keep `python cli.py` working from a source checkout through a small top-level launcher. The action runs `python -I -m impactlens.github_summary`; Docker and uvicorn use `impactlens.web` and `impactlens.api`. `web.py` finds the built frontend beside the package in a checkout, or through `IMPACTLENS_FRONTEND_DIST`, which the Docker image sets.
- Reason. Installing ImpactLens put generic top-level modules such as `cli`, `api`, `graph`, and `web` into an environment, where they can collide with other packages or a project's own files.
- Alternative. Sub-packages (for example `impactlens/analysis/`). Not chosen; a flat package gives a distinct import path with less churn.
- Limitation. The API logger is now named `impactlens.api` instead of `api`. A plain installed copy needs `IMPACTLENS_FRONTEND_DIST` to serve the web app.
- Evidence. Snapshot output on seven repositories and nine pinned pull requests is byte-identical. A fresh install lists only `impactlens` as a top-level name; the `impactlens` command, `python cli.py`, and `python -I -m impactlens.github_summary` produce the same report; the web app serves the built page and the API; an action simulation with a planted `impactlens/` package ran none of it.

## Next steps

1. Milestone 3: paste a GitHub PR link and see the map with two rings, traced paths with code evidence inside and import-only test files outside.
2. Improve ranking inside the import group, where ties are common (Starlette, SQLModel). Constructor calls (`Cls(...)` to `Cls.__init__`) and methods on simple local instances would move more tests into the traced group. Design on development data; score on a newly frozen set.
3. Detect functions that moved between files (same body, new path) so refactors do not show as deletions plus additions.
