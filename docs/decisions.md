# ImpactLens decision log

Each entry records a meaningful choice: what was chosen, why, the alternative, its limits, and the evidence. Newest entries are at the end.

## 2026-11-23: Resolve calls through `from package import module`

- Choice: in `_resolve_files`, a two-part call such as `services.create_user()` whose first part came from `from pkg import services` (including relative and aliased forms) now looks for `create_user` in module `pkg.services`.
- Reason: a common import style produced no connection at all. A minimal repro reported zero affected symbols and tests.
- Alternative: general dotted-call resolution (`a.b.c.func()`) in the same change. Deferred to keep this change small and easy to verify.
- Limitation: matches only when that module exists in the analyzed snapshot. Imported classes (`Service.create()`) stay unresolved; a guard test covers this.
- Evidence: new tests in `tests/test_repository.py`. The nine real-PR cases are unchanged (before = after) because the template repository keeps code under `backend/app` while importing `app.*`, so module names do not match. Analyzing `backend/` directly as the root, resolved calls rose from 124 to 169 of 793, including 44 `crud.*` calls.

## 2026-11-24: Do not guess a submodule when Python would not load it (review follow-up)

- Choice: before treating `from pkg import X` as submodule `pkg.X`, check the package. If `pkg/__init__.py` binds `X` itself (class, function, assignment, or another import), Python uses that binding, so the call stays unresolved. It still resolves when the initializer re-exports the same submodule (`from . import X`). A plain module `pkg.py` has no submodules, so it never matches. Separately, relative imports inside `__init__.py` now resolve from the package itself, not its parent.
- Reason: an independent review found two wrong links: a package class shadowed by a same-named `pkg/X.py` file, and `from . import services` in `pkg/__init__.py` resolving to a top-level `services.py`. A wrong link sends a reviewer to unrelated code, which is worse than no link. The initializer bug predates the submodule change and also affected `from .services import name`.
- Alternative: mark these calls `ambiguous`. Not chosen, because Python's precedence is defined here; the unresolved case is a call to an attribute of a package binding that the analyzer does not follow.
- Limitation: package bindings are read from source only. A later `import pkg.X` elsewhere replaces the attribute at runtime and is not modeled. If `pkg/__init__.py` fails to parse, the package is treated like a namespace package, and the report already lists the parse error.
- Evidence: three regression tests in `tests/test_repository.py` (export precedence, re-export still resolves, initializer stays inside its package). The nine real-PR cases still match previous results, and analyzing template `backend/` as root still resolves 169 of 793 calls.

## 2026-11-24: Follow a package re-export only when its module-level binding is clear (second review)

- Choice: record every module-level binding in each file (definitions, assignments, deletions, and imports, including inside `if`/`try`, but not inside functions or classes). `from pkg import X` follows submodule `pkg.X` only when `pkg/__init__.py` does not bind `X`, or when every binding of `X` there is an import of that same submodule.
- Reason: the first fix read imports from anywhere in the initializer and ignored later assignments. A second review reproduced wrong links for `from . import services` followed by `services = ...`, and for a re-export that appears only inside a function.
- Alternative: replay statements in order to find the final binding. Not chosen; control flow such as `try`/`if` makes the final value uncertain, and refusing mixed bindings is simpler and errs toward no link.
- Limitation: any non-import binding of the name (for example, a fallback `services = None` in `except ImportError`) leaves the call unresolved even when the import usually succeeds.
- Evidence: two regression tests in `tests/test_repository.py`. The nine real-PR cases still match previous results, and analyzing template `backend/` as root still resolves 169 of 793 calls.

## 2026-11-24: Treat wildcard package exports as uncertain (third review)

- Choice: if `pkg/__init__.py` has a module-level `from ... import *`, `from pkg import X` never infers submodule `pkg.X`.
- Reason: a third review reproduced a wrong link when `from .exports import *` supplied a value named `services`; Python uses that value, not `pkg/services.py`.
- Alternative: read the wildcard source (and its `__all__`) to see whether it binds `X`. Deferred; it needs recursive, cross-file export tracking, and the simple guard prevents the wrong link now.
- Limitation: packages that re-export with `from .models import *` lose every submodule link through that package, even for names the wildcard does not supply. Neither benchmark repository uses wildcard imports in an initializer, so this cost is not yet measured.
- Evidence: one regression test in `tests/test_repository.py`. The nine real-PR cases still match previous results, and analyzing template `backend/` as root still resolves 169 of 793 calls.

## 2026-11-26 — Explicit Python import roots in the CLI

- Choice. Accept one optional repository-relative `--import-root` for Python module names. Keep every analyzed file and its original repository-relative identity. Record the selected root in CLI reports.
- Reason. With the repository root as the default, `backend/app/crud.py` becomes `backend.app.crud` and calls via `app.crud` can be missed.
- Alternative. Detect a root automatically. Defer until concrete layouts make the expected selection clear.
- Limitation. A module or top-level package collision introduced by the chosen root stops the comparison with the conflicting paths. The web form continues to use the repository root.
- Evidence. A real Git regression reaches an unchanged route and an unchanged test that lives outside the selected root. The landed Template #689 comparison went from zero to four paths with `--import-root backend`. All nine default reports match exactly. See [the real-PR casebook](../benchmarks/PR_REVIEW.md#opt-in-import-root-check).

## 2026-11-27 — Use explicit parameter types to resolve method calls

- Choice. Use a simple class annotation on a module-level function parameter to resolve `parameter.method()`. Follow direct imports, aliases, and one explicit package re-export. Show the annotation beside the call in the evidence.
- Reason. Two measured FastAPI Users misses used annotated parameters. Bearer and cookie transports share method names, so matching on the method name alone can suggest the wrong test file.
- Alternative. Infer types of local instances or match any method with the same name. Local type inference needs its own evidence, and matching by name introduced unrelated files in the comparison.
- Limitation. Reassigned names, complex annotations, inherited methods, and HTTP dispatch remain outside this rule. The existing test-name heuristic can label a `test_`-named fixture as a test.
- Evidence. Replaying five pinned FastAPI Users mutations against recorded test outcomes increased observed covering file/mutation pairs found from 1 of 9 to 3 of 9 and observed failing pairs found from 1 of 6 to 3 of 6. All three suggestions matched both outcomes in this sample. Eight of nine pinned PR reports matched exactly. FastAPI Users #1552 added a verified method call from the `test_app` fixture in `tests/test_openapi.py`.

## 2026-11-29 — Do not report pytest fixtures as tests

- Choice. Exclude functions whose decorator resolves to pytest's or pytest_asyncio's `fixture` (`@pytest.fixture`, `@pt.fixture` after `import pytest as pt`, `@fixture` after `from pytest import fixture`, with or without arguments), including methods inside test classes. The name is resolved in the scope where the decorator runs: every module-level binding must import the fixture or its module, and any binding in an enclosing function (including parameters) or class body hides it.
- Reason. Test detection was name-based, so FastAPI Users #1552 reported the `test_app` fixture as a test.
- Alternative. Read pytest's collection. Not chosen; ImpactLens reads source and never imports project code.
- Limitation. Fixtures re-exported through another module or applied by a wrapper decorator are still treated as tests when named `test_*`.
- Review. A first version matched any decorator named `fixture`; an independent review showed it hid a real test decorated by another library's `fixture`. Matching now checks the import, with a regression test for that case. A second review found that imports anywhere in the file still counted, so a reassigned `fixture` or a `pytest` import inside another function hid real tests; detection now checks the binding visible at the decorator. A third review found that `from .pytest import fixture` was read as the pytest package; relative imports now never count as pytest.
- Evidence. A regression test covers four decorator forms and a fixture method. Of the nine pinned PR reports, only #1552 changed: one related test (the fixture) removed. All casebook checks pass.

- December 4 follow-up. Reuse the module-level binding scan for fixture detection. With no module context, the scan records a relative import as unresolved. The previous file-wide scan could let a relative import inside an unrelated function hide the name of a genuine pytest fixture. The new regression covers both direct and aliased imports. The project-local helper test still passes, and all nine pinned PR reports match before and after.

## 2026-11-29 — Held-out mutation benchmark

