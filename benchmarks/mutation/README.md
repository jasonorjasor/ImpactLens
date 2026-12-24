# Held-out mutation benchmark

This benchmark measures whether ImpactLens suggests the test files that actually
exercise or fail on a changed function. It uses projects and changes that were
never used to design ImpactLens.

## Rules

- **Frozen before scoring.** `choose.py` sampled the mutations with a fixed seed
  and saved each exact patch in `manifest.json` before ImpactLens was run on
  any of them. Manifest SHA-256:
  `5a94d9ff596387b87d410fe13fbb3129a43729d77690af09905b9326baf8ce60`.
- **Score only, never tune.** Do not use this set to decide what to build or to
  tune analyzer rules. Choose features from other evidence (the real-PR casebook,
  development mutations), then score them here. If this set starts guiding
  design, freeze a new one with a new seed and new projects.
- **Disclosed contamination.** Inspecting the first results (below) exposed that
  constructor calls are not linked to `__init__`. A later gain from fixing that
  is weaker evidence on this set. Confirm it on a newly frozen set.
- **Fixed scope.** Projects, pinned commits, source packages, test folders, and
  excluded tests are in `projects.json`. Tests that already failed on the
  unmodified commit are deselected there.

## Projects and mutations

| Project | Commit | Source | Baseline suite |
| --- | --- | --- | --- |
| [httpx-oauth](https://github.com/frankie567/httpx-oauth) | `8570ab5` | `httpx_oauth` | 132 passed |
| [pydantic-settings](https://github.com/pydantic/pydantic-settings) | `9606359` | `pydantic_settings` | 1,248 passed, 105 skipped; `tests/test_docs.py` excluded (needs cloud SDKs) |
| [SQLModel](https://github.com/fastapi/sqlmodel) | `8debceb` | `sqlmodel` | 329 passed; 2 already-failing tests deselected |

Ten functions or methods per project were sampled from every non-trivial
function in the source package (stubs, `@overload`, and abstract methods
excluded). Each got one of three mutations: raise an exception at entry, return
at entry, or negate the first `if` condition. Functions without an `if` fall
back to returning at entry, so the frozen set has 13 raises, 15 early returns,
and 2 negated conditions.

## Ground truth

`groundtruth.py` runs each project's own suite. ImpactLens is not involved.

- **Covering files:** test files whose tests execute a line of the function body
  on the unmodified commit (coverage with per-test contexts).
- **Failing files:** test files with a failed or errored test after the mutation.
- **Broken suites:** if pytest itself stops (exit code 2 or above), the failing
  list is incomplete. Those mutations (SQLModel 04, 06, and 10) count toward
  coverage scores but not failure scores.

## Results — November 29, 2026, ImpactLens at `69bb08a`

Counts are (mutation, test file) pairs.

| Scope | Coverage recall | Coverage precision | Failure recall | Mutations with a failing file suggested |
| --- | ---: | ---: | ---: | ---: |
| All | 0 / 471 | no suggestions | 0 / 142 | 0 / 23 |
| httpx-oauth | 0 / 21 | no suggestions | 0 / 21 | 0 / 8 |
| pydantic-settings | 0 / 27 | no suggestions | 0 / 27 | 0 / 10 |
| SQLModel | 0 / 423 | no suggestions | 0 / 94 | 0 / 5 |

ImpactLens suggested no test file for any of the 30 mutations. It traced at
least one caller path for 11 of them, but no path reached a test. Inspecting the
reports showed three recurring causes:

1. **Method calls on instances.** Tests call methods on objects, such as
   `client = KakaoOAuth2(...)` followed by `client.get_id_email(...)`, or
   `session.exec(...)` inside `with Session(engine) as session`. Only `self.`
   and explicitly annotated parameters are resolved.
2. **Constructors.** `KakaoOAuth2(...)` is not linked to `KakaoOAuth2.__init__`,
   so changes to seven `__init__` methods have no callers.
3. **Framework and runtime hooks.** pydantic and SQLAlchemy call methods such as
   `settings_customise_sources`, metaclass `__setattr__`, and type decorators
   themselves, so no direct call appears in source.

Two httpx-oauth constructors run while a test module is imported. Coverage
attributes that work to no test, yet the module fails, so failing files can
exceed covering files.

## Results with ranked suggestions — December 13, 2026 (milestone 2)

Ranked suggestions add test files that load the changed file through imports.
They find 142 of 142 failing files and catch all 23 mutations with a failing
file; 17 of 23 have one in the first five suggestions (httpx-oauth 8 of 8,
pydantic-settings 9 of 10, SQLModel 0 of 5, where about 127 tutorial test files
tie at the same import distance). 471 of 1,453 suggested files cover the
changed code. This set exposed the gaps that milestone 2 addresses, so these
numbers are weaker evidence than [the second set](set2/README.md), which was
frozen before the new code ran on it.

## Compared with file names — December 23, 2026

The simple rule reads no code. It ranks every test file: first the one named after the
changed file, then names that contain each other, then the rest from A to Z.
"ImpactLens" is the current version, with and without the matching-name tie-break.
Each cell counts the 23 mutations that broke a test.

| Method | First pick fails | A failing file in the top 5 | Every failing file in the top 5 |
| --- | ---: | ---: | ---: |
| File names only | 15 | 20 | 13 |
| ImpactLens, ties from A to Z | 17 | 20 | 14 |
| ImpactLens, matching names break ties | 17 | 20 | 14 |

- The tie-break changed no result here, for better or worse, so this set cannot confirm it.
- To reach every failing file, ImpactLens needed fewer picks than file names on 8 mutations,
  the same on 8, and more on 7. In all 7, the last failing file was tied with others at the
  same import distance: 5 to 12 files in pydantic-settings, and 47 to 126 in SQLModel.
- Four mutations broke more than five test files, so no method can put all of them in the top 5.

## Limitations

- Thirty mutations in three projects; results describe these projects, not
  Python code in general.
- Entry mutations are coarse. They test reachability more than subtle logic bugs.
- Scores are per test file; ImpactLens does not claim individual pytest nodes.
- These projects are libraries tested through instances and frameworks, which is
  the hardest case for source-level call resolution.

## Rerun

```bash
# Clone each project into CHECKOUTS/<id> at the commit in projects.json.
python -m benchmarks.mutation.score CHECKOUTS            # ImpactLens only; seconds
# Only when re-recording ground truth (needs one environment per project):
python -m benchmarks.mutation.groundtruth CHECKOUTS --python httpx-oauth=PATH ...
```

`choose.py` is kept for transparency and for freezing a future set; do not rerun
it to replace this manifest.
