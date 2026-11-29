# ImpactLens working agreement

- Help the project owner learn while building. Before a meaningful change, explain its purpose and why it is the next step. Afterward, explain what changed, how it works, verification, tradeoffs, and the next logical step.
- Make scoped changes backed by evidence. Inspect existing behavior and tests first; do not optimize or expand the product based on guesses.
- Keep code comments rare, short, and necessary. Keep the public README plain and concise.
- Treat impact paths as possible effects of a code change, not proof of a runtime failure.
- Record each meaningful decision in the Decision log below: the choice, reason, alternative, limitation, and evidence. Keep anything private (interview notes, personal plans) outside the repository; this file is public.
- Run relevant Python and frontend tests after changes. For performance work, compare pinned cases in `benchmarks/README.md` and verify report contents as well as time.
- Tell the project owner when a coherent commit is appropriate. Do not assume that project organization or a new chat transfers permission to publish changes.

## Change workflow

1. Reproduce the gap with a small failing test before changing analyzer behavior. Add a guard test for the nearest case that must stay unresolved.
2. Make the smallest change that passes it.
3. Run `python -m pytest -q`, and `npm test` in `frontend/` when the frontend or report shape changes.
4. For analyzer changes, run every case in `benchmarks/pr_cases.json` before and after the change and compare changed symbols, paths, related tests, and call sites. Local checkouts need pull-request refs: `git fetch origin '+refs/pull/*/head:refs/remotes/pr/*'`.
5. Add a Decision log entry, then tell the project owner the change is ready to commit.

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

## Next steps

1. Start with a read-only GitHub Actions PR job summary using pinned merge-base and head commits. Present test files and source evidence without implying individual pytest nodes were collected.
2. Evaluate public PR-link input separately from the PR workflow.
3. Prioritize dotted module calls, inherited method lookups, local instance types, or HTTP and fixture wiring using measured misses.