- Choice. Freeze 30 seeded mutations in three outside projects (httpx-oauth, pydantic-settings, SQLModel) and measure coverage and failure ground truth from their own suites. Score ImpactLens per (mutation, test file) pair. See `benchmarks/mutation/README.md`.
- Reason. Earlier gains were measured on the same FastAPI Users mutations that motivated the changes, so they could not show how ImpactLens does on new code.
- Alternative. Grow the FastAPI Users set. Not chosen; it already guided design, so it is development data.
- Rule. This set scores changes and never chooses them. If it starts guiding design, freeze a new set with a new seed and new projects before quoting results.
- Result. ImpactLens suggested no test file for any of the 30 mutations: 0 of 471 covering pairs and 0 of 142 failing pairs. It traced callers for 11 mutations, but no path reached a test. Inspection showed three causes: calls on instances, constructors not linked to `__init__`, and framework hooks.
- Limitation. Thirty coarse entry mutations in library code; three mutations broke pytest and are excluded from failure scores.

## 2026-11-29 — Read-only pull request summary action

- Choice. A composite action (`action.yml`) installs ImpactLens in its own environment and runs it from outside the checkout with `python -I`, passing the checkout only as data. It compares the pull request's merge base with its head and writes Markdown (`github_summary.py`) to the job summary, including base-version connections such as tests that called deleted code. Repeated warnings are grouped and collapsed.
- Reason. Reviewers work in pull requests. A job summary needs only `contents: read`, so it is safe for pull requests from forks.
- Alternative. A pull request comment. Deferred; it needs write permission and separate handling for forks.
- Limitation. Analysis problems are reported in the summary rather than failing the check, but setup failures (for example, a failed install) can still fail the job. The summary says empty sections do not mean a change is safe. When this repository runs the action with `uses: ./`, it installs the pull request's own version of ImpactLens, which is intended for testing the action itself. The action has been tested only by simulating its steps locally.
- Review. An independent review found that `python -m` inside the checkout loaded the pull request's own modules, and that the summary dropped base-version paths for deletions. Both are fixed; a simulation with planted `github_summary.py` and `analyzer.py` files ran none of them.

## 2026-12-13 — A file-level import graph as the baseline to beat

- Finding. Flagging every test file that imports the changed file, directly or transitively, found a failing test file for 23 of 23 held-out mutations and 118 of 142 failing files, against 0 for call tracing. It over-suggests: 35% of its suggestions cover the changed code, and in pydantic-settings it flags every test file.
- Choice. Milestone 2 combines both: the import graph as a safety net, with traced call paths ranked first and explained.
- Caveat. This compares a standard technique (import-based dependency inference, as in Pants) on the held-out set; nothing was tuned on it. Results for the combined version still need a newly frozen set.

## 2026-12-13 — Clean base (milestone 1)

- Choice. Remove unused code (`RouteVisitor`, `extract_routes`, `find_affected_functions`, `extract_functions`); add `.gitattributes` (`* text=auto`); replace four separate scope-binding implementations with `scopes.py`; split `analyzer.py` into `parsing.py`, `resolution.py`, `graph.py`, and `pytest_facts.py`, keeping `analyzer.py` as the entry point and re-exporting its names.
- Reason. Several review rounds fixed one copy of the scope rules at a time, and `analyzer.py` mixed four jobs in 745 lines. CRLF line endings had entered commits from Windows working trees.
- Rule difference. An attribute assignment (`x.a = 1`) no longer counts as rebinding `x`. On the snapshot this changes only a kept parameter annotation on seven calls in pydantic-settings tests, which still resolve to nothing.
- Evidence. Snapshot comparison of full analyzer output on six real repositories and nine pinned pull requests (with and without `--import-root` for the template) is identical apart from that difference. The mutation benchmark is unchanged.

## 2026-12-13 — Partial evidence instead of no report when tracing limits are reached

