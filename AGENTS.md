# ImpactLens working agreement

- Help the project owner learn while building. Before a meaningful change, explain its purpose and why it is the next step. Afterward, explain what changed, how it works, verification, tradeoffs, and the next logical step.
- Make scoped changes backed by evidence. Inspect existing behavior and tests first; do not optimize or expand the product based on guesses.
- When a correction can be a lint rule or a test, add that instead of another sentence here. The rules are in `pyproject.toml`.
- Keep code comments rare, short, and necessary. Keep the public README plain and concise.
- Treat impact paths as possible effects of a code change, not proof of a runtime failure.
- Record each meaningful decision in [docs/decisions.md](docs/decisions.md): the choice, reason, alternative, limitation, and evidence. Keep anything private (interview notes, personal plans) outside the repository; both files are public.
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
3. Run `python -m ruff check` and `python -m pytest -q`, and `npm test` in `frontend/` when the frontend or report shape changes.
4. For analyzer changes, run every case in `benchmarks/pr_cases.json` before and after the change and compare changed symbols, paths, related tests, and call sites. Local checkouts need pull-request refs: `git fetch origin '+refs/pull/*/head:refs/remotes/pr/*'`.
5. For refactors, save `python -m benchmarks.snapshot` output before and after on pinned repositories and cases. It must be identical, or the commit message explains each difference.
6. Work on a branch per milestone and open a pull request, so CI and the ImpactLens summary run on it.
7. Add an entry to `docs/decisions.md`, then tell the project owner the change is ready to commit.

## Known environment notes

- Source is parsed with the running interpreter's grammar. Python 3.14 accepts `except A, B:` and older versions do not, so `template-compose-2392` reports a parse error (and fails its required check) below 3.14. Compare benchmark results on the same Python version.
- Pull request links need api.github.com. Some sandboxes cannot reach it; replay captured responses by pointing `impactlens.github_pr.API_ROOT` at a local server, and say so when reporting results.
- `tests/test_git_process.py` checks that stopped processes no longer exist. Where PID 1 does not reap orphans (some sandboxes), they remain as zombies and two tests fail. The Docker image uses `tini`, so CI is unaffected.

## Next steps

1. Milestone 3 check: ask someone new to ImpactLens to open a real pull request's map and answer "Which test file would I run first, and what evidence led me there?" Record what they say and where they hesitate before changing the map again.
2. Decide what ImpactLens's ranking is for. On `benchmarks/mutation/set3`, Claude Haiku 5.5 beat it with only the change and the test file names (55 to 58 against 44, of a possible 78; file names got 32), and ImpactLens's list did not help the AI. Do not build on the claim that the list makes an AI better. Evidence is not an advantage either: on four pull requests, the same AI with access to the code found all 66 places that use the change, and ImpactLens found 31 (`benchmarks/evidence`). Do not add analysis features to catch up. Only the map itself is untested, and step 1 tests that. In every fault ImpactLens could still have won, the failing files were on its list but below fifth place, mostly linked by imports only. Do not tune ranking on set 3. Ties are still common in SQLModel. In Requests, Flask, Click, Rich, and Typer (development data), about 60% of test calls to project code are now followed. Most of the rest are methods on pytest fixtures (Flask, Click), objects created at module level (Typer's `runner = CliRunner()`), methods with a project decorator (Flask's `@setupmethod`), and `@overload` functions such as `click.command`. Design on development data; score on a newly frozen set.
3. Detect functions that moved between files (same body, new path) so refactors do not show as deletions plus additions. The test map only hints at a move by name (ImpactLens #1).
4. Accept a pull request link in the CLI, and let the GitHub Action link to the web map (milestone 4).
5. Reproduced review findings that do not affect the map's results: an empty two-commit form says only "Analysis failed"; an expired server token or a secondary GitHub rate limit is reported as "public repositories only".
6. Review findings not reproduced yet: later Git reads have no OpenSSL retry when Windows Schannel fails; counting changed files may download large non-Python files; the link-limit note mentions only import-only files.
7. Deleting or moving an empty Python file is not detected, because Git lists no changed lines for it. Suggesting every importer of a deleted empty `__init__.py` would add noise, so decide what to report first.
8. When a changed file stops parsing, the report lists it under files not analyzed but does not suggest the tests that import it. Suggest them with their own label, not as a former import.
9. Working-tree comparisons skip a file name that is not valid UTF-8 without a message; commit comparisons list it under files not analyzed.
10. Follow requests made with FastAPI's test client, such as `client.post("/login/access-token")`, to the route they reach. On template #2105 this connects `test_login.py` to `authenticate()`, which the map now shows as import-only. Match only when the method and full path resolve to one route; score on a newly frozen set.
11. The subway map can run out of time on a change that upgrades a whole project (linkding #1579 did, twice). Find out what the AI spends the time on before raising the limit.
12. The subway map does not follow calls through `functools.singledispatch`, so in beets it stops one step before the command a person runs.
13. Show changed lines outside functions (imports, constants, class fields). The map lists those files but not what changed in them.
14. calibre (1,625 Python files) passes the 120-second limit. The time is spread over every analysis step, so measure before choosing what to speed up.