- Choice. Affected symbols, routes, and tests come from a breadth-first reachability search (`graph.reachable_callers`) whenever the path budget runs out. Path listing stops at the limit, keeps what it found, and the report adds `evidence_limit`. The CLI, the API, the PR summary, and the web app say that paths are partial and the rest is complete.
- Reason. On its first real pull request (#1, the clean-base refactor), the PR summary reported only "exceeded its connection paths limit (2000)". Listing every path grows with the number of routes through the call graph; reachability grows with its size. The same PR now reports 102 changed functions, 15 unchanged callers, and 13 related test files.
- Alternative. Raise the limit. Not chosen; path counts grow exponentially, so any fixed limit fails on a large enough change.
- Limitation. Under the limit, affected symbols still come from listed paths, so normal reports stay byte-identical; only reports that reach the limit change. Which paths are listed before the limit depends on traversal order, not importance.
- Evidence. Regression tests for the analyzer, API, CLI, PR summary, and web app. Snapshot comparison on six repositories and nine pinned pull requests is identical; the mutation benchmark is unchanged.

## 2026-12-13 — Ranked test suggestions with an import-graph safety net (milestone 2)

- Choice. Each report has `test_suggestions`, ranked in three groups: edited test files, tests reached through resolved calls (fewest steps first), and test files that load the changed file only through imports (fewest imports first). Import edges include packages loaded on the way, wildcard imports, and a `conftest.py` whose fixtures a test file requests by parameter name or that has an autouse fixture. The CLI, PR summary, and web app report view show the ranked list with the reason for each file.
- Reason. Call tracing alone found 1 of 40 failing test files on the second held-out set; calls on objects, constructors, and framework dispatch break the trail. An import is a weaker but much more reliable signal.
- Alternative. Link every test file under a `conftest.py` that imports the change. Not chosen: in projects whose root conftest imports the app, that flags the whole suite; pytest only gives a test a conftest fixture it requests or one that is autouse.
- Result (second held-out set, frozen in `e128da4` before this code ran on it). Failing test-file results found: 40 of 40, across 22 distinct test files (before: 1 of 40). Mutations with a failing file in the first five suggestions: 23 of 25, or 16 of 18 without python-multipart, whose suite has only three test files (before: 1 of 25). Precision is low: 58 of 314 suggested files run the changed code, and in Starlette the list averages 22 of 31 files. See `benchmarks/mutation/set2/README.md`.
- First set, for reference (it guided earlier design, so this is weaker evidence): 142 of 142 failing files and 17 of 23 caught in the top five; SQLModel's tutorial tests tie at the same import distance, so none of its five land in the top five.
- Limitation. Ranking within the import group uses only import distance, so large groups tie. Existing report fields are unchanged (snapshot on six repositories and nine pinned pull requests).
- Review. An independent review found that a test file deleted by the change could still be suggested to run, through the base version; suggestions now list only files present in the version under review, and the deleted test stays in `historical_impact`. It also found that a `conftest.py` fixture requesting a fixture from a parent `conftest.py` was not linked; conftest files now depend on parent conftest files through their own fixtures' parameters. Regression tests cover both. Neither case occurs in the benchmark sets or pinned pull requests, whose results are unchanged.

## 2026-12-14 — Package the code as `impactlens`

- Choice. Move the 15 Python modules into an `impactlens` package with relative imports, add an `impactlens` console command, and keep `python cli.py` working from a source checkout through a small top-level launcher. The action runs `python -I -m impactlens.github_summary`; Docker and uvicorn use `impactlens.web` and `impactlens.api`. `web.py` finds the built frontend beside the package in a checkout, or through `IMPACTLENS_FRONTEND_DIST`, which the Docker image sets.
- Reason. Installing ImpactLens put generic top-level modules such as `cli`, `api`, `graph`, and `web` into an environment, where they can collide with other packages or a project's own files.
- Alternative. Sub-packages (for example `impactlens/analysis/`). Not chosen; a flat package gives a distinct import path with less churn.
- Limitation. The API logger is now named `impactlens.api` instead of `api`. A plain installed copy needs `IMPACTLENS_FRONTEND_DIST` to serve the web app.
- Evidence. Snapshot output on seven repositories and nine pinned pull requests is byte-identical. A fresh install lists only `impactlens` as a top-level name; the `impactlens` command, `python cli.py`, and `python -I -m impactlens.github_summary` produce the same report; the web app serves the built page and the API; an action simulation with a planted `impactlens/` package ran none of it.


## 2026-12-14 — Analyze a pull request link from its merge base (milestone 3, part 1)

- Choice. `POST /analyze-pull-request` reads the pull request from GitHub's REST API, clones the base repository GitHub reports, fetches `refs/pull/N/head` from it, and compares `git merge-base(base.sha, head.sha)` with the head. The report's `pull_request` records the base branch tip, merge base, head, fork, and GitHub's changed-file count beside the compared count. The web form defaults to a pull request link; comparing two commits stays available. Both modes accept the optional import root that the CLI already had. A server-side `GITHUB_TOKEN` is optional.
- Reason. Reviewers start from a link, not two commit IDs. Comparing from the merge base matches GitHub's Files changed tab. On this repository's PR #1, the base branch moved after the branch started, so comparing from the base tip instead would have added a 26th file (`.github/workflows/impact.yml`) that the pull request never touched. GitHub keeps every head under `refs/pull/N/head` in the base repository, including heads from deleted forks, so ImpactLens never contacts a fork.
- Alternative. Use Git alone: `refs/pull/N/merge` gives a base tip, but GitHub removes it for closed or conflicting pull requests, and Git cannot say which branch a pull request targets, whether it exists, or whether the repository is private.
- Limitation. Public repositories only; a private repository is refused even if a token could read it. Without a token, GitHub allows 60 lookups per hour per server address. A pull request pushed to between the lookup and the fetch uses the head GitHub reported, if that commit is still reachable. The CLI and the GitHub Action still take commits.
- Live check. On the project owner's machine, with the real GitHub API: fastapi-users #1369 (a fork, merged), Starlette #3762 (an open fork pull request, linked through the old `encode/starlette` address, which redirects to `Kludex/starlette`), template #2105, and ImpactLens #1 and #2. For all five, the compared file names equal GitHub's `/pulls/N/files` list.
- Found on the way. After cloning, the loader saved `http.sslBackend=openssl` for Windows. Debian's Git (used by the Docker image) supports only GnuTLS, so every later fetch failed, including the pull request head. The setting is no longer saved; clone and fetch already retry with OpenSSL when Windows reports a Schannel error. A regression test covers it.

## 2026-12-14 — A test map for one selected change (milestone 3, part 2)

- Choice. The report opens on a test map. It centers one changed function or file, chosen from a list grouped by file. Edited and traced test files sit on an inner ring with solid lines; import-only files sit on a dashed outer ring. Every node is labeled with its connection type and a rank. Within a selection, test files are ranked by milestone 2's rule (edited, then traced by call steps, then import-only by imports), with a traced call before an import inside the edited group and the whole pull request's order breaking ties. Selecting a test file shows its evidence: for a traced call, each call site with its line, a GitHub link at the exact commit, and that commit (head, or merge base for former connections to deleted code); for an import-only file, the import chain and a plain statement that its tests may use the changed code. To support this, each suggestion carries `links` from the analyzer, and call sites for those chains are always included, even when path listing stops at its limit. The previous call map stays as "Call paths", and the review brief moved to Report.
- Reason. Milestone 3's check is that a newcomer can answer "which test file would I run first, and what evidence led me there?" from the map. Milestone 2 answered with a flat list across the whole change; the map answers per change, with the evidence one click away.
- Alternative. A whole-pull-request map. Not chosen: ImpactLens #1 has 116 changed functions and 19 connected test files, which no single picture shows legibly; the ranked list in Report still covers the whole change.
- What real pull requests changed. Each case below was exercised in the running app, using real repositories and Git, with GitHub's pull request metadata replayed from the live responses above (this sandbox cannot reach api.github.com).
  - Small, clear call path: fastapi-users #1369 (`generate_jwt`). Expected `tests/test_jwt.py` first through a direct call; that is what the map showed, with the call at `tests/test_jwt.py:11`. Changed after looking: 99 FastAPI warnings from the repository's `examples/` folder pushed the map below the fold, so warnings are now collapsed; a 250-pixel sidebar squeezed the rings until file names wrapped onto three lines, so the picker became a select above a full-width map; floating ring labels overlapped nodes, so the legend carries them with counts.
  - Large, crowded: ImpactLens #1 (25 files, 116 functions, path limit reached). Expected a crowded map; with 19 test files on one change, the map shows the top 6 inner and top 8 outer files with "+9 more edited or traced", and the ranked list has the rest. Changed after looking: the default selection first opened `format_markdown()`, which has one test, because its test file ranks first across the pull request only alphabetically among six edited files; the default is now the non-test change reaching the most edited or traced test files (`resolve_import_module()`, 19 test files). Moved functions (for example `extract_symbols()` from `analyzer.py` to `parsing.py`) appear as deletions, so a former connection now says when a function with the same name was added elsewhere and that it probably moved. A dark hover style hid the selected node's text; fixed.
  - Needs an import root: template #2105. Expected few connections without `backend`; the map showed none for every change. The report now suggests an import root when more of the project's imports resolve from inside a folder than from the repository root (137 here, such as `app.models`), with a button to analyze again. With `backend`, `authenticate()` connects seven test files: `test_login.py` first (edited by this pull request, import-only) and `test_user.py` second (a direct call at line 25). The evidence panel now says why an edited file ranks first. The hint is silent on the nine other benchmark and casebook repositories.
- Review. An independent review found three problems, each now covered by a regression test. The "Run it" line printed `python -m pytest path`, which breaks on paths with spaces; the evidence panel now reuses the review brief's quoted PowerShell and Bash command. An import link found only in the older version (a test that imported a deleted module) was labeled as a current import; it is now a "Former import" with the merge-base commit and links. A malformed URL such as `https://[github.com/...` raised an unhandled parsing error (HTTP 500) in both endpoints; it now returns a readable 400.
- Limitation. Ring slots hold at most 6 inner and 8 outer files; below 600 pixels the map is hidden and the ranked list remains. Edited test files rank first even when their only link is an import, and they tie by path. Moved functions are recognized only by name, as a hint. Links are capped at 5,000 per report. The acceptance check needs a person new to the project; it has not been run yet.
- Evidence. 261 Python tests pass with one expected failure marked; two process tests fail only in sandboxes, as noted in `AGENTS.md`. 55 frontend tests pass (one PowerShell-only test is skipped on Linux). Snapshot comparison against `master` on the nine pinned pull requests and two repositories: every existing field is identical, apart from additions to `call_sites` and `symbol_locations` when path listing reaches its limit. The two-commit comparison still works in the web app, and the import root, invalid link, missing pull request, and missing folder errors were checked in the running app.

## 2026-12-14 — Fix wrong, missing, and empty results found in a milestone 3 review

- Choice. Fix five problems that made a report fail, look empty, or show the wrong connection:
  - A changed Python file with a space in its path no longer stops the analysis. Git ends such diff header paths with a tab, which ImpactLens kept as part of the name.
  - A changed file with a non-English name, such as `café.py`, is no longer skipped without a message. Git escapes these names unless `core.quotePath` is off.
  - Deleting or moving a file that has no changed functions, such as a file of constants, now suggests unchanged tests that still import the old path. The older version was analyzed only when a function was deleted.
  - In a whole-file selection, a current call now comes before a shorter former call to deleted code.
  - The Report view lists test files when only module-level code changed, instead of showing nothing.
- Reason. Milestone 3 depends on a map people can trust. A wrong or silently empty result is worse than a visible error.
- Alternative. Treat every changed path missing from the analyzed files as deleted. Not chosen: a file with a syntax error is also missing, and was already labeled a "Former import" when another function was deleted. Git's own list of deleted and renamed files now decides.
- Limitation. Deleting or moving a Python file now analyzes both versions, which takes longer. Older-version framework warnings are reported only when deleted functions are traced there; otherwise a pull request that only moves tests would show each warning twice. File names containing quotes, tabs, or line breaks are still unsupported. Deleting or moving an empty Python file is not detected, because Git lists no changed lines for it.
- Review. An independent review of the first version found two problems it had introduced and one older gap, each now covered by a regression test. A test could be listed to run but missing from the map, because older-version suggestions and links used different sets of files; both now use only deleted or moved files. A file name that is not valid UTF-8 could not be written to the JSON report; it is now listed under files not analyzed. Personal Git settings such as `diff.noprefix` or `color.diff=always` hid every change; the diff format is now fixed. It also found parse errors repeated for both versions when a pull request only removes files without functions; each is now listed once. When deleted functions are traced in the older version, both versions are still listed, as before. A third review found that renaming a file between a UTF-8 and a non-UTF-8 name stopped the analysis; it now counts as an addition or a deletion.
- Evidence. Each fix has a regression test that failed first, plus guards for a file that stops parsing and for a changed constant. 279 Python tests pass with one expected failure, and 59 frontend tests pass with one platform skip. Reports for the nine pinned pull requests are identical before and after, including the five template cases with `--import-root backend`.

## 2026-12-15: Say why a test file is first

- Choice. The "Run first" box now gives its reason in a sentence. When the first file has no traced call to the selected code, the box says so and names the closest test file that does. The opening advice mentions routes only when the report has some.
- Reason. On full-stack-fastapi-template #2105, the box put `test_login.py` first for `authenticate()` because the pull request edits that file, but showed only "edited and imports only". A simulated newcomer session found this confusing, because `test_user.py` calls the function directly. The opening text also told the reader to start with suggested routes when there were none.
- Alternative. Rank a traced call above an edited file. Not chosen yet: one simulated session is not enough evidence. The mutation benchmark cannot settle it either, because its changes never edit a test file.
- Limitation. Only the wording changed; ranking and the map are the same. The milestone 3 check with a real person is still open.
- Evidence. Four new frontend tests cover edited, traced, import-only, and former connections, and the advice with and without routes. 63 frontend tests pass with one platform skip, and the build succeeds. The new text was checked in the running app on fastapi-users #1369 and template #2105, with no console errors.

## 2026-12-15: Put the map first on the result page

- Choice. After an analysis, the form closes behind a "New analysis" button and the map starts near the top. Changed files and functions are a visible list of buttons beside the map, with the number of connected test files for each, instead of a dropdown. Commit details and FastAPI limits moved into one closed "Details and limits" line that still shows how many declarations were not traced. Files that could not be analyzed, the path limit, a file-count mismatch, and the import root hint stay visible. The map spaces its boxes evenly for the number of test files, labels are shorter, and emoji are removed from displayed pull request titles.
- Reason. The project owner used the app on real pull requests and found too much text and an easily missed control for switching changed code; the map was the most useful part. On full-stack-fastapi-template #2105 in a 1440 by 900 window, the map started about 1,500 pixels down the page. It now starts at 363 and fits in the first screen.
- Alternative. Keep the dropdown and only move it. Not chosen: a closed dropdown does not show that a pull request changed several things.
- Limitation. Comparison details take one more click. The list takes width from the map; below 860 pixels it moves above the map, and below 600 pixels the map is still hidden. The milestone 3 check with a person new to the project is still open.
- Also fixed. "Analyze again with import root" now repeats the analyzed request, not whatever the form currently contains.
- Evidence. Frontend tests cover the button list, the order of the page, title cleanup, and that boxes do not overlap for any number of test files on the two rings. 67 frontend tests pass with one platform skip, and the build succeeds. In the running app, all 144 selections across template #2105, fastapi-users #1369, and ImpactLens #1 were opened with no overlapping boxes or console errors. Ranking and the analyzer are unchanged.

## 2026-12-15: Make the map interactive

- Choice. The map can be dragged, zoomed, fitted, and expanded, and pointing at a box fades everything it is not connected to. It has three views: the tests around one change (as before), the steps between a change and its tests, and the whole pull request. Selecting a step shows the source line behind it. Import-only tests can be hidden, every test file can be shown, and the map can be saved as an image.
- Reason. The map is the part of ImpactLens people use to understand a change, and a fixed picture of at most 14 test files does not work for a large one. The owner asked for a map that can be moved and explored.
- Rule. A line never passes behind a test file it does not connect to in the test view, because it would look like a connection. The first version broke this rule when it showed every test on wider rings, so the full list now uses columns beside the change. A test checks it for many sizes.
- Alternative. A graph library with automatic layout. Not chosen: positions are simple to compute, can be tested without a browser, and stay the same each time a report is opened. Drawing the whole codebase was also not chosen, since hundreds of boxes hide the change.
- Limitation. The map shows only connections that source analysis finds; tests that reach code through web requests still appear as import-only. The steps view draws 40 boxes at first and starts with tests. Pull requests with many linked files still produce dense lines until one is pointed at. Plain scrolling moves the page, so zooming needs Ctrl. On phones the map is still hidden. The separate Call paths view remains for now.
- Evidence. Frontend tests cover box positions, steps, the whole-change view, highlighting, zooming, and the saved image. 79 frontend tests pass with one platform skip, and the build succeeds. In the running app, real mouse input was used on template #2105, fastapi-users #1369, and ImpactLens #1; all 292 map views opened without overlapping boxes or console errors, the slowest in about 60 ms. The analyzer and ranking are unchanged.

## 2026-12-15: Show what a function is and what changed in it

- Choice. The page starts with the selected function's signature and, when its author wrote one, its description. "See what changed", or the black box on the map, opens the changed lines. Boxes between the change and its tests show the same facts. The views are now named "Tests" and "Code in between", and the filter "Tests that only import it".
- Reason. The owner tried the map and wondered what some of the functions are. The map named functions and tests but never showed the change itself, so a reader needed GitHub open beside it. This supports milestone 3, where someone must explain a pull request from the map alone.
- Alternative. A summary written by a language model. Not chosen: it can be wrong in ways a reader cannot see, it would send source code to another service, and everything else on the map can be checked against a line of code.
- Limitation. Many functions have no description (in fastapi-users #1369, 2 of 20 have one), so readers often get only the signature and the code. Changed lines outside functions are not shown. Line counts can differ from GitHub's, because each function is compared with its own older version. Long functions are cut at 80 lines.
- Evidence. In nine pinned pull requests, every result except the new fields is identical to before. In template #1862, all 66 changed functions only moved, and the page now says their code is unchanged. Tests cover edited, added, deleted, moved, long, and undescribed functions. The views were opened in a browser on three real pull requests, without console errors or sideways scrolling down to 390 pixels.

## 2026-12-15: Choose a clear import root automatically

- Choice. When most of a project's own imports only resolve from one folder, the web app and the GitHub Action use that folder and say so. The import root field moved under "Advanced"; a folder entered there is never replaced, and `.` keeps the repository root. The CLI still uses only `--import-root`.
- Reason. A first-time user who pasted template #2105 got a weak map and had to understand "import root" to fix it, although ImpactLens already knew the folder. This supports milestone 3, where someone new works from the link alone.
- Safety. If the folder would make a module name ambiguous in either version, the result stays as it was, with the suggestion.
- Alternative. Choosing it in the CLI too. Not done yet: the pinned cases and earlier measurements run without a root, and changing that default would make them hard to compare.
- Limitation. Only one top-level folder is considered, so `services/api/src` still has to be entered. These projects are analyzed twice, which took 0.4 to 2.9 seconds longer.
- Evidence. On the five pinned template pull requests, three go from 0 or 1 suggested test files to 7, one keeps its 7 and goes from 2 call paths to 121, and one changes no Python functions. No test file is lost, and the two paths that differ are now longer. The four fastapi-users cases are identical. In the app, #2105 shows the full map with only the link pasted.

## 2026-12-16: Check code rules automatically

- Choice. `ruff` runs on every pull request. It rejects syntax that Python 3.11 cannot read, unused imports and variables, functions with too many branches, and the usual ways of importing or running an analyzed project. `git_analyzer.py` is split into four files by job, and the longest functions into named steps.
- Reason. These rules were only sentences, and one had already been broken: the GitHub Action promised Python 3.11 but used 3.12 syntax, so the summary would have failed there.
- Alternative. Adding more instructions to `AGENTS.md`. Not chosen, because nothing enforces them.
- Limitation. CI still runs the tests only on Python 3.14, and the frontend has no such rules yet.
- Evidence. Reports, terminal text, and summaries are identical to before in 36 comparisons on the nine pinned pull requests. So are 64 comparisons from this repository's history and 6,000 generated FastAPI projects.

## 2026-12-16: Keep one map

- Choice. The separate Call paths view is gone. Links in Report now open the test map on the changed function, with the linked route or test selected.
- Reason. Two maps showed the same connections, so a first-time reader had to learn which one to use. This supports milestone 3.
- Added first. The map now lists every route a function handles, including the changed function itself, and says when several definitions share a name. On phones, where the map is hidden, the same code appears as a list.
- Alternative. Keeping both. Not chosen, because every change to the map would have to be made twice.
- Limitation. A function that calls back to earlier code is no longer drawn with a returning arrow. Report still lists that path.
- Evidence. For 356 changed functions in the pinned comparisons, the map contains every function and connection that Call paths showed. None of those reports has a returning call, so that case is covered only by tests. In a browser, all 35 report links on three real pull requests open the right box.

## 2026-12-16: Add a static demo site

- Choice. A page with three real pull requests, analyzed in advance and shown in the app's own map. A workflow publishes it to GitHub Pages when the frontend changes on `master`.
- Reason. Trying ImpactLens meant installing it first. This is the first step toward milestone 4, where people open a link.
- Alternative. Hosting the full app. Not chosen yet, because it costs money each month and runs Git on links that strangers paste.
- Limitation. Visitors cannot analyze their own pull request there. The reports are saved files, so an analyzer change reaches the demo only after `build_reports.py` runs again. Tests check their format and the numbers in the descriptions, not that they are current.
- Evidence. Served from a subfolder, as on GitHub Pages, all three examples open with no console errors, no overlapping boxes, and no sideways scrolling at 390 pixels.

## 2026-12-16: Say each thing once

- Choice. The result page shows one map, one list of tests, and one short reason. Evidence opens where it is selected: in the map, or under the test's row. Less-used map controls moved under Options. Report is now List, with each test file, route, and function in one place.
- Reason. The page felt cluttered. The same tests appeared in the map, in a list, in an evidence panel, and three more times in Report, and the map began below most of the first screen. This supports milestone 3, where someone new reads the page alone.
- Alternative. Hiding import-only tests by default. Not chosen, because some failing tests in the benchmarks are connected only that way.
- Limitation. Line numbers of changed code and the exact commit of current evidence are no longer written out; the source links still open that commit. The limits of the analysis moved below the result. No new reader has tried the page yet.
- Evidence. On the demo's first example, the page went from 453 to about 290 words, and the map starts at 440 pixels instead of 690. On five pull requests, 680 map views have no overlapping boxes, and all 46 links from List to the map show the right box.

## 2026-12-17: Explain the map to a first-time reader

- Choice. Changes of six lines or fewer are shown without a click. Labels say what a test does ("Calls it directly", "Only loads the file") instead of counting calls and imports. The test count beside every changed function is gone; a function with no connected test says so. The card for a box opens on the side away from that box. The demo opens on its simplest example, and the README starts with the problem, not the benchmark.
- Reason. A walk through the demo as a beginner found that "3 imports away" does not say what to do, that the counts repeated one number, and that the card covered the box it described. The first example also named a test and then said no call to it was found. This supports milestone 3.
- Alternative. Ranking a test that calls the change above an edited test that only loads the file. Not chosen here, because a ranking change needs a newly frozen benchmark set.
- Limitation. The exact number of steps now appears only in the evidence. Showing the changed lines moves the map down by 60 to 100 pixels. The walk was done by the tool's own author, not by a new reader.
- Evidence. On five pull requests, 680 map views have no overlapping boxes, and in 135 clicks the card never covered its box or left the screen.

## 2026-12-17: Find the src folder when a package uses relative imports

- Choice. When choosing the import root, relative imports no longer count as imports that already work from the repository root, unless the folder is itself a package. Imports of Python's standard library no longer count toward a folder.
- Reason. Flask, Requests, and Click keep their code in `src/` and import it relatively inside the package. Those imports outvoted the tests, so no folder was chosen and only edited test files were suggested.
- Alternative. Always using a folder named `src`. Not chosen, because the imports already show where the code starts, whatever the folder is called.
- Limitation. Most of the added suggestions only load the changed file, and they cover nearly the whole test suite in these libraries. Their tests call methods on objects, which the analyzer rarely follows. The CLI still uses only `--import-root`.
- Evidence. Suggested test files went from 1 to 9 in Requests #7502, 2 to 24 in Flask #6096, 5 to 24 in Flask #5928, and 11 to 44 in Click #3924. Rich #4076, Typer #2029, and all nine pinned cases are identical. In 14 other projects, all seven with a `src` folder are now found (Jinja and Werkzeug were missed before), and none of the rest chooses a folder.

## 2026-12-17: Follow functions that a package re-exports

- Choice. A call such as `requests.get()` now leads to `requests/api.py::get`, through any number of `from .api import get` steps.
- Reason. In five libraries used as development data, only about 10% of test calls to project code were followed. Re-exported functions were about a fifth of them, and the source states where each one lives.
- Safety. The call stays unresolved when a package binds the name in more than one way, uses a wildcard import, or takes the name from outside the project.
- Alternative. Starting with created objects (`Flask()`) and their methods, which are about half of these calls. They need more inference, so they come next.
- Limitation. Functions with `@overload` definitions, such as `click.command`, are still unresolved. Six recent pull requests in these libraries gained nothing, because they change methods, not package-level functions.
- Evidence. Followed test calls went from about 10% to 25%, estimated by a script. In the first frozen set, a failing test is in the top five for 18 of 23 mutations instead of 17, and no score got worse. The second set is identical. Eight of nine pinned cases are identical; `users-oauth-1485` gains one correct path, from `FastAPIUsers.get_oauth_router` to a test. Both sets were scored before, so they show no regression but are not a new held-out result.

## 2026-12-19: Follow created objects to their class

- Choice. Creating an object, `App("x")`, now leads to `App.__init__`. After `app = App("x")`, a call such as `app.run()` in the same function leads to `App.run`. The class is found with the same import and re-export rules as functions. The evidence shows the line that created the object.
- Reason. In the five development libraries, creating objects and calling methods on them were about half of the test calls to project code that were not followed.
- Safety. The object is not followed when its name is assigned more than once, deleted, a parameter, or declared `global` or `nonlocal`; when the function replaces the method on the object or its class (`app.run = ...`, `setattr`, `monkeypatch.setattr`); when it comes from a `with` statement or a factory function; or when the class is decorated or the method is inherited. Lambdas do not see the objects of the function around them.
- Alternative. Methods on pytest fixtures and inherited methods. Fixtures need the fixture's return value, and inheritance needs base classes resolved in order, so each needs its own guard tests.
- Limitation. Objects created at module level, such as Typer's `runner = CliRunner()`, are not followed. A method patched on the class outside the test function, for example in a fixture, is not detected. Of six recent pull requests in these libraries, only Click's gained traced tests (4 of its 44 suggested files): the others change inherited methods, methods used through fixtures, or code reached through a command-line runner.
- Evidence. Followed test calls went from about 25% to 60%, estimated by a script (Rich 13% to 67%, Requests 41% to 94%). In the first frozen set, a failing test is in the top five for 20 of 23 mutations instead of 18. In the second set it stays at 23 of 25, and traced suggestions grow from 1 to 5. Across both sets, traced suggestions grow from 2 to 9, and all 9 are failing test files. All nine pinned cases are identical. Both sets were scored before, so they show no regression but are not a new held-out result.

## 2026-12-21: Show the strength of a link as a zone on the map

- Choice. The map shades and names its areas: "Run these first" next to the change, "Only load the changed file" further out. The steps view uses one lane for each step away. The change is the darkest blue, zones get paler with distance, and yellow marks only the test to run first. The ranked list uses the same two zones, so phones, which do not draw the map, show the same picture. The change and the first test share one row, so the map starts higher.
- Reason. Two thin rings carried this meaning before, but nothing said so, and every box looked alike. At 1280 by 860 the map was cut off halfway.
- Less repetition. A test that only loads the file shows just its full name, because the zone label already gives the reason. Weak links are faint dotted lines. In the steps view, code between the change and a test is paler than the tests. Zones spread out once when a map opens, unless the reader's system asks for reduced motion.
- Alternative. Always use lanes instead of a circle. The circle was kept because the project owner likes it and it shows distance from the change at a glance. Red and orange were avoided because they suggest a failing test.
- Limitation. An edited test file is in the first zone even when it only loads the changed file; its box says so. This has not been tried with a new user.
- Evidence. The map now starts 342 pixels from the top instead of 496 and fits on that screen in the one-line example. 680 map views on five pull requests have no overlapping boxes, no sideways page scroll, and no console errors. A test checks that every test file lies inside its own zone.

## 2026-12-21: Follow inherited methods to the class that defines them

- Choice. When a class does not define a method itself, the call leads to the first parent class that does, in Python's own method resolution order. This covers `app.run()`, `self.run()`, `super().run()`, typed parameters, and an inherited `__init__`.
- Reason. Requests and Flask define much of their behavior in parent classes, so changes there had no traced callers.
- Safety. The search stops, and the call stays unresolved, at a parent class from outside the project, a decorated or redefined class, or a class that binds the name in another way (`run = other`, a property, `self.run = ...`).
- Alternative. Search parent classes by method name alone, without an order. With several parents that can choose the wrong one.
- Limitation. A method with a project decorator, such as Flask's `@setupmethod`, is still not followed, so Flask gained nothing. A `super()` call uses the order of the class it is written in, which can differ for a mixin. None of the six recent pull requests gained tests.
- Evidence. In the first frozen set, traced suggestions that ran the changed code grow from 4 to 12, and mutations with a failing test traced from 4 to 6 of 23. Ten new traced suggestions did not run it: six lead to an error raised only in a rare case, and four are cloud tests skipped because their packages were not installed. The top-five score stays at 20 of 23, and the second set is identical. All nine pinned cases are identical. Followed test calls in Requests go from 94% to 96%. Both sets were scored before, so this is not a new held-out result.

## 2026-12-23: Give the code and the map the same words

- Choice. `impactlens/domain.py` defines the main ideas once. A symbol is a function or class, and only this module builds or splits its ID. A version is the code before or after the change, with its files, tests, callers, and imports. A link connects changed code to a test file, and it holds the order edited, call, import. The map draws the same ideas: changed symbols are the blue box, links are the lines, and the order decides the zones and "Run first".
- Reason. IDs were built or split by hand in six modules, and the functions that suggest tests took six loose arguments. New map features need these ideas, so each should have one name and one place.
- Alternative. Turn every dictionary, such as files and calls, into a class, with separate layers for each part. That is a large rewrite of a small project and would not change what a reader sees.
- Limitation. Files, calls, and routes are still dictionaries, and the report keeps its field names, so the web page did not change.
- Evidence. Full output is byte-for-byte identical before and after on six repositories and on nine pinned pull requests, each with and without import root detection. A test fails if another module writes symbol IDs by hand.

## 2026-12-23: Read "How they connect" from the top

- Choice. In the steps view, every column starts at the top: first the route to the test to run first, in a straight line, then calls, then imports. Boxes and columns are narrower, so a test three steps away fits beside the list of changes at about 85% of full size or more. A long map opens at a readable size from the top, in a taller frame, and Fit still shows all of it. A method shows its own name first and its class below, and a test that only loads the file shows just its full name.
- Reason. The view shrank to fit. A three-step route was drawn at about 70%, and a map with many boxes opened in the middle with its column labels cut off.
- Alternative. Keep the columns centered on the change. This was tried first: the route was straight, but long maps still lost their labels.
- Limitation. A map with many boxes continues below the frame and has to be dragged. Where many lines leave one box, they still bunch together. No new reader has tried it.
- Evidence. New tests cover the order, the straight route, the readable size, and the visible labels. All map views of five pull requests were checked in a browser for overlapping boxes, sideways scrolling, and console errors.

## 2026-12-23: Share one trunk between the lines from a box

- Choice. In the steps view, all lines from one box run down a single trunk and branch off to their boxes. Each box, and each kind of link, has its own trunk in the space between two columns. The selected route is drawn on top.
- Reason. A changed function with many callers drew a bundle of curves side by side, and it was hard to follow any one of them.
- Alternative. Draw fewer lines, or fade them until the pointer is over a box. Both hide connections that the reader came to see.
- Limitation. When many boxes in one column have lines, their trunks move closer together. The other two views still use straight or curved lines.
- Evidence. A new test checks that no trunk is shared between boxes and that no line passes behind a box it does not connect to. All map views of five pull requests were checked in a browser for overlapping boxes and errors.

## 2026-12-22: Draw the demo video from the app's own code and shorten the README

- Choice: a 46-second video drawn frame by frame in `video/`, using the app's layout code and the saved fastapi-users report. The README opens with a short loop of it, then how to read the map and how to run it. Install details, the API, and the full list of limits moved to `docs/USAGE.md` and `docs/LIMITATIONS.md`.
- Reason: the old video showed an earlier map, and the README spent 284 lines before a newcomer could tell what the map means. A loop shows the idea without a click or sound.
- Alternative: a screen recording with narration. Not chosen, because each change to the map would need a new take, and small interface text is hard to read in a README. A video service was not needed.
- Limitation: the video restyles the map on a dark background and leaves out most of the interface. The app window in it uses screenshots, which need retaking when the app changes. It shows one small pull request, not a large one. The video and loop add about 15 MB to the repository, and each new version adds as much again.
- Evidence: all 2,760 frames were drawn and decoded again at 1920 by 1080, 60 frames a second. A frame-to-frame comparison found one sudden change, the intended flash at 9.4 seconds. "23 of 25" is the second held-out benchmark result. No one new to the project has watched it yet.

## 2026-12-23: Give links to the demo page a preview picture

- Choice: `frontend/demo/index.html` names a title, a description, and `preview.png`, a crop of the real map, for sites that show link previews.
- Reason: LinkedIn showed a gray box for the project, because the page named no picture.
- Alternative: upload a picture on LinkedIn only. Not chosen, because every other place the link is shared would still show no picture.
- Limitation: the picture is a saved file, so it needs replacing when the map changes. Sites keep old previews for a while.
- Evidence: a new test failed first, then passed. It checks that the named picture exists.

## 2026-12-23: Compare with file names, and let a matching name break a tie

- Choice: the mutation benchmark now also scores a simple rule that reads no code: run the test file named after the changed file first. It counts three things: whether the first pick fails, whether the top five hold a failing file, and whether they hold every failing file. In the ranking, a test file named after a changed file comes first among equal links. Links still decide first: a matching name never passes a closer link, and never adds a file.
- Reason: 23 of 25 in the top five sounds strong until it is compared. File names alone also reach 23 of 25, and 20 of 23 on the first set, the same as ImpactLens. Their first pick was right 21 times against 16, because ImpactLens ordered equal links from A to Z.
- Alternative: put every matching name first, above the links. It scored the same on both sets, but it would rank a guess from a name above a call found in the code.
- Limitation: the idea came from the second set, so its gain there (first pick 16 to 24, top five 23 to 24, every failing file 20 to 21 of 25) is not a fair test. The first set did not change: 17, 20, and 14 of 23. A new frozen set has to confirm it. A project whose tests are not named after its files, such as SQLModel, gains nothing.
- Evidence: a test for tied imports and one for tied calls failed first, then passed; a guard test keeps a matching name below a closer link. In the nine real pull requests, only the order of one list changed: for fastapi-users #1552, which edits `fastapi_users.py`, `test_fastapi_users.py` moved from 10th to 2nd. The three demo reports keep their order.

## 2026-12-23: Freeze small, realistic faults from ten new projects

- Choice: a third mutation set with ten projects and 200 faults, 20 per project. Each fault is one small slip, such as `<` becoming `<=`, `and` becoming `or`, or a removed line. The scoring rules and the list are committed before any test runs on a fault and before ImpactLens sees one. For each project, the first 10 faults that make a test file fail will be scored; the rest are spares.
- Reason: most faults in the first two sets make a function crash or return at once, and 24 of the 60 contain the words "ImpactLens mutation". They are easier to notice than real mistakes, and the words would give the answer away to an AI model. Both sets have also shaped the ranking, so neither can confirm the matching-name tie-break.
- Alternative: 100 faults with no spares. Not chosen, because small slips often break no test, and those cannot be scored. Real bugs from project histories would be more realistic, but few come with a recorded list of the tests they broke.
- Limitation: the projects were picked by hand, not at random. A random slip is still not a real pull request, which usually changes several places at once. Only tests that run without a network or a web framework's own setup are included.
- Evidence: the new tests failed first, then passed. On the six older projects, 2,413 possible slips all parsed and changed the code. All 200 frozen faults apply to the pinned commits, one per function, with no test files and no words that give them away. No test has been run on any of them yet.

## 2026-12-23: Record what the new faults break, and count a test only if it fails twice

- Choice: `docker_groundtruth.py` puts each fault in a new container with no network, runs the project's tests, then runs the failing files again. A file counts only if it fails both times. A crash or timeout is repeated alone. Hypothesis no longer looks for the simplest failing example.
- Reason: running many suites at once had already made two unmodified projects fail. An answer key with chance failures would punish every method for tests the fault did not break.
- Alternative: a longer time limit instead of turning that search off. Not chosen, because one fault was still running after five minutes, and the search does not change whether a test fails.
- Limitation: 96 faults will be scored, not 100, because only 6 of hypercorn's 20 broke a test. 18 of the 96 break more than five files, so no method can get those right on the main measure. polyfactory makes random data without a fixed seed, so a fault that breaks a test only sometimes may be missed.
- Evidence: the unmodified projects passed twice under the same load. The first pass recorded three cattrs faults as broken suites; two of them were slow, real failures of 16 and 10 files. After the fix, 55 of 57 repeated faults gave the same files, and the other two were those. A separate script matched on 22 of 22 faults from the other projects. ImpactLens has not been run on this set.

## 2026-12-24: Look for skipped folders only inside the project, and report a malformed link

- Choice: a working-tree comparison skips folders such as `venv` and `.venv` only when they are inside the project. A location that cannot be read as a link, such as `https://[bad`, now ends with a normal command-line error.
- Reason: the skip rule read the whole path on the computer. A project stored in `.../venv/shop` therefore had every current file skipped, without an error, so the report listed the change but suggested no tests. The malformed link printed a Python traceback.
- Alternative: warn when no Python file is found. Not chosen, because the files were there and should be analyzed. For the link, catching every `ValueError` in the command line was not chosen, because it could hide a real bug.
- Limitation: a project that keeps its own source in a folder named `venv` still has that folder skipped, with no message. A malformed link gets the same message as any unsupported link, "Only public HTTPS GitHub URLs are supported".
- Evidence: a test for each bug failed first, then passed. Guard tests keep a `venv` or `.venv` folder inside the project skipped, and keep local folders, including `C:\project`, from being read as links. All nine pinned cases are identical, but they compare commits and never use the skip rule, so the working-tree output of ImpactLens, FastAPI, and pytest (189 files) was also compared, and it is identical.

## 2026-12-24: Download missing files in one request

- Choice: Before reading a commit, `analyze_commit` lists the Python files that the clone does not have yet and fetches them together (`git_reader.fetch_missing_files`).
- Reason: The web app clones without file contents to save time, so Git downloaded each missing file separately while the report was being built. The further a pull request is from the default branch, the more files are missing.
- Alternative: Clone with every file's history. Not chosen: it downloads far more than one comparison needs and reaches the 100 MB limit sooner. If the single request fails, Git still downloads the files one by one, as before.
- Limitation: The times below come from one Windows computer and one small repository; a Linux server starts Git faster and may gain less. Every comparison, including local ones, now runs one more short Git command.
- Evidence: `tests/test_partial_clone.py` counts downloads for five missing files: five before, one after. On two older commit pairs of this repository, cloned from GitHub, downloads fell from 35 and 17 to 2, and the total wait from 26.4 to 4.3–4.8 seconds and from 11.7–15.7 to 5.2–5.9 seconds, with identical reports. All nine pinned pull requests are unchanged.

## 2026-12-24: Check the running app, not only the tests

- Choice: a `verify` skill for Claude Code in `.claude/skills/verify`. One Node script runs the lint rules, the Python and frontend tests, and a frontend build. It then starts the server and compares three `/analyze` answers with known results.
- Reason: no local check started the built app and read a report from it. Running pytest directly on the owner's computer also gave 219 errors, all from one locked temp folder, which hid the real results.
- Alternative: a Python script. Not chosen, because the lint rules reserve starting processes for `run_git_command`, and an exception for a helper was not worth it.
- Limitation: the app check needs GitHub, and three comparisons do not measure accuracy. It never scores a benchmark set. Nothing in it looks at the page, so the skill asks for a manual look after frontend changes.
- Evidence: all four parts pass on master, with 352 Python and 98 frontend tests. In a copy with planted faults, lint, Python, and frontend each failed. The app check failed on a dropped caller path and with GitHub blocked. It missed a fault in a return value the app does not use, which the Python tests caught.

## 2026-12-24: Score the third set once, and count every suggestion

- Choice: score ImpactLens on the frozen set with the web app's settings, and count every file it suggests, even a test file the answer key never ran. A separate row leaves those files out.
- Reason: people see the whole list, so a wasted place in the top five is a real cost. The rule was chosen before the run.
- Alternative: count only files that ran, because file names and an AI choose from those. Kept as the second row and not used as the main score, because it favors ImpactLens: 14 to 15 of 23 on the first set, and 44 to 46 of 96 here.
- Limitation: the faults are artificial, ten projects are not a random sample, and faults in one project are alike. The set has now been seen, so it can no longer test a new ranking idea.
- Evidence: every failing file is in the top five for 44 of 96 faults, against 32 for file names (78 is the most possible). ImpactLens wins on six projects and ties on four. A separate script counted the same 44 and 32. The scorer still gives the published numbers for the first two sets. A dry run without ImpactLens found that a `│` in one fault made the scorer hang on Windows; `tests/test_mutation_benchmark.py` now covers that.

## 2026-12-24: Compare with an AI on the same faults, with the rules written first

- Choice: ask Claude Haiku 5.5 for five test files per fault, with and without ImpactLens's list, three times each. The two prompts differ only by the list and the lines that explain it. The prompt, the measures, and what counts as a miss were written before the AI saw the third set, but not published first.
- Reason: beating file names is a low bar when many people would ask an AI. In the 34 faults ImpactLens could still have won, the failing files were on its list but too low, and putting a list in a better order is something an AI may do well.
- Choice: ask through Claude Code, signed in to a normal plan, instead of the paid API. It runs without tools from an empty folder, because the answers are stored in this repository.
- Alternative: Claude Opus 5.6 through the API. It is stronger and costs more, and the small model already answered the main question. An AI agent that can search the code was also left for later, because it mixes two questions: how well the AI ranks, and how well it searches.
- Limitation: one model and one prompt. The model may have seen these public projects in training. Claude Code adds some text of its own to every question.
- Evidence: on the main measure the AI alone got 55 to 58 of 96, the AI with the list also got 55 to 58, and ImpactLens got 44 (78 is the most possible). A separate script counted the same numbers. Checksums of the rules, prompt, and data were the same before and after the run. Asked what it could see, the AI listed one tool, for giving its answer, and said it could not open the answers file.
- What follows: do not claim that ImpactLens picks tests better than an AI, or that its list makes an AI better. The map's value has to come from what the AI's answer lacks, which is evidence a reviewer can check, and that has not been tested with people yet.

## 2026-12-24: Stop adding analysis features

- Choice: finish this version instead of teaching ImpactLens to follow more calls.
- Reason: the entry above says the map's value has to come from evidence the AI's answer lacks. That was a guess, because the AI was only allowed to answer with file names. Given the code, it found the evidence too.
- Alternative: follow calls through pytest fixtures and objects, which are most of what was missed. That would mainly catch up with a small AI.
- Limitation: four changes from two projects, 48 of the 66 places in one change, and a key written by an AI assistant. It does not test whether a map is easier to understand than a list.
- Evidence: of 66 places that use a change, ImpactLens found 31 and Claude Haiku 5.5 found 66, 66, and 65 in three runs. Both found all 18 direct calls, and neither named a place that does not use the change. What would count as a loss was written first. The answers and key are in `benchmarks/evidence`.

## 2026-12-24: Show the code first, with tests at the edge

- Choice: the map opens on the change, the code that uses it (grouped by file), and the tests that reach it, from left to right. This replaces "How they connect". Test files that only load the changed file are counted in one box, which opens the Tests view. Boxes show a function's own description when it has one. The map starts at a changed function that other code uses.
- Reason: the project owner's goal is to turn code into a picture. The old map opened on test files only. For a one-line change in fastapi-users, it left out six functions that use the change, including password reset and email verification.
- Alternative: mark code without a traced test as "No test traced", as in the first sketch. Not chosen, because it would mislead: all three functions marked that way have tests, which call them on pytest fixtures that ImpactLens does not follow. The map says instead that such code may still be tested.
- Limitation: nobody new to the project has tried it yet. Of 11 saved pull requests, 4 have app code that calls a changed function and open on it. Five, mostly web routes, still open on Tests, and 2 change no functions. The demo video shows the old map and needs commit `898ac65` to rebuild. The list now says when a helper in a test file calls the change, but its rank is the same.
- Evidence: 13 new or rewritten map tests, including one for a chain longer than the 40-box limit, which used to draw nothing. No line passes behind a box or a title in the test layouts. The three demo reports, the artificial cases, a phone-sized page, and the saved image were checked by eye. Nothing in the Python analyzer changed.

## 2026-12-24: Let an AI name the stops, and check every connection it draws

- Choice: add a subway map that runs from a change to things a person does, with stop names in everyday words. ImpactLens finds the changed functions, Claude finds and names what uses them, and ImpactLens keeps only the connections it can find in the code. The demo opens on it. The map and list work as before, without an AI.
- Reason: the project owner wants a picture that someone who does not program can follow. ImpactLens found 31 of the 66 places in the evidence comparison and the AI found all 66, but the AI's word alone is not evidence. Names such as "Log in" cannot come from the code itself.
- Alternative: draw today's connections in this style. Not chosen, because lines for login, password reset, and email checks would stop halfway. Calling the Claude API was also possible, but it needs a key and costs money for each map.
- Limitation: the check matches names, imports, and lines, not types, so it can accept a method that shares its name with the right one. It cannot notice a use the AI missed, and two maps of one change can differ. Each ending shows one route. It is off unless `IMPACTLENS_AI=claude` is set, because each map uses the plan of whoever runs the server. Nobody new to the project has tried it.
- Evidence: on five pull requests or commits with 1 to 16 changed functions, the last run dropped no connection and left no word from the list of programming words. Tests cover made-up connections, functions that share a name, test code, circles, and lines that touch a stop they do not belong to. The AI was asked to read a file outside its folder and was refused.

## 2026-12-24: Replace the demo video with one about the subway map

- Choice: a 50-second video with sound, in which a train rides from one changed line to the things people do with the app. Three.js draws the 3D scenes, and the music and effects are made in Python. The README and the link preview image use it too. The README links to the copy on YouTube.
- Reason: the old video showed a map the app no longer opens on, and it could only be rebuilt from an old commit. The new one shows the map the demo opens on.
- Alternative: HyperFrames, a tool that turns web pages into video. It worked, but it took about half a second per frame, so the project's own frame saver was kept.
- Limitation: the video shows one pull request, and its app part is sped up. The view it shows is off by default in the app. Its 3D lines use different colors from the app, where one line is red, because red means "broken" in the video. Drawing it needs Windows for the font. The video, loop, and preview image add about 22 MB to the repository's history if the pull request is squashed into one commit, or 37 MB if not.
- Evidence: after the source moved here, the soundtrack was byte-for-byte the same as the approved one, and so were 46 of 50 sampled frames. The other four differed by at most 3 of 255 brightness steps. The project owner then asked for quieter music: most music sections are 3 to 7 dB lower, and the typing and station board sounds are within 0.1 dB of before. The big hits that were measured land within 0.02 seconds of the picture. The project owner approved the picture and the first soundtrack.

## 2026-12-25: Try the subway map on more kinds of projects, and fix what they showed

- Choice: a name now ends before the nearest line. The map also uses the calls ImpactLens traced itself when they join two stops the AI named. A changed part that had no line gets its own, or the page says where it leads. A line that everything shares is dark up to its first split, and each branch has its own color. Six icons were added, such as a cart and a chart. The demo has three new examples: a recipe app, a baby tracker, and a music library.
- Reason: all earlier examples were FastAPI projects about signing in. The first map outside them had names covering its lines. In the baby tracker, four measurements changed but only weight had a line, and the page said the helper they share led nowhere. ImpactLens had traced those calls but did not use them.
- Alternative: ask the AI again when a changed part has no line. Not chosen, because it takes another minute or two and the missing links were already known.
- Limitation: eight new projects were tried and seven could be mapped. They were picked by hand for variety, so this is not a score. The examples are single runs, and the AI words each run differently: in one run it gave all four measurements one name, so three had only a sentence. The instructions now ask for separate names, and the next two runs had them. The beets map stops one step before the command, and the game pokete was over the 100 MB limit until the next entry.
- Evidence: tests for covered lines, missing lines, and the unused calls failed before the fix and pass after it. Two more keep an ending from being drawn twice and keep ImpactLens from adding a stop the AI did not name. On 11 maps in a browser, no names overlap and nothing scrolls sideways at 1280 pixels.

## 2026-12-25: Test 19 more projects, and fix what stopped them

- Choice: a public repository is downloaded without unpacking its files, because ImpactLens reads Python files straight from Git. The one request for missing files now turns off Git's negotiation. A marker with a web address, such as `@ui.page("/add")`, counts as a page. Reading a property, such as `event.slug`, counts as using it. The AI can only answer with the names it was given for the changed functions. A long run of plain steps folds into one "3 more steps" stop, and a map that still does not fit shows only its endings. The page says when connections were left out.
- Reason: this is for milestone 3, one map a person can trust. searxng was refused with "Could not access" because Windows cannot create one of its file names. Mopidy ran out of time because GitHub left out files of commits the download already had, so Git fetched them one by one. On long lines, names had almost no room.
- Alternative: raise the size and time limits. Not chosen, because both came from downloading more, or more slowly, than needed. Scrolling long maps sideways was not chosen, because the whole map should be visible at once.
- Limitation: 16 of the 19 projects were mapped. Two changes had no changed function to draw, and one (linkding #1579) ran out of time twice. Nine projects were picked by hand. The other ten were the newest merged pull request that fit a size rule, but the list of projects was still chosen by hand, so this is not a score. Not every stop name was compared with the code. Some problems first showed in the last rounds, so more are likely.
- Evidence: each fix has a test that failed before it. All nine cases in `benchmarks/pr_cases.json` give identical reports before and after. Mopidy #2392 went from a timeout at 66 seconds to 12 seconds, and pokete, refused before for its size, now gets a map. In 25 saved maps at three widths, no names overlap.

## 2026-12-25: Test 33 more projects, and confirm more of the ways code is used

- Choice: a stop is now also confirmed when a function is handed on by name (`actions = [activate]`, `return self.build`), sent to a worker (`check.delay()`), reached through the function it is defined inside (a decorator with settings), or inherited by a class that extends the changed one. Code outside functions is confirmed only by a line outside functions. A line now ends at every function that nothing else uses, not only at the ones known to be web pages. The import root is found by reading only the imports first, so the project is fully analyzed once instead of twice. The map leaves room for its lowest name, and a map without lines no longer says to pick a stop.
- Reason: this is for milestone 3, one map a person can trust. In 21 new maps, ImpactLens dropped 88 stops it could not find in the code, and many were there. One connection it did accept was wrong. In redash, recognizing one command moved "Check an alert by hand" off the map.
- Alternative: recognize web pages written as classes, such as `AlertResource.post`. It was built and removed, because it repaired redash but took endings off three other maps. Accepting any mention of a function was not chosen, because a variable can share its name.
- Limitation: 30 of the 33 projects got a map. calibre still passes the 120-second limit: one full pass over its 1,625 files takes more than a minute here, and no single step is the cause. zulip is just over the 100 MB limit. For wagtail, no stop could be confirmed. Calls chosen while a program runs (`self.filterset_class()`) are still dropped. The AI can still name a stop too narrowly: in netbox it called a general step "Make a new site". The projects were picked by hand, so this is not a score, and not every stop name was compared with the code.
- Evidence: every fix has a test that failed before it. On the 21 saved answers, dropped stops went from 88 to 46. The last 11 projects were first mapped after most of these fixes; six of their ten answers had nothing dropped, and one more pattern came from the other four. All nine cases in `benchmarks/pr_cases.json` give identical reports with the import root found automatically. In 51 saved maps at three widths, no names overlap.

## 2026-12-26: Do not make the AI invent a person's action

- Choice: the AI names the last stop after something a person does only when that stop's code shows it. Otherwise it says what the code does for everything it handles.
- Reason: in netbox, a step that checks rules for every kind of change was called "Make a new site". The instructions asked every line to end with a person's action, so the AI picked one example. Its own description of the step was right.
- Alternative: a second AI call that compares each name with its code. Not chosen yet, because it makes every map slower and uses more of the plan. The judge below also flagged many fair names.
- Limitation: the gain is small enough to be chance, so this is kept because it removes the cause and costs no extra call, not because it is proven. "Start a job", for code that runs after a job starts, still appears. The final decision on flagged names was made by the AI assistant that wrote the change, though without seeing which instruction wrote each name. One of the 18 new runs ran out of time, and none of the old ones did.
- Evidence: nine projects, two fresh runs with each instruction, and a scoring rule written first. Claude Sonnet 5.6 judged each ending against its code, shuffled and unlabelled. Leaving out netbox and the freqtrade run that timed out, poor names went from 13 of 63 to 12 of 65 by the judge, and from 6 to 4 after the flagged names were read again. Names a non-programmer would understand stayed about the same (61 of 63, then 62 of 65). In netbox they went from 4 of 8 to 2 of 8 by the judge.

## 2026-12-27: Teach the subway map on the map itself

- Choice: someone's first subway map opens with a six-step tutorial above it. It points at the change, asks the reader to pick something people do, shows the code behind the route, presses "What if it breaks?", and ends on the test to run first. It can be skipped, and "How to read this" opens it again. The browser remembers that it was finished or skipped.
- Reason: this is for the milestone 3 check. Asked which test a map says to run first, the project owner did not know, because nothing explained what a test is or where to look.
- Alternative: a video or a help page. Both are away from the map, and neither lets the reader try it. A window over the page was not chosen because it hides what it explains.
- Limitation: it teaches how to read the map, not the change itself. It covers the subway map only, not the Map and List views or how to start the app. No one new to ImpactLens has tried it yet. When the browser blocks storage, it does not open by itself.
- Evidence: the tests for a first visit, a return visit, a map without tests, and blocked storage failed before it was built. All six steps were followed in Chrome at 1280 and 390 pixels wide without page errors. A long test file name, which ran off the side of a phone screen, now wraps.

## 2026-12-29: Say why the first test comes first on the subway map

- Choice: under "Test to run first", the subway map now shows the sentence the Map view already wrote, such as "First because this pull request also edits it." The tutorial's last step points to it.
- Reason: the milestone 3 check asks which test to run first and what evidence leads there. The subway map, which opens first, answered only the first half.
- Alternative: explain it in the tutorial alone. That would leave out everyone who skips it, and the reason differs between changes.
- Limitation: the sentence is for the whole pull request, while the Map view starts on one function, so the two can be worded differently. In five of the six demo examples the first test is one the author already edited, which a reviewer could find without ImpactLens.
- Evidence: the new test failed before the change. All six examples were opened in Chrome and show their reason.
